import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import type { VideoLayout } from "../render/format-geometry";
import { presets } from "../render/treatment";
import type {
  TemplateDrafts,
  TikTokPreferences,
} from "../domain/post-settings";
export const platforms = ["youtube", "tiktok", "instagram"] as const;
export type FormatReference = { id: string; name: string };
export type FormatSource = FormatReference | { id: null };

export const clips = sqliteTable("clips", {
  id: text().primaryKey(),
  sha256: text().notNull().unique(),
  originalName: text("original_name").notNull(),
  duration: real().notNull(),
  width: integer().notNull(),
  height: integer().notNull(),
  fps: real().notNull(),
  preset: text({ enum: presets }).notNull().default("blur_fit"),
  cropX: real("crop_x").notNull().default(0.5),
  layout: text({ mode: "json" }).$type<VideoLayout>(),
  formatSource: text("format_source", { mode: "json" }).$type<FormatSource>(),
  normalizeAudio: integer("normalize_audio", { mode: "boolean" })
    .notNull()
    .default(false),
  sharedCaption: text("shared_caption").notNull().default(""),
  sharedTitle: text("shared_title").notNull().default(""),
  sharedHashtags: text("shared_hashtags"),
  version: integer().notNull().default(1),
  approvedVersion: integer("approved_version"),
  rejectedAt: integer("rejected_at"),
  originalPurgedAt: integer("original_purged_at"),
  createdAt: integer("created_at").notNull(),
});

export const uploads = sqliteTable("uploads", {
  id: text().primaryKey(),
  name: text().notNull(),
  size: integer().notNull(),
  fingerprint: text().unique(),
  updatedAt: integer("updated_at").notNull(),
});

export const renders = sqliteTable(
  "renders",
  {
    id: text().primaryKey(),
    clipId: text("clip_id")
      .notNull()
      .references(() => clips.id),
    version: integer().notNull(),
    preset: text({ enum: presets }).notNull(),
    cropX: real("crop_x").notNull(),
    layout: text({ mode: "json" }).$type<VideoLayout>(),
    normalizeAudio: integer("normalize_audio", { mode: "boolean" })
      .notNull()
      .default(false),
    status: text({ enum: ["queued", "rendering", "ready", "failed"] })
      .notNull()
      .default("queued"),
    encoder: text(),
    size: integer(),
    sha256: text(),
    failure: text(),
    purgedAt: integer("purged_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("render_version").on(t.clipId, t.version)],
);

export const postStatuses = [
  "draft",
  "queued",
  "uploading",
  "processing",
  "published",
  "failed",
  "needs_check",
  "manual",
  "cancelled",
] as const;
export const posts = sqliteTable(
  "posts",
  {
    id: text().primaryKey(),
    clipId: text("clip_id")
      .notNull()
      .references(() => clips.id),
    platform: text({ enum: platforms }).notNull(),
    title: text().notNull().default(""),
    titleOverride: integer("title_override", { mode: "boolean" })
      .notNull()
      .default(false),
    caption: text().notNull().default(""),
    captionOverride: integer("caption_override", { mode: "boolean" })
      .notNull()
      .default(false),
    options: text().notNull().default("{}"),
    tiktokPreferences: text("tiktok_preferences", {
      mode: "json",
    }).$type<TikTokPreferences>(),
    renderId: text("render_id").references(() => renders.id),
    scheduledAt: integer("scheduled_at"),
    status: text({ enum: postStatuses }).notNull().default("draft"),
    attempts: integer().notNull().default(0),
    remoteRef: text("remote_ref"),
    url: text(),
    error: text(),
    note: text(),
    processingSince: integer("processing_since"),
    publishedAt: integer("published_at"),
    accountId: text("account_id"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("post_platform").on(t.clipId, t.platform),
    index("post_schedule").on(t.scheduledAt),
  ],
);

export const postTemplates = sqliteTable("caption_templates", {
  name: text().primaryKey(),
  caption: text().notNull(),
  title: text(),
  hashtags: text(),
  youtubeTitle: text("youtube_title"),
  drafts: text({ mode: "json" }).$type<TemplateDrafts>(),
});
export const videoFormats = sqliteTable("video_formats", {
  id: text().primaryKey(),
  name: text().notNull().unique(),
  layout: text({ mode: "json" }).$type<VideoLayout>().notNull(),
});

export const jobs = sqliteTable(
  "jobs",
  {
    id: text().primaryKey(),
    kind: text({ enum: ["render", "publish"] }).notNull(),
    refId: text("ref_id").notNull(),
    notBefore: integer("not_before").notNull(),
    leaseOwner: text("lease_owner"),
    leaseToken: text("lease_token"),
    leaseUntil: integer("lease_until"),
  },
  (t) => [
    uniqueIndex("job_target").on(t.kind, t.refId),
    index("job_due").on(t.kind, t.notBefore),
  ],
);

export const attempts = sqliteTable(
  "attempts",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id),
    at: integer().notNull(),
    message: text().notNull(),
  },
  (t) => [index("post_attempt").on(t.postId, t.at)],
);

export const accounts = sqliteTable("accounts", {
  platform: text({ enum: platforms }).primaryKey(),
  sealed: text().notNull(),
});

export const oauthStates = sqliteTable("oauth_states", {
  token: text().primaryKey(),
  platform: text({ enum: platforms }).notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text().primaryKey(),
  value: text().notNull(),
});

export const workers = sqliteTable("workers", {
  name: text().primaryKey(),
  seenAt: integer("seen_at")
    .notNull()
    .default(sql`0`),
});
