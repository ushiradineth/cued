import { and, eq, isNull, lt, sum } from "drizzle-orm";
import { existsSync, statSync } from "node:fs";
import { appendFile, mkdir, rename, rm } from "node:fs/promises";
import { z } from "zod";
import type { Db } from "../db/client";
import { clips, uploads } from "../db/schema";
import { addClip } from "../domain/clips";
import { Problem, requireValue } from "../domain/errors";
import { makeThumbnails, probe } from "../render/video";
import { sourceFormat } from "./source-format";
import { CHUNK_SIZE, DAY, MediaStore, cleanName, sha256 } from "./store";

export const hashValue = z.string().regex(/^[0-9a-f]{64}$/);
export const initUpload = z.object({
  name: z.string().min(1).max(1024),
  size: z
    .number()
    .int()
    .positive()
    .max(8 * 1024 ** 3),
  fingerprint: hashValue.optional(),
});

export async function bodyChunk(req: Request, limit: number) {
  const reader = req.body?.getReader();
  if (!reader) throw new Problem("Empty upload chunk.");
  const pieces: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > limit) throw new Problem("Upload chunk is too large.", 413);
      pieces.push(next.value);
    }
    return Buffer.concat(pieces, total);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class Uploads {
  private busy = new Set<string>();
  constructor(
    private db: Db,
    private media: MediaStore,
  ) {}

  private offset(id: string) {
    for (const path of [this.media.staging(id), this.media.original(id)]) {
      if (existsSync(path)) return statSync(path).size;
    }
    return 0;
  }

  start(input: z.infer<typeof initUpload>) {
    const name = cleanName(input.name);
    const existing =
      input.fingerprint &&
      this.db
        .select()
        .from(uploads)
        .where(eq(uploads.fingerprint, input.fingerprint))
        .get();
    if (existing && existing.size === input.size) {
      this.db
        .update(uploads)
        .set({ updatedAt: Date.now() })
        .where(eq(uploads.id, existing.id))
        .run();
      return {
        id: existing.id,
        offset: this.offset(existing.id),
        chunkSize: CHUNK_SIZE,
      };
    }
    if (existing)
      throw new Problem("The existing upload has a different size.", 409);
    const reserved = this.db
      .select({ bytes: sum(uploads.size) })
      .from(uploads)
      .get();
    // Conservative: staged bytes remain counted until finalization so concurrent starts cannot oversubscribe disk.
    this.media.checkSpace(input.size + Number(reserved?.bytes ?? 0));
    const id = crypto.randomUUID();
    this.db
      .insert(uploads)
      .values({ ...input, name, id, updatedAt: Date.now() })
      .run();
    return { id, offset: 0, chunkSize: CHUNK_SIZE };
  }

  private async exclusive<T>(id: string, fn: () => Promise<T>) {
    if (this.busy.has(id))
      throw new Problem("That upload already has a request in progress.", 409);
    this.busy.add(id);
    try {
      return await fn();
    } finally {
      this.busy.delete(id);
    }
  }

  async append(id: string, offset: number, req: Request) {
    return this.exclusive(id, async () => {
      const row = requireValue(
        this.db.select().from(uploads).where(eq(uploads.id, id)).get(),
        "Upload not found.",
      );
      if (offset !== this.offset(id))
        throw new Problem(
          "Wrong upload offset. Reopen the upload to resume.",
          409,
        );
      if (offset >= row.size)
        throw new Problem("Upload is already complete.", 409);
      const data = await bodyChunk(
        req,
        Math.min(CHUNK_SIZE, row.size - offset),
      );
      if (!data.length) throw new Problem("Empty upload chunk.");
      this.media.checkSpace(data.length);
      await appendFile(this.media.staging(id), data, { mode: 0o600 });
      this.db
        .update(uploads)
        .set({ updatedAt: Date.now() })
        .where(eq(uploads.id, id))
        .run();
      return { offset: offset + data.length };
    });
  }

  async finish(id: string, wantedHash?: string) {
    return this.exclusive(id, async () => {
      const completed = this.db
        .select()
        .from(clips)
        .where(eq(clips.id, id))
        .get();
      if (completed) {
        if (wantedHash && completed.sha256 !== wantedHash)
          throw new Problem("Upload checksum mismatch.", 422);
        this.db.delete(uploads).where(eq(uploads.id, id)).run();
        return { id };
      }
      const row = requireValue(
        this.db.select().from(uploads).where(eq(uploads.id, id)).get(),
        "Upload not found.",
      );
      if (this.offset(id) !== row.size)
        throw new Problem("Upload is incomplete.", 409);
      const staging = this.media.staging(id);
      const original = this.media.original(id);
      const source = existsSync(staging) ? staging : original;
      const hash = await sha256(source);
      const duplicate = () =>
        this.db
          .select({ id: clips.id })
          .from(clips)
          .where(eq(clips.sha256, hash))
          .get();
      const drop = async () => {
        await rm(source, { force: true });
        this.db.delete(uploads).where(eq(uploads.id, id)).run();
      };
      if (wantedHash && hash !== wantedHash) {
        await drop();
        throw new Problem(
          "Upload checksum mismatch. Start the upload again.",
          422,
        );
      }
      const known = duplicate();
      if (known) {
        await drop();
        throw new Problem(`Duplicate of ${known.id}.`, 409);
      }
      let info;
      try {
        info = await probe(source);
      } catch {
        await drop();
        throw new Problem("Could not read a video track from this file.", 422);
      }
      const { demuxer } = sourceFormat(row.name);
      if (!info.format.split(",").includes(demuxer)) {
        await drop();
        throw new Problem(
          "Use an MP4, MOV, or MKV file with a matching extension.",
          422,
        );
      }
      await mkdir(this.media.thumbs(id), { recursive: true });
      if (source === staging) await rename(staging, original);
      const competed = duplicate();
      if (competed) {
        await rm(original, { force: true });
        this.db.delete(uploads).where(eq(uploads.id, id)).run();
        throw new Problem(`Duplicate of ${competed.id}.`, 409);
      }
      const { width, height, fps, duration } = info;
      const now = Date.now();
      addClip(
        this.db,
        {
          id,
          sha256: hash,
          originalName: row.name,
          width,
          height,
          fps,
          duration,
          createdAt: now,
        },
        now,
      );
      this.db.delete(uploads).where(eq(uploads.id, id)).run();
      void makeThumbnails(this.media, { id, duration }).catch(() =>
        console.warn("Thumbnail extraction failed for", id),
      );
      return { id };
    });
  }

  async prune(now = Date.now()) {
    for (const row of this.db
      .select()
      .from(uploads)
      .where(lt(uploads.updatedAt, now - DAY))
      .all()) {
      if (this.busy.has(row.id)) continue;
      await this.exclusive(row.id, async () => {
        await rm(this.media.staging(row.id), { force: true });
        const added = this.db
          .select({ id: clips.id })
          .from(clips)
          .where(and(eq(clips.id, row.id), isNull(clips.originalPurgedAt)))
          .get();
        if (!added) await rm(this.media.original(row.id), { force: true });
        this.db.delete(uploads).where(eq(uploads.id, row.id)).run();
      });
    }
  }
}
