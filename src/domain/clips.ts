import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { clips, jobs, platforms, posts, renders } from "../db/schema";
import { enqueue } from "../jobs/leases";
import { Problem, requireValue } from "./errors";
import { defaultPostOptions } from "./post-defaults";
import type { Treatment } from "../render/treatment";
import { geometryFor, selectedFormat } from "./formats";

export type Clip = typeof clips.$inferSelect;
export type Render = typeof renders.$inferSelect;

export function getClip(db: Pick<Db, "select">, id: string) {
  return requireValue(
    db.select().from(clips).where(eq(clips.id, id)).get(),
    "Clip not found.",
  );
}

export function currentRender(db: Pick<Db, "select">, clip: Clip) {
  return db
    .select()
    .from(renders)
    .where(and(eq(renders.clipId, clip.id), eq(renders.version, clip.version)))
    .get();
}

export function queueRender(
  tx: Pick<Db, "select" | "insert" | "update">,
  clip: Clip,
  now: number,
) {
  if (clip.originalPurgedAt !== null || clip.rejectedAt !== null)
    throw new Problem("This clip cannot be rendered.", 409);
  const render = currentRender(tx, clip);
  if (render && render.status !== "failed") return render.id;
  const id = render?.id ?? crypto.randomUUID();
  if (render) {
    tx.update(renders)
      .set({ status: "queued", failure: null, updatedAt: now })
      .where(eq(renders.id, id))
      .run();
  } else {
    tx.insert(renders)
      .values({
        id,
        clipId: clip.id,
        version: clip.version,
        preset: clip.preset,
        cropX: clip.cropX,
        layout: clip.layout,
        normalizeAudio: clip.normalizeAudio,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
  enqueue(tx, "render", id, now);
  return id;
}

export function addClip(db: Db, value: typeof clips.$inferInsert, now: number) {
  db.transaction(
    (tx) => {
      const clip = tx
        .insert(clips)
        .values({
          sharedHashtags: "",
          ...value,
          normalizeAudio: value.normalizeAudio ?? true,
        })
        .returning()
        .get()!;
      for (const platform of platforms) {
        tx.insert(posts)
          .values({
            id: crypto.randomUUID(),
            clipId: clip.id,
            platform,
            options: JSON.stringify(defaultPostOptions[platform]),
            updatedAt: now,
          })
          .run();
      }
      queueRender(tx, clip, now);
    },
    { behavior: "immediate" },
  );
}

export function treat(
  db: Db,
  id: string,
  treatment: Treatment,
  formatId?: string,
) {
  return db.transaction(
    (tx) => {
      const clip = getClip(tx, id);
      if (clip.originalPurgedAt !== null || clip.rejectedAt !== null)
        throw new Problem("This clip cannot be edited.", 409);
      const normalizeAudio = treatment.normalizeAudio ?? clip.normalizeAudio;
      const layout = treatment.preset === "format" ? treatment.layout : null;
      const formatSource = layout
        ? formatId === undefined
          ? clip.formatSource
          : selectedFormat(tx, formatId, clip.formatSource)
        : null;
      const cropX =
        treatment.preset === "format" ? clip.cropX : treatment.cropX;
      if (layout) geometryFor(layout, clip);
      if (
        clip.preset === treatment.preset &&
        clip.cropX === cropX &&
        JSON.stringify(clip.layout) === JSON.stringify(layout) &&
        clip.normalizeAudio === normalizeAudio
      ) {
        if (JSON.stringify(clip.formatSource) !== JSON.stringify(formatSource))
          tx.update(clips).set({ formatSource }).where(eq(clips.id, id)).run();
        return clip.version;
      }
      const now = Date.now();
      const existing = currentRender(tx, clip);
      if (
        existing &&
        (existing.status === "queued" || existing.status === "rendering")
      ) {
        tx.delete(jobs)
          .where(and(eq(jobs.kind, "render"), eq(jobs.refId, existing.id)))
          .run();
        tx.update(renders)
          .set({
            status: "failed",
            failure: "Superseded by a new treatment.",
            updatedAt: now,
          })
          .where(eq(renders.id, existing.id))
          .run();
      }
      const changed = tx
        .update(clips)
        .set({
          preset: treatment.preset,
          cropX,
          layout,
          formatSource,
          normalizeAudio,
          version: clip.version + 1,
          approvedVersion: null,
        })
        .where(eq(clips.id, id))
        .returning()
        .get()!;
      queueRender(tx, changed, now);
      return changed.version;
    },
    { behavior: "immediate" },
  );
}

export function setReview(db: Db, id: string, approve: boolean) {
  const clip = getClip(db, id);
  if (approve) {
    const render = currentRender(db, clip);
    if (render?.status !== "ready" || render.purgedAt !== null)
      throw new Problem("Wait for a finished export before approving.", 409);
    db.update(clips)
      .set({ approvedVersion: clip.version, rejectedAt: null })
      .where(eq(clips.id, id))
      .run();
    return;
  }
  const plan = db.select().from(posts).where(eq(posts.clipId, id)).all();
  if (
    plan.some(
      (post) => !["draft", "cancelled", "published"].includes(post.status),
    )
  ) {
    throw new Problem(
      "Cancel or resolve active posts before rejecting this clip.",
      409,
    );
  }
  const render = currentRender(db, clip);
  db.transaction((tx) => {
    tx.update(clips)
      .set({ approvedVersion: null, rejectedAt: Date.now() })
      .where(eq(clips.id, id))
      .run();
    if (render && ["queued", "rendering"].includes(render.status)) {
      tx.delete(jobs)
        .where(and(eq(jobs.kind, "render"), eq(jobs.refId, render.id)))
        .run();
      tx.update(renders)
        .set({
          status: "failed",
          failure: "Clip rejected.",
          updatedAt: Date.now(),
        })
        .where(eq(renders.id, render.id))
        .run();
    }
  });
}

export function clipSummary(db: Db, clip: Clip) {
  const r = currentRender(db, clip);
  const rows = db
    .select({
      id: posts.id,
      platform: posts.platform,
      status: posts.status,
      scheduledAt: posts.scheduledAt,
      url: posts.url,
      error: posts.error,
    })
    .from(posts)
    .where(eq(posts.clipId, clip.id))
    .all();
  const approved = clip.approvedVersion === clip.version;
  const hasExport = r?.status === "ready" && r.purgedAt === null;
  const status = clip.rejectedAt
    ? "rejected"
    : rows.every((p) => p.status === "published" || p.status === "cancelled") &&
        rows.some((p) => p.status === "published")
      ? "done"
      : rows.some(
            (p) =>
              p.status === "queued" ||
              p.status === "processing" ||
              p.status === "uploading",
          )
        ? "scheduled"
        : approved
          ? "approved"
          : hasExport
            ? "rendered"
            : (r?.status ?? "new");
  return {
    id: clip.id,
    originalName: clip.originalName,
    duration: clip.duration,
    width: clip.width,
    height: clip.height,
    preset: clip.preset,
    cropX: clip.cropX,
    normalizeAudio: clip.normalizeAudio,
    version: clip.version,
    status,
    renderStatus: r?.purgedAt ? "purged" : (r?.status ?? "new"),
    renderError: r?.failure,
    approved,
    hasOriginal: clip.originalPurgedAt === null,
    hasExport,
    posts: rows,
  };
}

export function listClips(db: Db, filter = "") {
  return db
    .select()
    .from(clips)
    .orderBy(desc(clips.createdAt), asc(clips.id))
    .all()
    .map((clip) => clipSummary(db, clip))
    .filter((clip) => matchesClip(clip, filter));
}

export function matchesClip(
  clip: ReturnType<typeof clipSummary>,
  filter: string,
) {
  return (
    !filter ||
    clip.status === filter ||
    clip.renderStatus === filter ||
    clip.posts.some((p) => p.status === filter) ||
    `${clip.id} ${clip.originalName}`
      .toLowerCase()
      .includes(filter.toLowerCase())
  );
}

export function readyRender(db: Db, id: string) {
  return requireValue(
    db
      .select()
      .from(renders)
      .where(
        and(
          eq(renders.id, id),
          eq(renders.status, "ready"),
          isNull(renders.purgedAt),
        ),
      )
      .get(),
    "Export not found.",
  );
}
