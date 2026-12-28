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
import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import { attempts, clips, jobs, posts, postTemplates } from "../db/schema";
import { enqueue } from "../jobs/leases";
import { MiB } from "../media/store";
import type { Options, Platform } from "../platforms/types";
import { currentRender, getClip } from "./clips";
import { Problem, requireValue } from "./errors";
import { defaultPostOptions } from "./post-defaults";
import { copyName } from "./copy-name";
import {
  draftOptionsSchema,
  optionsSchema,
  sharedCopyOf,
  sharedPostCopy,
  tiktokDisclosureIssue,
  type TemplateDrafts,
  youtubeVisibility,
} from "./post-settings";
import { localDate, localDateTime, localToMillis, plusDays } from "./time";

export function tiktokConsentProof(text: string, options?: Options) {
  return createHash("sha256")
    .update(text.replace(/\r\n?/g, "\n"))
    .update(
      options?.discloseCommercial ||
        options?.brandOrganic ||
        options?.brandContent
        ? "\0" +
            JSON.stringify([
              !!options.discloseCommercial,
              !!options.brandOrganic,
              !!options.brandContent,
            ])
        : "",
    )
    .digest("hex");
}
export type Post = typeof posts.$inferSelect;
const editStates: readonly Post["status"][] = ["draft", "cancelled"];

function followingCopy(
  post: Post,
  copy: ReturnType<typeof sharedCopyOf>,
  youtubeTitle?: string | null,
) {
  const shared = sharedPostCopy(post.platform, copy);
  const composedTikTok = post.platform === "tiktok" && copy.hashtags !== null;
  // Preserve a custom legacy fallback if it was the actual TikTok caption.
  const customFallback =
    composedTikTok &&
    !post.caption &&
    (post.captionOverride || post.titleOverride)
      ? post.title
      : "";
  const legacyTitle =
    post.platform === "youtube" && !post.title && youtubeTitle;
  return {
    caption:
      customFallback || (post.captionOverride ? post.caption : shared.caption),
    captionOverride: post.captionOverride || !!customFallback,
    title: composedTikTok
      ? ""
      : legacyTitle ||
        (supportsSharedTitle(post.platform) && !post.titleOverride
          ? shared.title
          : post.title),
    titleOverride: composedTikTok ? false : !!legacyTitle || post.titleOverride,
  };
}

export function isEditablePost(post: Pick<Post, "status">) {
  return editStates.includes(post.status);
}

function optionsFor(post: Pick<Post, "platform" | "options">): Options {
  return {
    ...defaultPostOptions[post.platform],
    ...optionsSchema.parse(JSON.parse(post.options)),
  };
}

function supportsSharedTitle(platform: Platform) {
  return platform !== "instagram";
}

export function listPostTemplates(db: Db) {
  return db
    .select({ name: postTemplates.name })
    .from(postTemplates)
    .orderBy(asc(postTemplates.name))
    .all();
}
export function getPostTemplate(db: Pick<Db, "select">, name: string) {
  return requireValue(
    db.select().from(postTemplates).where(eq(postTemplates.name, name)).get(),
    "Post template not found.",
  );
}

export function savePostTemplate(
  db: Db,
  fields: {
    name: string;
    caption: string;
    title: string | null;
    hashtags?: string | null;
    drafts: TemplateDrafts;
  },
  original?: string,
) {
  db.transaction(
    (tx) => {
      const previous =
        original === undefined ? null : getPostTemplate(tx, original);
      if (
        fields.name !== original &&
        tx
          .select({ name: postTemplates.name })
          .from(postTemplates)
          .where(eq(postTemplates.name, fields.name))
          .get()
      )
        throw new Problem("A post template already has this name.", 409);
      if (!previous) {
        tx.insert(postTemplates).values(fields).run();
        return;
      }
      tx.update(postTemplates)
        .set({
          ...fields,
          youtubeTitle:
            fields.hashtags != null || fields.drafts.youtube
              ? null
              : previous.youtubeTitle,
        })
        .where(eq(postTemplates.name, previous.name))
        .run();
    },
    { behavior: "immediate" },
  );
}

export function deletePostTemplate(db: Db, name: string) {
  db.delete(postTemplates).where(eq(postTemplates.name, name)).run();
}

export function duplicatePostTemplate(db: Db, name: string) {
  return db.transaction(
    (tx) => {
      const source = getPostTemplate(tx, name);
      const copy = copyName(
        source.name,
        (name) =>
          !!tx
            .select({ name: postTemplates.name })
            .from(postTemplates)
            .where(eq(postTemplates.name, name))
            .get(),
      );
      tx.insert(postTemplates)
        .values({ ...source, name: copy })
        .run();
      return copy;
    },
    { behavior: "immediate" },
  );
}

export function templateFromClip(
  db: Db,
  clip: Pick<
    ReturnType<typeof getClip>,
    "id" | "sharedCaption" | "sharedTitle" | "sharedHashtags"
  >,
) {
  const drafts: TemplateDrafts = {};
  const rows = db
    .select()
    .from(posts)
    .where(and(eq(posts.clipId, clip.id), inArray(posts.status, editStates)))
    .all();
  for (const post of rows) {
    const caption = post.captionOverride ? post.caption : null;
    const title = post.titleOverride ? post.title : null;
    const options = optionsFor(post);
    switch (post.platform) {
      case "youtube":
        drafts.youtube = {
          title,
          caption,
          options: {
            privacy:
              youtubeVisibility.safeParse(options.privacy).data ??
              defaultPostOptions.youtube.privacy,
            madeForKids:
              options.madeForKids ?? defaultPostOptions.youtube.madeForKids,
          },
        };
        break;
      case "instagram":
        drafts.instagram = {
          caption,
          options: {
            shareToFeed:
              options.shareToFeed ?? defaultPostOptions.instagram.shareToFeed,
          },
        };
        break;
      case "tiktok":
        drafts.tiktok = {
          ...(clip.sharedHashtags === null ? { title } : {}),
          caption:
            clip.sharedHashtags !== null && !post.caption && post.title
              ? post.title
              : caption,
        };
        break;
    }
  }
  return {
    name: "",
    caption: clip.sharedCaption,
    title: clip.sharedTitle,
    hashtags: clip.sharedHashtags,
    drafts,
    youtubeTitle: null,
  };
}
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
      titleOverride: p.titleOverride,
      caption: p.caption,
      captionOverride: p.captionOverride,
      tiktokPreferences: isEditablePost(p) ? p.tiktokPreferences : null,
      updatedAt: p.updatedAt,
      options: isEditablePost(p)
        ? optionsFor(p)
        : optionsSchema.parse(JSON.parse(p.options)),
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
  if (!isEditablePost(post))
    throw new Problem(
      "Cancel this post before changing its caption or options.",
      409,
    );
}

function eligible(
  post: Post,
  duration: number,
  size: number,
  options: Options,
) {
  const { privacy, madeForKids, consent } = options;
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
        !youtubeVisibility.safeParse(privacy).success ||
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
    case "tiktok": {
      const issue = tiktokDisclosureIssue(options);
      if (issue) throw new Problem(issue);
      if (!privacy || !consent)
        throw new Problem(
          "Choose TikTok visibility and explicitly consent to the upload.",
        );
      if ((post.caption || post.title).length > 2200)
        throw new Problem(
          "TikTok allows 2,200 UTF-16 units in a video caption.",
        );
    }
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
    fields: {
      title?: string;
      caption?: string;
      options?: Options;
      captionSource?: "shared" | "override";
      titleSource?: "shared" | "override";
      consentProof?: string;
      draftVersion?: number;
    },
  ) {
    this.db.transaction(
      (tx) => {
        const row = getPost(tx, id, platform);
        editable(row);
        if (
          fields.draftVersion !== undefined &&
          fields.draftVersion !== row.updatedAt
        )
          throw new Problem(
            "This draft changed in another tab. Review the saved draft before editing it again.",
            409,
          );
        const {
          options,
          captionSource,
          caption,
          titleSource,
          title,
          consentProof,
        } = fields;
        const followsCaption = captionSource === "shared";
        const hasSharedTitle = supportsSharedTitle(platform);
        const followsTitle = hasSharedTitle && titleSource === "shared";
        const clip =
          followsCaption ||
          followsTitle ||
          (platform === "tiktok" && captionSource)
            ? getClip(tx, id)
            : undefined;
        const shared = clip && sharedPostCopy(platform, sharedCopyOf(clip));
        const dropFallback =
          platform === "tiktok" &&
          titleSource === undefined &&
          title === undefined &&
          ((!followsCaption && caption !== undefined) ||
            (captionSource !== undefined && clip?.sharedHashtags != null));
        const selectedCaption =
          (followsCaption ? shared?.caption : caption) ?? row.caption;
        const selectedTitle = dropFallback
          ? ""
          : ((followsTitle ? shared?.title : title) ?? row.title);
        const updates = draftOptionsSchema[platform].parse(options ?? {});
        const next = { ...optionsFor(row), ...updates };
        if (platform === "tiktok") {
          const text = selectedCaption || selectedTitle;
          // Forms confirm the text last shown; CLI/API clients can provide the exact text inline.
          const reviewed =
            consentProof !== undefined
              ? consentProof === tiktokConsentProof(text, next)
              : (!followsCaption && !!caption) ||
                (!selectedCaption && !followsTitle && title !== undefined);
          const previous = optionsFor(row);
          const disclosureChanged = (
            ["discloseCommercial", "brandOrganic", "brandContent"] as const
          ).some((key) => !!next[key] !== !!previous[key]);
          if (options?.consent !== undefined) {
            next.consent = options.consent && reviewed;
          } else if (text !== (row.caption || row.title) || disclosureChanged) {
            next.consent = false;
          }
        }
        tx.update(posts)
          .set({
            title: selectedTitle,
            titleOverride: hasSharedTitle
              ? !dropFallback &&
                !followsTitle &&
                (titleSource === "override" ||
                  title !== undefined ||
                  row.titleOverride)
              : undefined,
            caption: selectedCaption,
            captionOverride:
              !followsCaption &&
              (captionSource === "override" ||
                caption !== undefined ||
                row.captionOverride),
            options: JSON.stringify(next),
            status: "draft",
            updatedAt: Math.max(Date.now(), row.updatedAt + 1),
          })
          .where(eq(posts.id, row.id))
          .run();
      },
      { behavior: "immediate" },
    );
  }

  saveSharedDraft(
    clipId: string,
    fields: { caption: string; title?: string; hashtags?: string },
  ) {
    this.db.transaction((tx) => this.writeDrafts(tx, clipId, fields), {
      behavior: "immediate",
    });
  }

  private writeDrafts(
    tx: Writer,
    clipId: string,
    {
      caption,
      title,
      hashtags = null,
      youtubeTitle,
      drafts,
    }: {
      caption: string;
      title?: string | null;
      hashtags?: string | null;
      youtubeTitle?: string | null;
      drafts?: TemplateDrafts | null;
    },
  ) {
    const clip = getClip(tx, clipId);
    const sharedTitle =
      hashtags !== null
        ? ""
        : (title ?? sharedPostCopy("youtube", sharedCopyOf(clip)).title);
    const copy = { caption, title: sharedTitle, hashtags };
    tx.update(clips)
      .set({ sharedCaption: caption, sharedTitle, sharedHashtags: hashtags })
      .where(eq(clips.id, clipId))
      .run();
    const editableRows = tx
      .select()
      .from(posts)
      .where(and(eq(posts.clipId, clipId), inArray(posts.status, editStates)))
      .all();
    for (const post of editableRows) {
      const draft = drafts?.[post.platform];
      const updatedAt = Math.max(Date.now(), post.updatedAt + 1);
      const shared = sharedPostCopy(post.platform, copy);
      const composedTikTok = post.platform === "tiktok" && hashtags !== null;
      if (draft) {
        const title = "title" in draft ? draft.title : null;
        tx.update(posts)
          .set({
            title: supportsSharedTitle(post.platform)
              ? composedTikTok
                ? ""
                : (title ?? shared.title)
              : undefined,
            titleOverride: supportsSharedTitle(post.platform)
              ? !composedTikTok && title != null
              : undefined,
            caption: draft.caption ?? shared.caption,
            captionOverride: draft.caption !== null,
            options: JSON.stringify("options" in draft ? draft.options : {}),
            tiktokPreferences: post.platform === "tiktok" ? null : undefined,
            updatedAt,
          })
          .where(eq(posts.id, post.id))
          .run();
        continue;
      }
      const resetTikTok = drafts !== undefined && post.platform === "tiktok";
      const next = followingCopy(post, copy, youtubeTitle);
      if (
        !resetTikTok &&
        next.caption === post.caption &&
        next.title === post.title &&
        next.titleOverride === post.titleOverride &&
        next.captionOverride === post.captionOverride
      )
        continue;
      const options =
        post.platform === "tiktok" &&
        (next.caption || next.title) !== (post.caption || post.title)
          ? optionsFor(post)
          : undefined;
      tx.update(posts)
        .set({
          ...next,
          tiktokPreferences: resetTikTok ? null : undefined,
          options: resetTikTok
            ? "{}"
            : options?.consent
              ? JSON.stringify({ ...options, consent: false })
              : undefined,
          updatedAt,
        })
        .where(eq(posts.id, post.id))
        .run();
    }
  }

  applyTemplate(clipId: string, name: string) {
    this.db.transaction(
      (tx) => this.writeDrafts(tx, clipId, getPostTemplate(tx, name)),
      { behavior: "immediate" },
    );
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
    const options = optionsFor(post);
    eligible(post, clip.duration, size, options);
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
    return { renderId: render.id, accountId, options: JSON.stringify(options) };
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
    review?: { draftVersion: number; renderVersion: number },
  ) {
    const now = Date.now();
    const when =
      local === undefined ? now : localToMillis(local, this.policy.timeZone);
    if (when < now) throw new Problem("The scheduled time is in the past.");
    if (
      review &&
      (ids.length !== 1 || platforms.length !== 1 || platforms[0] !== "tiktok")
    )
      throw new Problem("Confirm one TikTok post at a time.");
    return this.db.transaction(
      (tx) => {
        for (const id of new Set(ids)) {
          for (const platform of new Set(platforms)) {
            const post = getPost(tx, id, platform);
            if (review) {
              if (
                post.updatedAt !== review.draftVersion ||
                getClip(tx, id).version !== review.renderVersion
              )
                throw new Problem(
                  "The draft or export changed. Review it before confirming.",
                  409,
                );
              post.options = JSON.stringify({
                ...optionsFor(post),
                consent: true,
              });
            }
            this.queue(tx, post, when, now);
          }
        }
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
        const clip = getClip(tx, id);
        tx.update(posts)
          .set({
            status: "cancelled",
            error: null,
            ...followingCopy(post, sharedCopyOf(clip)),
            options:
              platform === "tiktok"
                ? JSON.stringify({ ...optionsFor(post), consent: false })
                : undefined,
            updatedAt: Math.max(Date.now(), post.updatedAt + 1),
          })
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
