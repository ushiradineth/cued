import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
} from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { attempts, clips, jobs, posts } from "../db/schema";
import { enqueue } from "../jobs/leases";
import { MiB } from "../media/store";
import type { Options, Platform } from "../platforms/types";
import { currentRender, getClip } from "./clips";
import { Problem, requireValue } from "./errors";
import { localDate, localDateTime, localToMillis, plusDays } from "./time";

export const optionsSchema = z.object({
  privacy: z.string().max(30).optional(),
  madeForKids: z.boolean().optional(),
  comments: z.boolean().optional(),
  duet: z.boolean().optional(),
  stitch: z.boolean().optional(),
  shareToFeed: z.boolean().optional(),
  consent: z.boolean().optional(),
});
export type Post = typeof posts.$inferSelect;
export function getPost(
  db: Pick<Db, "select">,
  id: string,
  platform: Platform,
) {
  return requireValue(
    db
      .select()
      .from(posts)
      .where(and(eq(posts.clipId, id), eq(posts.platform, platform)))
      .get(),
    "Post not found.",
  );
}

export function postViews(db: Db, clipId: string) {
  return db
    .select()
    .from(posts)
    .where(eq(posts.clipId, clipId))
    .all()
    .map((p) => ({
      id: p.id,
      clipId: p.clipId,
      platform: p.platform,
      status: p.status,
      scheduledAt: p.scheduledAt,
      publishedAt: p.publishedAt,
      url: p.url,
      note: p.note,
      error: p.error,
      title: p.title,
      caption: p.caption,
      options: optionsSchema.parse(JSON.parse(p.options)),
      attempts: p.attempts,
      logs: db
        .select({ at: attempts.at, message: attempts.message })
        .from(attempts)
        .where(eq(attempts.postId, p.id))
        .orderBy(desc(attempts.id))
        .limit(20)
        .all(),
    }));
}

function editable(post: Post) {
  if (!["draft", "cancelled"].includes(post.status))
    throw new Problem(
      "Cancel this post before changing its caption or options.",
      409,
    );
}

function eligible(post: Post, duration: number, size: number) {
  const { privacy, madeForKids, consent } = optionsSchema.parse(
    JSON.parse(post.options),
  );
  switch (post.platform) {
    case "youtube":
      if (!post.title.trim()) throw new Problem("Enter a YouTube title.");
      if ([...post.title].length > 100 || [...post.caption].length > 5000)
        throw new Problem(
          "YouTube allows 100 characters for the title and 5,000 for the description.",
        );
      if (duration > 180)
        throw new Problem("A YouTube Short can be at most three minutes long.");
      if (
        !["public", "unlisted", "private"].includes(privacy ?? "") ||
        madeForKids === undefined
      ) {
        throw new Problem(
          "Choose YouTube visibility and whether the video is made for kids.",
        );
      }
      return;
    case "instagram":
      if (duration < 3 || duration > 900 || size > 1000 * MiB)
        throw new Problem(
          "A Reel must be 3 seconds to 15 minutes and under 1,000 MiB.",
        );
      if ([...post.caption].length > 2200)
        throw new Problem("Instagram allows a 2,200-character caption.");
      return;
    case "tiktok":
      if (!privacy || !consent)
        throw new Problem(
          "Choose TikTok visibility and explicitly consent to the upload.",
        );
      if (post.caption.length > 2200)
        throw new Problem(
          "TikTok allows 2,200 UTF-16 units in a video caption.",
        );
  }
}

type Policy = {
  timeZone: string;
  dailyCap: number;
  accountId: (platform: Platform) => string | undefined;
  hasPublicLinks: () => boolean;
};
type Writer = Pick<Db, "select" | "insert" | "update" | "delete">;

export class Posts {
  constructor(
    private db: Db,
    private policy: Policy,
  ) {}

  caption(
    id: string,
    platform: Platform,
    fields: { title?: string; caption?: string; options?: Options },
  ) {
    const row = getPost(this.db, id, platform);
    editable(row);
    const { options, ...text } = fields;
    const previous = optionsSchema.parse(JSON.parse(row.options));
    // A TikTok edit must explicitly re-approve the changed post contents.
    const next = {
      ...previous,
      ...(platform === "tiktok" ? { consent: false } : {}),
      ...options,
    };
    this.db
      .update(posts)
      .set({
        ...text,
        options: JSON.stringify(next),
        status: "draft",
        updatedAt: Date.now(),
      })
      .where(eq(posts.id, row.id))
      .run();
  }

  private renderFor(tx: Writer, post: Post) {
    const clip = getClip(tx, post.clipId);
    const render = currentRender(tx, clip);
    if (
      clip.rejectedAt ||
      clip.approvedVersion !== clip.version ||
      render?.status !== "ready" ||
      render.purgedAt !== null ||
      render.size === null
    ) {
      throw new Problem(
        "Approve the finished export before scheduling or publishing.",
        409,
      );
    }
    return { clip, render, size: render.size };
  }

  private countAt(tx: Writer, platform: Platform, when: number, skip?: string) {
    const date = localDate(when, this.policy.timeZone);
    const start = localToMillis(`${date}T00:00`, this.policy.timeZone);
    const end = localToMillis(
      `${plusDays(date, 1)}T00:00`,
      this.policy.timeZone,
    );
    return tx
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          eq(posts.platform, platform),
          gte(posts.scheduledAt, start),
          lt(posts.scheduledAt, end),
          inArray(posts.status, [
            "queued",
            "uploading",
            "processing",
            "published",
            "needs_check",
          ]),
        ),
      )
      .all()
      .filter((row) => row.id !== skip).length;
  }

  private prepare(tx: Writer, post: Post, when: number) {
    editable(post);
    const { clip, render, size } = this.renderFor(tx, post);
    eligible(post, clip.duration, size);
    const accountId = this.policy.accountId(post.platform);
    if (!accountId)
      throw new Problem(
        `Connect ${post.platform} first, or choose manual posting.`,
        409,
      );
    if (post.platform !== "youtube" && !this.policy.hasPublicLinks()) {
      throw new Problem(
        `Enable signed public export links before scheduling ${post.platform}.`,
        409,
      );
    }
    if (this.countAt(tx, post.platform, when) >= this.policy.dailyCap)
      throw new Problem(
        `${post.platform} calendar cap reached for that day.`,
        409,
      );
    return { renderId: render.id, accountId };
  }

  private queue(tx: Writer, post: Post, when: number, now: number) {
    const target = this.prepare(tx, post, when);
    tx.update(posts)
      .set({
        status: "queued",
        scheduledAt: when,
        ...target,
        error: null,
        note: null,
        attempts: 0,
        remoteRef: null,
        processingSince: null,
        updatedAt: now,
      })
      .where(eq(posts.id, post.id))
      .run();
    enqueue(tx, "publish", post.id, when);
  }

  schedule(
    ids: string[],
    platforms: Platform[],
    local?: string,
    now = Date.now(),
  ) {
    const when =
      local === undefined ? now : localToMillis(local, this.policy.timeZone);
    if (when < now) throw new Problem("The scheduled time is in the past.");
    return this.db.transaction(
      (tx) => {
        for (const id of new Set(ids))
          for (const platform of new Set(platforms))
            this.queue(tx, getPost(tx, id, platform), when, now);
        return { count: new Set(ids).size * new Set(platforms).size };
      },
      { behavior: "immediate" },
    );
  }

  move(id: string, local: string) {
    const when = localToMillis(local, this.policy.timeZone);
    const now = Date.now();
    if (when < now) throw new Problem("The scheduled time is in the past.");
    this.db.transaction(
      (tx) => {
        const p = requireValue(
          tx.select().from(posts).where(eq(posts.id, id)).get(),
          "Post not found.",
        );
        if (p.status !== "queued" || p.remoteRef || p.attempts)
          throw new Problem(
            "Only a queued post that hasn't started can be moved.",
            409,
          );
        if (this.countAt(tx, p.platform, when, p.id) >= this.policy.dailyCap)
          throw new Problem("Calendar cap reached for that day.", 409);
        tx.update(posts)
          .set({ scheduledAt: when, updatedAt: now })
          .where(eq(posts.id, id))
          .run();
        enqueue(tx, "publish", id, when);
      },
      { behavior: "immediate" },
    );
  }

  auto(
    date: string,
    time: string,
    platforms: Platform[],
    {
      every = "day",
      stagger = 0,
      preview = false,
    }: {
      every?: "day" | "week" | undefined;
      stagger?: number | undefined;
      preview?: boolean;
    } = {},
  ) {
    const now = Date.now();
    const zone = this.policy.timeZone;
    const start = localToMillis(`${date}T${time}`, zone);
    if (start < now) throw new Problem("The first slot is in the past.");
    const [hour, minute] = time.split(":").map(Number);
    const step = every === "week" ? 7 : 1;
    return this.db.transaction(
      (tx) => {
        let count = 0;
        const clipIds = new Set<string>();
        let through: string | null = null;
        for (const [i, platform] of [...new Set(platforms)].entries()) {
          const minutes = hour * 60 + minute + i * stagger;
          if (minutes >= 24 * 60)
            throw new Problem("The platform stagger must end before midnight.");
          const slotTime = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
          let next = date;
          const draftPosts = tx
            .select({ post: posts })
            .from(posts)
            .innerJoin(clips, eq(clips.id, posts.clipId))
            .where(
              and(
                eq(posts.platform, platform),
                eq(posts.status, "draft"),
                eq(clips.approvedVersion, clips.version),
              ),
            )
            .orderBy(asc(clips.createdAt), asc(posts.id))
            .all();
          for (const { post } of draftPosts) {
            for (let offset = 0; ; offset += step) {
              if (offset >= 366)
                throw new Problem(
                  "Could not find a free slot within a year.",
                  409,
                );
              const day = next;
              const when = localToMillis(`${day}T${slotTime}`, zone);
              next = plusDays(day, step);
              if (this.countAt(tx, platform, when) > 0) continue;
              if (preview) this.prepare(tx, post, when);
              else this.queue(tx, post, when, now);
              clipIds.add(post.clipId);
              if (through === null || day > through) through = day;
              count++;
              break;
            }
          }
        }
        return { count, clips: clipIds.size, through };
      },
      { behavior: preview ? "deferred" : "immediate" },
    );
  }

  cancel(id: string, platform: Platform) {
    this.db.transaction(
      (tx) => {
        const post = getPost(tx, id, platform);
        if (
          post.remoteRef ||
          !["draft", "queued", "failed", "manual"].includes(post.status)
        )
          throw new Problem(
            "This post already reached the platform or cannot be cancelled.",
            409,
          );
        tx.delete(jobs)
          .where(and(eq(jobs.kind, "publish"), eq(jobs.refId, post.id)))
          .run();
        tx.update(posts)
          .set({ status: "cancelled", error: null, updatedAt: Date.now() })
          .where(eq(posts.id, post.id))
          .run();
      },
      { behavior: "immediate" },
    );
  }

  retry(id: string, platform: Platform) {
    this.db.transaction(
      (tx) => {
        const post = getPost(tx, id, platform);
        if (post.status !== "failed" || !post.renderId)
          throw new Problem(
            "Only a failed delivery can be retried. Check ambiguous posts on the platform first.",
            409,
          );
        const now = Date.now();
        if (
          !post.remoteRef &&
          this.countAt(tx, platform, now, post.id) >= this.policy.dailyCap
        )
          throw new Problem("Calendar cap reached for today.", 409);
        tx.update(posts)
          .set({
            status: "queued",
            scheduledAt: now,
            error: null,
            attempts: 0,
            processingSince: null,
            updatedAt: now,
          })
          .where(eq(posts.id, post.id))
          .run();
        enqueue(tx, "publish", post.id, now);
      },
      { behavior: "immediate" },
    );
  }

  manual(id: string, platform: Platform) {
    const post = getPost(this.db, id, platform);
    editable(post);
    const { render } = this.renderFor(this.db, post);
    this.db
      .update(posts)
      .set({ status: "manual", renderId: render.id, updatedAt: Date.now() })
      .where(eq(posts.id, post.id))
      .run();
  }

  resolve(id: string, platform: Platform, url: string) {
    const post = getPost(this.db, id, platform);
    if (!["needs_check", "manual"].includes(post.status))
      throw new Problem(
        "The post is not waiting for manual verification.",
        409,
      );
    const address = new URL(url);
    const hosts = {
      youtube: ["youtube.com", "www.youtube.com", "youtu.be"],
      tiktok: ["tiktok.com", "www.tiktok.com", "vm.tiktok.com"],
      instagram: ["instagram.com", "www.instagram.com"],
    };
    if (
      address.protocol !== "https:" ||
      address.username ||
      address.password ||
      !hosts[platform].includes(address.hostname)
    )
      throw new Problem("Use an HTTPS link to the verified platform post.");
    const now = Date.now();
    this.db
      .update(posts)
      .set({
        status: "published",
        url: address.toString(),
        error: null,
        note: "Confirmed manually.",
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(posts.id, post.id))
      .run();
  }

  unscheduled() {
    const drafts = this.db
      .select({
        id: clips.id,
        name: clips.originalName,
        platform: posts.platform,
      })
      .from(clips)
      .innerJoin(posts, eq(posts.clipId, clips.id))
      .where(
        and(
          eq(clips.approvedVersion, clips.version),
          isNull(clips.rejectedAt),
          eq(posts.status, "draft"),
        ),
      )
      .orderBy(asc(clips.createdAt), asc(clips.id))
      .all();
    return [...Map.groupBy(drafts, (draft) => draft.id)].map(
      ([id, entries]) => ({
        id,
        name: entries[0].name,
        platforms: entries.map(({ platform }) => platform),
      }),
    );
  }

  calendar(startDate: string, count = 7) {
    const zone = this.policy.timeZone;
    const start = localToMillis(`${startDate}T00:00`, zone);
    const end = localToMillis(`${plusDays(startDate, count)}T00:00`, zone);
    const scheduled = this.db
      .select({
        id: posts.id,
        clipId: posts.clipId,
        name: clips.originalName,
        platform: posts.platform,
        status: posts.status,
        scheduledAt: posts.scheduledAt,
        attempts: posts.attempts,
        remoteRef: posts.remoteRef,
      })
      .from(posts)
      .innerJoin(clips, eq(posts.clipId, clips.id))
      .where(
        and(
          isNotNull(posts.scheduledAt),
          gte(posts.scheduledAt, start),
          lt(posts.scheduledAt, end),
        ),
      )
      .orderBy(asc(posts.scheduledAt), asc(posts.id))
      .all();
    const byDate = Map.groupBy(
      scheduled.flatMap(({ attempts, remoteRef, ...item }) => {
        if (item.scheduledAt === null) return [];
        const local = localDateTime(item.scheduledAt, zone);
        return [
          {
            ...item,
            localTime: local.slice(11),
            date: local.slice(0, 10),
            movable: item.status === "queued" && !attempts && !remoteRef,
          },
        ];
      }),
      (item) => item.date,
    );
    return Array.from({ length: count }, (_, i) => {
      const date = plusDays(startDate, i);
      return {
        date,
        items: byDate.get(date) ?? [],
      };
    });
  }
}
