import { and, asc, eq, gt, isNull, lte, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Db } from "../db/client";
import { jobs } from "../db/schema";
import { Problem } from "../domain/errors";

export const RENDER_LEASE_MS = 120_000;
export const PUBLISH_LEASE_MS = 180_000;
export type Job = typeof jobs.$inferSelect;
type JobKind = Job["kind"];

export function enqueue(
  db: Pick<Db, "insert">,
  kind: JobKind,
  refId: string,
  notBefore: number,
) {
  db.insert(jobs)
    .values({ id: crypto.randomUUID(), kind, refId, notBefore })
    .onConflictDoUpdate({
      target: [jobs.kind, jobs.refId],
      set: { notBefore, leaseUntil: null, leaseOwner: null, leaseToken: null },
    })
    .run();
}

export function claim(
  db: Db,
  kind: JobKind,
  owner: string,
  now: number,
  ttl: number,
  eligible?: SQL,
) {
  return db.transaction(
    (tx) => {
      const job = tx
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.kind, kind),
            lte(jobs.notBefore, now),
            or(isNull(jobs.leaseUntil), lte(jobs.leaseUntil, now)),
            eligible,
          ),
        )
        .orderBy(asc(jobs.notBefore), asc(jobs.id))
        .get();
      if (!job) return null;
      return tx
        .update(jobs)
        .set({
          leaseUntil: now + ttl,
          leaseOwner: owner,
          leaseToken: crypto.randomUUID(),
        })
        .where(eq(jobs.id, job.id))
        .returning()
        .get()!;
    },
    { behavior: "immediate" },
  );
}

export function leased(
  db: Pick<Db, "select">,
  id: string,
  kind: JobKind,
  token: string,
  now: number,
) {
  const job = db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, id),
        eq(jobs.kind, kind),
        eq(jobs.leaseToken, token),
        gt(jobs.leaseUntil, now),
      ),
    )
    .get();
  if (!job) throw new Problem("Job lease expired or was replaced.", 409);
  return job;
}

export function renew(
  db: Db,
  id: string,
  kind: JobKind,
  token: string,
  now: number,
  ttl: number,
) {
  const result = db
    .update(jobs)
    .set({ leaseUntil: now + ttl })
    .where(
      and(
        eq(jobs.id, id),
        eq(jobs.kind, kind),
        eq(jobs.leaseToken, token),
        gt(jobs.leaseUntil, now),
      ),
    )
    .returning({ id: jobs.id })
    .get();
  if (!result) throw new Problem("Job lease expired or was replaced.", 409);
}
