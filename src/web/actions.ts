import { z } from "zod";
import { platforms } from "../db/schema";
import { formatTreatment, legacyTreatment } from "../render/treatment";
import { Problem } from "../domain/errors";
import { optionsSchema } from "../domain/post-settings";

export const clipId = z.uuid();
export const platformId = z.enum(platforms);
const ids = z.array(clipId).min(1).max(1000);
const targets = z.array(platformId).min(1).max(3);
const editTreatment = { action: z.literal("treat"), ids };
const postKey = { id: clipId, platform: platformId };
const reviewed = z.object({
  draftVersion: z.int().nonnegative(),
  renderVersion: z.int().positive(),
});

export const actionSchema = z.discriminatedUnion("action", [
  z.discriminatedUnion("preset", [
    legacyTreatment.extend(editTreatment),
    formatTreatment.extend({
      ...editTreatment,
      formatId: z.string().max(64).optional(),
    }),
  ]),
  z.object({ action: z.enum(["render", "approve", "reject"]), ids }),
  z.object({
    action: z.literal("caption"),
    ...postKey,
    title: z.string().max(500).optional(),
    titleSource: z.enum(["shared", "override"]).optional(),
    caption: z.string().max(10000).optional(),
    captionSource: z.enum(["shared", "override"]).optional(),
    draftVersion: z.int().nonnegative().optional(),
    consentProof: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    options: optionsSchema.optional(),
  }),
  z.object({
    action: z.literal("schedule"),
    ids,
    platforms: targets,
    when: z.string().min(1),
    review: reviewed.optional(),
  }),
  z.object({
    action: z.literal("publish"),
    ids,
    platforms: targets,
    review: reviewed.optional(),
  }),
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
  z.object({ action: z.enum(["links_on", "links_off"]) }),
  z.object({ action: z.literal("purge"), dryRun: z.boolean() }),
]);
export type Action = z.input<typeof actionSchema>;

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
      layout:
        str(form, "preset") === "format"
          ? readLayout(form.get("layout"))
          : undefined,
      formatId: str(form, "formatId"),
      normalizeAudio: form.has("audioSetting")
        ? checked(form, "normalizeAudio")
        : undefined,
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
function readLayout(raw: string | null): unknown {
  try {
    return JSON.parse(raw ?? "null");
  } catch {
    throw new Problem("Invalid video format.");
  }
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
      review:
        platform === "tiktok" &&
        form.has("reviewDraft") &&
        form.has("reviewRender")
          ? {
              draftVersion: Number(form.get("reviewDraft")),
              renderVersion: Number(form.get("reviewRender")),
            }
          : undefined,
    };
  if (action === "caption") {
    const privacy = str(form, "privacy");
    const visibility = privacy === undefined ? {} : { privacy };
    const options =
      platform === "youtube"
        ? {
            ...visibility,
            madeForKids: checked(form, "madeForKids"),
          }
        : platform === "tiktok"
          ? {
              ...visibility,
              comments: checked(form, "comments"),
              duet: checked(form, "duet"),
              stitch: checked(form, "stitch"),
              consent: checked(form, "consent"),
              discloseCommercial: checked(form, "discloseCommercial"),
              brandOrganic:
                checked(form, "discloseCommercial") &&
                checked(form, "brandOrganic"),
              brandContent:
                checked(form, "discloseCommercial") &&
                checked(form, "brandContent"),
            }
          : { shareToFeed: checked(form, "shareToFeed") };
    return {
      action,
      id,
      platform,
      title: str(form, "title"),
      titleSource: str(form, "titleSource"),
      caption: str(form, "caption"),
      captionSource: str(form, "captionSource"),
      draftVersion: form.has("draftVersion")
        ? Number(form.get("draftVersion"))
        : undefined,
      consentProof: str(form, "consentProof"),
      options,
    };
  }
  return { action, id, platform, url: str(form, "url") };
}
