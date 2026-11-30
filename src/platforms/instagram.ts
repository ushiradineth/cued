import { z } from "zod";
import {
  bearer,
  httpsMedia,
  id,
  processing,
  read,
  rejected,
  remote,
  requireOk,
  uncertain,
} from "./http";
import {
  PlatformError,
  type Adapter,
  type Delivery,
  type Outcome,
} from "./types";

export const graph = "https://graph.instagram.com/v26.0/";
const resourceId = z.object({ id });
const containerState = z.object({ status_code: z.string() });
const media = z.object({ permalink: z.string().optional() });

export function instagram(request: typeof fetch): Adapter {
  async function get<T>(
    d: Delivery,
    resource: string,
    fields: string,
    schema: z.ZodType<T>,
    stage: string,
  ): Promise<T> {
    const response = await remote(
      request,
      `${graph}${resource}?${new URLSearchParams({ fields })}`,
      { headers: bearer(d.account.accessToken) },
      stage,
    );
    requireOk(response, stage);
    return read(response, schema, stage);
  }

  async function post(
    d: Delivery,
    edge: string,
    body: Record<string, string>,
    stage: string,
    onRejected: (r: Response) => void,
  ): Promise<string> {
    const account = id.safeParse(d.account.id);
    if (!account.success)
      throw new PlatformError("Invalid Instagram account ID.");
    const response = await remote(
      request,
      `${graph}${account.data}/${edge}`,
      {
        method: "POST",
        headers: bearer(d.account.accessToken),
        body: new URLSearchParams(body),
      },
      stage,
      true,
    );
    onRejected(response);
    requireOk(response, stage, true);
    return (await read(response, resourceId, stage, true)).id;
  }

  async function check(d: Delivery): Promise<Outcome> {
    const ref = d.ref ?? "";
    if (ref.startsWith("media:")) {
      const published = id.safeParse(ref.slice(6));
      if (!published.success)
        return uncertain("Invalid Instagram media reference.");
      const result = await get(
        d,
        published.data,
        "permalink",
        media,
        "Instagram permalink lookup",
      );
      if (!result.permalink) return processing(10_000);
      try {
        const url = new URL(result.permalink);
        if (
          ["https://www.instagram.com", "https://instagram.com"].includes(
            url.origin,
          ) &&
          !url.username &&
          !url.password &&
          /^\/(reel|reels|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
        ) {
          return { state: "published", url: `${url.origin}${url.pathname}` };
        }
      } catch {
        // Skip malformed permalinks.
      }
      return uncertain("Instagram returned an invalid permalink.");
    }
    const match = /^(container|pending:instagram:publish):(.+)$/.exec(ref);
    const container = id.safeParse(match?.[2]);
    if (!container.success)
      return uncertain("No recoverable Instagram container ID.");
    const committing = match?.[1] === "pending:instagram:publish";
    const result = await get(
      d,
      container.data,
      "status_code",
      containerState,
      "Instagram container status",
    );
    switch (result.status_code) {
      case "IN_PROGRESS":
        return processing(10_000);
      case "PUBLISHED":
        return uncertain(
          "Instagram shows the container as published, but no media ID was recovered. Check the account before retrying.",
        );
      case "EXPIRED":
      case "ERROR":
        if (committing)
          return uncertain(
            "Instagram could not confirm the result of the publish request.",
          );
        d.saveRef("");
        throw new PlatformError(
          "Instagram could not prepare the Reel or the container expired.",
        );
      case "FINISHED": {
        if (committing)
          return uncertain(
            "Instagram did not confirm the prior publish request. Check the account before retrying.",
          );
        d.saveRef(`pending:instagram:publish:${container.data}`);
        const published = await post(
          d,
          "media_publish",
          { creation_id: container.data },
          "Instagram Reel publishing",
          (response) => {
            // Graph uses HTTP 400 for many errors, including an already-published container.
            if ([401, 429].includes(response.status))
              d.saveRef(`container:${container.data}`);
            else if (!response.ok && rejected(response))
              throw new PlatformError(
                "Instagram could not confirm the Reel publish request.",
                "needs_check",
              );
          },
        );
        d.saveRef(`media:${published}`);
        return processing(5_000);
      }
      default:
        return uncertain("Instagram returned an unknown container status.");
    }
  }

  return {
    check,
    async send(d) {
      if (d.ref) return check(d);
      if (!id.safeParse(d.account.id).success)
        throw new PlatformError("Invalid Instagram account ID.");
      const body = {
        media_type: "REELS",
        video_url: httpsMedia(d),
        caption: d.caption,
        share_to_feed: String(d.options.shareToFeed ?? true),
      };
      d.saveRef("pending:instagram:create");
      const created = await post(
        d,
        "media",
        body,
        "Instagram Reel container creation",
        (response) => {
          if (rejected(response)) d.saveRef("");
        },
      );
      d.saveRef(`container:${created}`);
      return processing(10_000);
    },
  };
}
