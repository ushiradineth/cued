import { z } from "zod";
import { platforms, presets } from "../db/schema";
import { optionsSchema } from "../domain/posts";

export const clipId = z.uuid();
export const platformId = z.enum(platforms);
const ids = z.array(clipId).min(1).max(1000);
const targets = z.array(platformId).min(1).max(3);
const treatment = {
  preset: z.enum(presets),
  cropX: z.number().min(0).max(1).optional(),
};
const postKey = { id: clipId, platform: platformId };

export const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("treat"), ids, ...treatment }),
  z.object({ action: z.enum(["render", "approve", "reject"]), ids }),
  z.object({
    action: z.literal("caption"),
    ...postKey,
    title: z.string().max(500).optional(),
    caption: z.string().max(10000).optional(),
    options: optionsSchema.optional(),
  }),
  z.object({
    action: z.literal("schedule"),
    ids,
    platforms: targets,
    when: z.string().min(1),
  }),
  z.object({ action: z.literal("publish"), ids, platforms: targets }),
  z.object({ action: z.literal("move"), id: z.uuid(), when: z.string() }),
  z.object({
    action: z.literal("auto"),
    date: z.string(),
    time: z.string(),
    platforms: targets,
    every: z.enum(["day", "week"]).optional(),
    stagger: z.number().int().min(0).max(180).optional(),
  }),
  z.object({ action: z.enum(["retry", "cancel", "manual"]), ...postKey }),
  z.object({
    action: z.literal("resolve"),
    ...postKey,
    url: z.url().max(4000),
  }),
  z.object({ action: z.enum(["pause", "resume", "links_on", "links_off"]) }),
  z.object({ action: z.literal("purge"), dryRun: z.boolean() }),
]);
export type Action = z.infer<typeof actionSchema>;

const str = (form: URLSearchParams, key: string) => form.get(key) ?? undefined;
const checked = (form: URLSearchParams, key: string) => form.has(key);
export function queueAction(form: URLSearchParams, id?: string) {
  const action = str(form, "action");
  const ids = id ? [id] : form.getAll("id");
  if (action === "treat")
    return {
      action,
      ids,
      preset: str(form, "preset"),
      cropX: Number(str(form, "cropX") ?? 0.5),
    };
  if (action === "crop" || action === "blur_fit")
    return { action: "treat", ids, preset: action };
  if (action === "schedule")
    return {
      action,
      ids,
      platforms: form.getAll("platform").length
        ? form.getAll("platform")
        : platforms,
      when: str(form, "when"),
    };
  return { action, ids };
}

export function postAction(
  form: URLSearchParams,
  id: string,
  platform: string,
) {
  const action = str(form, "action");
  if (action === "schedule" || action === "publish")
    return {
      action,
      ids: [id],
      platforms: [platform],
      when: str(form, "when"),
    };
  if (action === "caption") {
    const options =
      platform === "youtube"
        ? {
            privacy: str(form, "privacy"),
            madeForKids: checked(form, "madeForKids"),
          }
        : platform === "tiktok"
          ? {
              privacy: str(form, "privacy"),
              comments: checked(form, "comments"),
              duet: checked(form, "duet"),
              stitch: checked(form, "stitch"),
              consent: checked(form, "consent"),
            }
          : { shareToFeed: checked(form, "shareToFeed") };
    return {
      action,
      id,
      platform,
      title: str(form, "title"),
      caption: str(form, "caption"),
      options,
    };
  }
  return { action, id, platform, url: str(form, "url") };
}
