import { z } from "zod";

export const optionsSchema = z.object({
  privacy: z.string().max(30).optional(),
  madeForKids: z.boolean().optional(),
  comments: z.boolean().optional(),
  duet: z.boolean().optional(),
  stitch: z.boolean().optional(),
  shareToFeed: z.boolean().optional(),
  consent: z.boolean().optional(),
});
export const youtubeVisibility = z.enum(["public", "unlisted", "private"]);
export const tiktokVisibility = z.enum([
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
]);
const tiktokPrivacy = z.union([z.literal(""), tiktokVisibility]);
export const tiktokPreferences = z.strictObject({
  privacy: tiktokPrivacy,
  comments: z.boolean(),
  duet: z.boolean(),
  stitch: z.boolean(),
});
export type TikTokPreferences = z.infer<typeof tiktokPreferences>;
const youtubeOptions = z.strictObject({
  privacy: youtubeVisibility,
  madeForKids: z.boolean(),
});
const instagramOptions = z.strictObject({ shareToFeed: z.boolean() });
export const draftOptionsSchema = {
  youtube: youtubeOptions.partial(),
  instagram: instagramOptions.partial(),
  tiktok: tiktokPreferences.extend({ consent: z.boolean() }).partial(),
};

export const sharedCaptionLimit = 2200;
export const sharedCaptionText = z.string().max(sharedCaptionLimit);
export const sharedTitleLimit = 100;
export const sharedTitleText = z.string().max(sharedTitleLimit);
export const templateName = z.string().trim().min(1).max(64);
const sharedOrOverride = z.string().max(10000).nullable();
const title = z.string().max(500).nullable();
export const templateDrafts = z.strictObject({
  youtube: z
    .strictObject({ title, caption: sharedOrOverride, options: youtubeOptions })
    .optional(),
  instagram: z
    .strictObject({ caption: sharedOrOverride, options: instagramOptions })
    .optional(),
  tiktok: z
    .strictObject({
      title,
      caption: sharedOrOverride,
      preferences: tiktokPreferences,
      consent: z.boolean().optional(),
    })
    .optional(),
});
export type TemplateDrafts = z.infer<typeof templateDrafts>;
