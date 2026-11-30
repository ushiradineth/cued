import { eq } from "drizzle-orm";
import { rmSync } from "node:fs";
import type { Db } from "../db/client";
import { clips, posts, renders } from "../db/schema";
import { DAY, type MediaStore } from "../media/store";

export function purge(
  db: Db,
  media: MediaStore,
  retention: { originalDays: number; exportDays: number },
  dryRun: boolean,
  now = Date.now(),
) {
  const originals: string[] = [];
  const exports: string[] = [];
  db.transaction(
    (tx) => {
      const byClip = Map.groupBy(
        tx.select().from(posts).all(),
        (row) => row.clipId,
      );
      const versions = Map.groupBy(
        tx.select().from(renders).all(),
        (row) => row.clipId,
      );
      for (const clip of tx.select().from(clips).all()) {
        const plan = byClip.get(clip.id) ?? [];
        const done =
          clip.rejectedAt !== null ||
          (plan.length > 0 &&
            plan.every(
              (p) => p.status === "published" || p.status === "cancelled",
            ));
        const resolved = Math.max(
          clip.createdAt,
          clip.rejectedAt ?? 0,
          ...plan.map((p) => p.updatedAt),
        );
        if (
          done &&
          clip.originalPurgedAt === null &&
          resolved <= now - retention.originalDays * DAY
        ) {
          originals.push(clip.id);
          if (!dryRun) {
            rmSync(media.original(clip.id), { force: true });
            rmSync(media.thumbs(clip.id), { recursive: true, force: true });
            tx.update(clips)
              .set({ originalPurgedAt: now })
              .where(eq(clips.id, clip.id))
              .run();
          }
        }
        for (const render of versions.get(clip.id) ?? []) {
          if (
            render.purgedAt !== null ||
            !["ready", "failed"].includes(render.status)
          )
            continue;
          const pinned = plan.some(
            (p) =>
              p.renderId === render.id &&
              !["cancelled", "published"].includes(p.status),
          );
          if (pinned) continue;
          const final =
            render.version === clip.version ||
            plan.some(
              (p) => p.renderId === render.id && p.status === "published",
            );
          const removable = final
            ? done &&
              Math.max(resolved, render.updatedAt) <=
                now - retention.exportDays * DAY
            : render.updatedAt <= now - 7 * DAY;
          if (!removable) continue;
          exports.push(`${clip.id}-v${render.version}`);
          if (!dryRun) {
            rmSync(media.exportPath(clip.id, render.version), { force: true });
            tx.update(renders)
              .set({ purgedAt: now })
              .where(eq(renders.id, render.id))
              .run();
          }
        }
      }
    },
    { behavior: "immediate" },
  );
  return { dryRun, originals, exports };
}
