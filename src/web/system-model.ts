import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  lte,
  notInArray,
  or,
} from "drizzle-orm";
import type { Db } from "../db/client";
import { jobs, posts, renders } from "../db/schema";

const recentFailureMs = 5 * 60_000;
const staleHeartbeatMs = 60_000;
const offlineHeartbeatMs = 3 * 60_000;

export type RenderFailure = { clipId: string; at: number };

export type WorkerStatus =
  | { state: "online" | "stale" | "unknown" | "offline" }
  | { state: "error"; failure: RenderFailure };

export function lastRenderFailure(
  db: Db,
  now = Date.now(),
): RenderFailure | null {
  const latest = db
    .select({
      clipId: renders.clipId,
      at: renders.updatedAt,
      status: renders.status,
    })
    .from(renders)
    .where(
      and(
        gte(renders.updatedAt, now - recentFailureMs),
        lte(renders.updatedAt, now),
        or(
          eq(renders.status, "ready"),
          and(
            eq(renders.status, "failed"),
            // Clip actions also mark cancelled renders as failed.
            notInArray(renders.failure, [
              "",
              "Clip rejected.",
              "Superseded by a new treatment.",
            ]),
          ),
        ),
      ),
    )
    .orderBy(desc(renders.updatedAt), desc(renders.status))
    .get();
  return latest?.status === "failed"
    ? { clipId: latest.clipId, at: latest.at }
    : null;
}

export function workerStatus(
  worker: { seenAt: number } | null,
  failure: RenderFailure | null,
  now = Date.now(),
): WorkerStatus {
  if (!worker) return { state: "unknown" };
  const age = now - worker.seenAt;
  if (age >= offlineHeartbeatMs) return { state: "offline" };
  if (failure && failure.at <= now && now - failure.at <= recentFailureMs)
    return { state: "error", failure };
  return { state: age >= staleHeartbeatMs ? "stale" : "online" };
}

export function queueCounts(db: Db) {
  const render = new Map(
    db
      .select({ state: renders.status, count: count() })
      .from(renders)
      .groupBy(renders.status)
      .all()
      .map((row) => [row.state, row.count]),
  );
  const publish = new Map(
    db
      .select({ state: posts.status, count: count() })
      .from(posts)
      .groupBy(posts.status)
      .all()
      .map((row) => [row.state, row.count]),
  );
  return {
    render: {
      queued: render.get("queued") ?? 0,
      active: render.get("rendering") ?? 0,
      failed: render.get("failed") ?? 0,
    },
    publish: {
      queued: publish.get("queued") ?? 0,
      active:
        (publish.get("uploading") ?? 0) + (publish.get("processing") ?? 0),
      failed: (publish.get("failed") ?? 0) + (publish.get("needs_check") ?? 0),
    },
  };
}

export function systemJobs(db: Db, startOfDay: number) {
  return {
    completed:
      db
        .select({ count: count() })
        .from(renders)
        .where(
          and(eq(renders.status, "ready"), gte(renders.updatedAt, startOfDay)),
        )
        .get()?.count ?? 0,
    active: db
      .select({
        clipId: renders.clipId,
        encoder: renders.encoder,
        since: renders.updatedAt,
      })
      .from(renders)
      .where(eq(renders.status, "rendering"))
      .orderBy(desc(renders.updatedAt))
      .limit(8)
      .all(),
    jobs: db
      .select({
        id: jobs.id,
        clipId: posts.clipId,
        state: posts.status,
        notBefore: jobs.notBefore,
      })
      .from(jobs)
      .innerJoin(posts, eq(posts.id, jobs.refId))
      .where(
        and(
          eq(jobs.kind, "publish"),
          or(
            eq(posts.status, "queued"),
            eq(posts.status, "uploading"),
            eq(posts.status, "processing"),
          ),
        ),
      )
      .orderBy(asc(jobs.notBefore))
      .limit(10)
      .all(),
  };
}
