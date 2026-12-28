import { z } from "zod";
import { tiktokDisclosureIssue } from "../domain/post-settings";
import {
  httpsMedia,
  jsonPost,
  processing,
  read,
  rejected,
  remote,
  requireOk,
  retryAfter,
  uncertain,
} from "./http";
import {
  PlatformError,
  type Adapter,
  type Delivery,
  type Outcome,
} from "./types";

const root = "https://open.tiktokapis.com/v2/post/publish/";
const envelope = z.object({
  data: z.unknown().optional(),
  error: z.object({ code: z.string() }),
});
const creator = z.object({
  creator_nickname: z.string(),
  creator_username: z.string().optional(),
  privacy_level_options: z.array(z.string()),
  max_video_post_duration_sec: z.number().positive(),
  comment_disabled: z.boolean(),
  duet_disabled: z.boolean(),
  stitch_disabled: z.boolean(),
});
const publishId = z.string().regex(/^[A-Za-z0-9_.~-]+$/);
const initialized = z.object({ publish_id: publishId });
const status = z.object({ status: z.string() });
const denied = new Set([
  "access_token_invalid",
  "scope_not_authorized",
  "invalid_param",
  "rate_limit_exceeded",
  "url_ownership_unverified",
  "privacy_level_option_mismatch",
  "spam_risk_too_many_posts",
  "spam_risk_user_banned_from_posting",
  "reached_active_user_cap",
  "unaudited_client_can_only_post_to_private_accounts",
]);
const unavailableForPosting = new Set([
  "spam_risk_too_many_posts",
  "spam_risk_user_banned_from_posting",
  "reached_active_user_cap",
]);

async function post<T>(
  request: typeof fetch,
  path: string,
  token: string,
  body: unknown,
  schema: z.ZodType<T>,
  stage: string,
  clear?: () => void,
): Promise<T> {
  const response = await remote(
    request,
    root + path,
    jsonPost(token, body),
    stage,
    !!clear,
  );
  const rejectedHttp = rejected(response);
  // TikTok also returns a reason in the error envelope for non-2xx responses.
  const result = await read(response, envelope, stage, !!clear).catch(
    (error: unknown) => {
      if (rejectedHttp) clear?.();
      requireOk(response, stage, !!clear);
      throw error;
    },
  );
  const code = result.error.code;
  if (code !== "ok") {
    const noSideEffect = rejectedHttp || denied.has(code);
    if (noSideEffect) clear?.();
    if (code === "url_ownership_unverified")
      throw new PlatformError(
        "TikTok has not verified the configured media origin or URL prefix.",
      );
    const retry =
      code === "rate_limit_exceeded" ||
      code === "internal_error" ||
      [408, 429].includes(response.status) ||
      response.status >= 500;
    const reason = unavailableForPosting.has(code)
      ? "tiktok_post_unavailable"
      : ["access_token_invalid", "scope_not_authorized"].includes(code)
        ? "tiktok_reconnect"
        : undefined;
    throw new PlatformError(
      `${stage}: TikTok rejected the request.`,
      clear && !noSideEffect ? "needs_check" : retry ? "retry" : "failed",
      retryAfter(response),
      reason,
    );
  }
  if (rejectedHttp) clear?.();
  requireOk(response, stage, !!clear);
  const data = schema.safeParse(result.data);
  if (!data.success)
    throw new PlatformError(
      `${stage}: unexpected response.`,
      clear ? "needs_check" : "retry",
    );
  return data.data;
}

export async function creatorInfo(
  accessToken: string,
  request: typeof fetch = fetch,
): Promise<{
  nickname: string;
  username?: string;
  privacy: string[];
  maxDuration: number;
  commentsDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
}> {
  const info = await post(
    request,
    "creator_info/query/",
    accessToken,
    {},
    creator,
    "TikTok creator info",
  );
  return {
    nickname: info.creator_nickname,
    ...(info.creator_username !== undefined
      ? { username: info.creator_username }
      : {}),
    privacy: info.privacy_level_options,
    maxDuration: info.max_video_post_duration_sec,
    commentsDisabled: info.comment_disabled,
    duetDisabled: info.duet_disabled,
    stitchDisabled: info.stitch_disabled,
  };
}

export function tiktok(request: typeof fetch): Adapter {
  async function check(d: Delivery): Promise<Outcome> {
    const ref = d.ref?.startsWith("publish:")
      ? publishId.safeParse(d.ref.slice(8))
      : undefined;
    if (!ref?.success)
      return uncertain(
        "No recoverable TikTok publish ID. Check the creator account before retrying.",
      );
    const result = await post(
      request,
      "status/fetch/",
      d.account.accessToken,
      { publish_id: ref.data },
      status,
      "TikTok publish status",
    );
    switch (result.status) {
      case "PUBLISH_COMPLETE":
        return { state: "published" };
      case "PROCESSING_DOWNLOAD":
      case "PROCESSING_UPLOAD":
        return processing(15_000);
      case "SEND_TO_USER_INBOX":
        return {
          state: "manual",
          note: "TikTok sent the video to the inbox instead of publishing it.",
        };
      case "FAILED":
        d.saveRef("");
        throw new PlatformError("TikTok could not publish the video.");
      default:
        return uncertain("TikTok reported an unknown publish status.");
    }
  }

  return {
    check,
    async send(d) {
      if (d.ref) return check(d);
      if (d.options.consent !== true)
        return {
          state: "manual",
          note: "Explicit TikTok Direct Post consent is required.",
        };
      const disclosureIssue = tiktokDisclosureIssue(d.options);
      if (disclosureIssue) return { state: "manual", note: disclosureIssue };
      const info = await creatorInfo(d.account.accessToken, request);
      const privacy = d.options.privacy;
      if (!privacy || !info.privacy.includes(privacy))
        return {
          state: "manual",
          note: "Choose a privacy level currently offered by the TikTok creator account.",
        };
      if (
        !Number.isFinite(d.duration) ||
        d.duration <= 0 ||
        d.duration > info.maxDuration
      ) {
        return {
          state: "manual",
          note: "The video duration is outside the TikTok creator account limits.",
        };
      }
      const title = d.caption || d.title;
      if (title.length > 2200)
        throw new PlatformError(
          "TikTok caption exceeds 2200 UTF-16 code units.",
        );
      const body = {
        post_info: {
          title,
          privacy_level: privacy,
          brand_organic_toggle: d.options.brandOrganic === true,
          brand_content_toggle: d.options.brandContent === true,
          disable_comment: info.commentsDisabled || d.options.comments !== true,
          disable_duet: info.duetDisabled || d.options.duet !== true,
          disable_stitch: info.stitchDisabled || d.options.stitch !== true,
        },
        source_info: { source: "PULL_FROM_URL", video_url: httpsMedia(d) },
      };
      d.saveRef("pending:tiktok:init");
      const created = await post(
        request,
        "video/init/",
        d.account.accessToken,
        body,
        initialized,
        "TikTok Direct Post initialization",
        () => d.saveRef(""),
      );
      d.saveRef(`publish:${created.publish_id}`);
      return processing(15_000);
    },
  };
}
