import { and, eq, exists, isNull, ne } from "drizzle-orm";
import { renameSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import type { Db } from "../db/client";
import { jobs, renders, workers } from "../db/schema";
import { getClip } from "../domain/clips";
import { Problem, requireValue } from "../domain/errors";
import { geometryFor } from "../domain/formats";
import { MediaStore, sha256 } from "../media/store";
import type { RenderTreatment } from "../render/treatment";
import { probe } from "../render/video";
import type { Encoder } from "../render/video";
import { claim, leased, renew, RENDER_LEASE_MS } from "./leases";

export class RenderJobs {
  private accepting = new Set<string>();
  constructor(
    private db: Db,
    private media: MediaStore,
    private maxExport: number,
  ) {}

  claim(
    name: string,
    { audioNormalization = false, videoFormats = false } = {},
  ) {
    const now = Date.now();
    this.db
      .insert(workers)
      .values({ name, seenAt: now })
      .onConflictDoUpdate({ target: workers.name, set: { seenAt: now } })
      .run();
    const eligible =
      audioNormalization && videoFormats
        ? undefined
        : exists(
            this.db
              .select({ id: renders.id })
              .from(renders)
              .where(
                and(
                  eq(renders.id, jobs.refId),
                  audioNormalization
                    ? undefined
                    : eq(renders.normalizeAudio, false),
                  videoFormats ? undefined : ne(renders.preset, "format"),
                ),
              ),
          );
    const job = claim(this.db, "render", name, now, RENDER_LEASE_MS, eligible);
    if (!job) return null;
    const render = this.get(job.refId);
    const { normalizeAudio, preset } = render;
    const treatment: RenderTreatment =
      preset === "format"
        ? {
            preset,
            normalizeAudio,
            geometry: geometryFor(
              requireValue(render.layout, "Render layout not found."),
              getClip(this.db, render.clipId),
            ),
          }
        : { preset, normalizeAudio, cropX: render.cropX };
    this.db
      .update(renders)
      .set({ status: "rendering", updatedAt: now })
      .where(eq(renders.id, render.id))
      .run();
    return {
      id: job.id,
      token: job.leaseToken!,
      clipId: render.clipId,
      version: render.version,
      treatment,
    };
  }

  private get(id: string) {
    return requireValue(
      this.db
        .select()
        .from(renders)
        .where(and(eq(renders.id, id), isNull(renders.purgedAt)))
        .get(),
      "Render not found.",
    );
  }

  original(id: string, token: string) {
    return this.media.original(
      this.get(leased(this.db, id, "render", token, Date.now()).refId).clipId,
    );
  }

  renew(id: string, token: string) {
    renew(this.db, id, "render", token, Date.now(), RENDER_LEASE_MS);
    const row = leased(this.db, id, "render", token, Date.now());
    this.db
      .update(workers)
      .set({ seenAt: Date.now() })
      .where(eq(workers.name, row.leaseOwner!))
      .run();
  }

  fail(id: string, token: string, failure: string) {
    this.db.transaction(
      (tx) => {
        const now = Date.now();
        const job = leased(tx, id, "render", token, now);
        tx.update(renders)
          .set({ status: "failed", failure, updatedAt: now })
          .where(eq(renders.id, job.refId))
          .run();
        tx.delete(jobs).where(eq(jobs.id, id)).run();
      },
      { behavior: "immediate" },
    );
  }

  async complete(
    id: string,
    token: string,
    encoder: Encoder,
    body: ReadableStream<Uint8Array>,
  ) {
    const job = leased(this.db, id, "render", token, Date.now());
    if (this.accepting.has(token))
      throw new Problem("Export is already being received.", 409);
    this.accepting.add(token);
    const render = this.get(job.refId);
    const path = this.media.staging(`render-${token}`);
    const reader = body.getReader();
    let size = 0;
    try {
      const writer = await open(path, "w", 0o600);
      try {
        for (;;) {
          const piece = await reader.read();
          if (piece.done) break;
          size += piece.value.length;
          if (size > this.maxExport)
            throw new Problem("Export exceeds the storage limit.", 413);
          this.media.checkSpace(piece.value.length);
          await writer.writeFile(piece.value);
        }
      } finally {
        await writer.close();
      }
      let info;
      try {
        info = await probe(path);
      } catch {
        throw new Problem("Worker returned an unreadable video.", 422);
      }
      const clip = getClip(this.db, render.clipId);
      if (
        info.width !== 1080 ||
        info.height !== 1920 ||
        info.codec !== "h264" ||
        info.fps > 60.02 ||
        Math.abs(info.duration - clip.duration) > 0.5
      ) {
        throw new Problem(
          "Worker export must be 1080×1920 H.264 at the source duration and no more than 60 fps.",
          422,
        );
      }
      const hash = await sha256(path);
      const final = this.media.exportPath(render.clipId, render.version);
      this.db.transaction(
        (tx) => {
          const now = Date.now();
          leased(tx, id, "render", token, now);
          renameSync(path, final);
          tx.update(renders)
            .set({
              status: "ready",
              size,
              sha256: hash,
              encoder,
              updatedAt: now,
            })
            .where(eq(renders.id, render.id))
            .run();
          tx.delete(jobs).where(eq(jobs.id, id)).run();
        },
        { behavior: "immediate" },
      );
    } finally {
      await reader.cancel().catch(() => {});
      await rm(path, { force: true }).catch(() => {});
      this.accepting.delete(token);
    }
  }
}
