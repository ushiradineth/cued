import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { and, desc, eq, gte, isNotNull } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import css from "./static/app.css" with { type: "text" };
import js from "./static/app.js" with { type: "text" };
import htmx from "htmx.org/dist/htmx.min.js" with { type: "text" };
import shaScript from "js-sha256/build/sha256.min.js" with { type: "text" };
import type { Config } from "../config";
import type { Db } from "../db/client";
import { platforms, posts, workers } from "../db/schema";
import {
  clipSummary,
  currentRender,
  getClip,
  listClips,
  queueRender,
  readyRender,
  setReview,
  treat,
} from "../domain/clips";
import { Problem } from "../domain/errors";
import { getPost, Posts, postViews } from "../domain/posts";
import { localDate, localToMillis, plusDays, weekOf } from "../domain/time";
import { AccountVault, instagramGrantExpired } from "../jobs/accounts";
import { linksActive, safeMessage } from "../jobs/publisher";
import { purge } from "../jobs/purge";
import { RenderJobs } from "../jobs/render";
import { getSetting, setSetting } from "../jobs/settings";
import { verifyLink } from "../media/links";
import { serveFile, type MediaStore } from "../media/store";
import { bodyChunk, hashValue, initUpload, Uploads } from "../media/uploads";
import { creatorInfo } from "../platforms/tiktok";
import { PlatformError } from "../platforms/types";
import {
  actionSchema,
  clipId,
  platformId,
  postAction,
  queueAction,
} from "./actions";
import {
  canRenderTreated,
  queueModel,
  queueState,
  queueUrl,
} from "./queue-model";
import { Calendar, ClipPage, ErrorPage, Queue, SystemPage } from "./views";

function equal(wanted: string, provided: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(wanted), digest(provided));
}

function auth(header: string, token: string, basic: boolean) {
  if (header.startsWith("Bearer "))
    return equal(token, header.slice(7)) ? "bearer" : null;
  if (!basic || !header.startsWith("Basic ")) return null;
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  return decoded.startsWith("admin:") && equal(token, decoded.slice(6))
    ? "basic"
    : null;
}

async function parseJson(c: Context) {
  const data = await bodyChunk(c.req.raw, 128 * 1024);
  try {
    return JSON.parse(data.toString()) as unknown;
  } catch {
    throw new Problem("Invalid JSON body.");
  }
}

async function parseForm(c: Context) {
  if (
    !c.req
      .header("content-type")
      ?.startsWith("application/x-www-form-urlencoded")
  )
    throw new Problem("Unsupported form encoding.");
  return new URLSearchParams(
    (await bodyChunk(c.req.raw, 128 * 1024)).toString(),
  );
}

const formatIssue = (error: z.ZodError) =>
  error.issues
    .map((i) => `${i.path.join(".") || "Request"}: ${i.message}`)
    .join("; ");

export function createApp(
  db: Db,
  config: Config,
  media: MediaStore,
  vault = new AccountVault(db, config),
) {
  const app = new Hono();
  const upload = new Uploads(db, media);
  const worker = new RenderJobs(db, media, config.maxExport);
  const schedule = new Posts(db, {
    timeZone: config.timeZone,
    dailyCap: config.dailyCap,
    accountId: (p) => (config.credentials[p] ? vault.get(p)?.id : undefined),
    hasPublicLinks: () => linksActive(db, config),
  });

  app.use("*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Content-Type-Options", "nosniff");
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; img-src 'self'; media-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    if (c.req.path === "/healthz" && c.req.method === "GET")
      return c.text("ok");
    const isWorker = c.req.path.startsWith("/worker/");
    const method = auth(
      c.req.header("Authorization") ?? "",
      isWorker ? config.workerToken : config.apiToken,
      !isWorker,
    );
    if (!method) {
      if (!isWorker && !c.req.path.startsWith("/api/"))
        c.header("WWW-Authenticate", 'Basic realm="Clips", charset="UTF-8"');
      return c.text("Authentication required.", 401);
    }
    if (!["GET", "HEAD"].includes(c.req.method)) {
      const origin = c.req.header("Origin");
      if (
        (origin && origin !== config.appOrigin) ||
        (method === "basic" && origin !== config.appOrigin)
      ) {
        throw new Problem("Cross-origin writes are not permitted.", 403);
      }
    }
    await next();
  });

  app.onError((error, c) => {
    let status = 500 as 500 | Problem["status"];
    let message = "Unexpected server error.";
    if (error instanceof z.ZodError) {
      status = 400;
      message = formatIssue(error);
    } else if (error instanceof Problem) {
      ({ status, message } = error);
    } else console.error(safeMessage(error));
    if (/^\/(api|worker|uploads)(\/|$)/.test(c.req.path))
      return c.json({ error: message }, status);
    return c.html(<ErrorPage message={message} />, status);
  });

  const latestWorker = () =>
    db.select().from(workers).orderBy(desc(workers.seenAt)).get() ?? null;
  const system = () => {
    const start = localToMillis(
      `${localDate(Date.now(), config.timeZone)}T00:00`,
      config.timeZone,
    );
    return {
      accounts: platforms.map((platform) => {
        const account = vault.get(platform);
        const expired = instagramGrantExpired(account);
        const today = db
          .select({ id: posts.id })
          .from(posts)
          .where(
            and(
              eq(posts.platform, platform),
              isNotNull(posts.publishedAt),
              gte(posts.publishedAt, start),
            ),
          )
          .all().length;
        return {
          platform,
          configured: !!config.credentials[platform],
          connected: !!account && !expired,
          expired,
          name: account?.name,
          expiresAt: account?.expiresAt,
          today,
        };
      }),
      worker: latestWorker(),
      free: media.freeBytes(),
      paused: getSetting(db, "paused") === "on",
      publicLinks: linksActive(db, config),
      publicConfigured: !!config.publicOrigin,
      timeZone: config.timeZone,
    };
  };

  const renderClip = (id: string) =>
    db.transaction((tx) => queueRender(tx, getClip(tx, id), Date.now()));
  function action(input: unknown) {
    const a = actionSchema.parse(input);
    switch (a.action) {
      case "treat":
        return {
          versions: a.ids.map((id) =>
            treat(db, id, { preset: a.preset, cropX: a.cropX ?? 0.5 }),
          ),
        };
      case "render":
        return { jobs: a.ids.map(renderClip) };
      case "approve":
      case "reject":
        a.ids.forEach((id) => setReview(db, id, a.action === "approve"));
        break;
      case "caption":
        schedule.caption(a.id, a.platform, {
          title: a.title,
          caption: a.caption,
          options: a.options,
        });
        break;
      case "schedule":
        return schedule.schedule(a.ids, a.platforms, a.when);
      case "publish":
        return schedule.schedule(a.ids, a.platforms);
      case "move":
        schedule.move(a.id, a.when);
        break;
      case "auto":
        return schedule.auto(a.date, a.time, a.platforms);
      case "retry":
        schedule.retry(a.id, a.platform);
        break;
      case "manual":
        schedule.manual(a.id, a.platform);
        break;
      case "resolve":
        schedule.resolve(a.id, a.platform, a.url);
        break;
      case "cancel":
        schedule.cancel(a.id, a.platform);
        break;
      case "pause":
      case "resume":
        setSetting(db, "paused", a.action === "pause" ? "on" : "off");
        break;
      case "links_on":
      case "links_off":
        if (a.action === "links_on" && !config.publicOrigin)
          throw new Problem("Configure the public export origin first.", 409);
        setSetting(db, "links", a.action === "links_on" ? "on" : "off");
        break;
      case "purge":
        return purge(db, media, config, a.dryRun);
    }
    return { ok: true };
  }

  const clipData = (id: string) => ({
    clip: clipSummary(db, getClip(db, id)),
    posts: postViews(db, id),
  });
  const viewClip = async (id: string) => {
    const data = clipData(id);
    const account = vault.get("tiktok");
    const target = data.posts.find((p) => p.platform === "tiktok");
    if (
      !account ||
      !config.credentials.tiktok ||
      !["draft", "cancelled"].includes(target?.status ?? "")
    )
      return data;
    try {
      return {
        ...data,
        creator: await creatorInfo((await vault.live("tiktok")).accessToken),
      };
    } catch (error) {
      return {
        ...data,
        message: `TikTok: ${safeMessage(error, [account.accessToken, account.refreshToken ?? ""])}`,
      };
    }
  };
  const calendar = (query?: string) => {
    const week = weekOf(query, config.timeZone);
    return {
      week,
      previous: plusDays(week, -7),
      next: plusDays(week, 7),
      days: schedule.calendar(week),
      timeZone: config.timeZone,
    };
  };

  app.get("/", (c) => {
    const state = queueState(new URL(c.req.url).searchParams);
    const model = queueModel(listClips(db), state);
    return c.html(
      <Queue
        model={model}
        timeZone={config.timeZone}
        previews={
          new Set(
            model.clips
              .filter((clip) => existsSync(media.thumb(clip.id, 2)))
              .map((clip) => clip.id),
          )
        }
        worker={latestWorker()}
        free={media.freeBytes()}
      />,
    );
  });
  app.get("/clips/:id", async (c) =>
    c.html(
      <ClipPage
        {...await viewClip(clipId.parse(c.req.param("id")))}
        timeZone={config.timeZone}
      />,
    ),
  );
  app.get("/calendar", (c) =>
    c.html(<Calendar {...calendar(c.req.query("week"))} />),
  );
  app.get("/system", (c) => c.html(<SystemPage {...system()} />));
  app.get("/static/app.css", (c) =>
    c.body(css, 200, { "Content-Type": "text/css; charset=utf-8" }),
  );
  app.get("/static/app.js", (c) =>
    c.body(js, 200, { "Content-Type": "text/javascript; charset=utf-8" }),
  );
  app.get("/static/htmx.js", (c) =>
    c.body(htmx, 200, { "Content-Type": "text/javascript; charset=utf-8" }),
  );
  app.get("/static/sha256.js", (c) =>
    c.body(shaScript, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
    }),
  );

  app.get("/api/clips", (c) =>
    c.json(listClips(db, (c.req.query("status") ?? "").slice(0, 120))),
  );
  app.get("/api/clips/:id", (c) =>
    c.json(clipData(clipId.parse(c.req.param("id")))),
  );
  app.get("/api/calendar", (c) => c.json(calendar(c.req.query("week"))));
  app.get("/api/system", (c) => c.json(system()));
  app.post("/api/action", async (c) => c.json(action(await parseJson(c))));

  app.post("/ui/queue", async (c) => {
    const form = await parseForm(c);
    if (form.get("action") === "render_treated") {
      for (const clip of listClips(db).filter(canRenderTreated))
        renderClip(clip.id);
    } else action(queueAction(form));
    return c.redirect(queueUrl(queueState(form)), 303);
  });
  app.post("/ui/clips/:id", async (c) => {
    const id = clipId.parse(c.req.param("id"));
    action(queueAction(await parseForm(c), id));
    return c.redirect(`/clips/${id}`, 303);
  });
  app.post("/ui/clips/:id/posts/:platform", async (c) => {
    const id = clipId.parse(c.req.param("id"));
    const platform = platformId.parse(c.req.param("platform"));
    action(postAction(await parseForm(c), id, platform));
    return c.redirect(`/clips/${id}#${platform}`, 303);
  });
  app.post("/ui/calendar", async (c) => {
    const form = await parseForm(c);
    const mode = form.get("action");
    const when = form.get("when") ?? "";
    const date = form.get("date") ?? when.slice(0, 10);
    action({
      action: mode,
      when,
      id: form.get("id"),
      date,
      time: form.get("time"),
      platforms: form.getAll("platform"),
    });
    return c.redirect(`/calendar?week=${weekOf(date, config.timeZone)}`, 303);
  });
  app.post("/ui/system", async (c) => {
    const mode = (await parseForm(c)).get("action");
    if (mode === "purge" || mode === "purge_preview") {
      const result = purge(db, media, config, mode === "purge_preview");
      return c.html(
        <SystemPage
          {...system()}
          message={`${result.dryRun ? "Eligible" : "Deleted"}: ${result.originals.length} original(s), ${result.exports.length} export(s).`}
        />,
      );
    }
    action({ action: mode });
    return c.redirect("/system", 303);
  });

  app.post("/oauth/:platform/start", (c) =>
    c.redirect(vault.start(platformId.parse(c.req.param("platform"))), 303),
  );
  app.post("/api/oauth/:platform", (c) =>
    c.json({ url: vault.start(platformId.parse(c.req.param("platform"))) }),
  );
  app.get("/oauth/:platform/callback", async (c) => {
    c.header("Referrer-Policy", "no-referrer");
    const state = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .parse(c.req.query("state"));
    const code =
      c.req.query("error") === undefined
        ? z.string().min(1).max(8192).parse(c.req.query("code"))
        : undefined;
    const platform = platformId.parse(c.req.param("platform"));
    try {
      await vault.finish(platform, state, code);
    } catch (error) {
      if (error instanceof Problem) throw error;
      if (platform === "instagram" && error instanceof PlatformError)
        throw new Problem(error.message, 409);
      throw new Problem(
        "The OAuth exchange failed. Check the redirect URI, app credentials and account permissions.",
        409,
      );
    }
    return c.redirect("/system", 303);
  });

  app.post("/uploads", async (c) =>
    c.json(upload.start(initUpload.parse(await parseJson(c))), 201),
  );
  app.put("/uploads/:id", async (c) => {
    const offset = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(c.req.header("Upload-Offset"));
    return c.json(
      await upload.append(clipId.parse(c.req.param("id")), offset, c.req.raw),
    );
  });
  app.post("/uploads/:id/finish", async (c) => {
    const { sha256 } = z
      .object({ sha256: hashValue.optional() })
      .parse(await parseJson(c));
    return c.json(
      await upload.finish(clipId.parse(c.req.param("id")), sha256),
      201,
    );
  });

  app.on(["GET", "HEAD"], "/clips/:id/media/:kind", (c) => {
    const clip = getClip(db, clipId.parse(c.req.param("id")));
    if (c.req.param("kind") === "original" && clip.originalPurgedAt === null)
      return serveFile(c.req.raw, media.original(clip.id), "video/mp4");
    if (c.req.param("kind") === "export") {
      const platform = c.req.query("platform");
      const pinned = platform
        ? getPost(db, clip.id, platformId.parse(platform)).renderId
        : null;
      const render = pinned ? readyRender(db, pinned) : currentRender(db, clip);
      if (render?.status === "ready" && render.purgedAt === null) {
        const filename = `${clip.id}-v${render.version}.mp4`;
        return serveFile(
          c.req.raw,
          media.exportPath(clip.id, render.version),
          "video/mp4",
          c.req.query("download") === "1" ? filename : undefined,
        );
      }
    }
    throw new Problem("Media not found.", 404);
  });
  app.get("/clips/:id/thumb/:frame", (c) => {
    const id = clipId.parse(c.req.param("id"));
    const frame = z.coerce
      .number()
      .int()
      .min(0)
      .max(4)
      .parse(c.req.param("frame"));
    return serveFile(c.req.raw, media.thumb(id, frame), "image/jpeg");
  });

  const lease = (c: Context) => clipId.parse(c.req.header("X-Lease-Token"));
  app.post("/worker/claim", async (c) => {
    const { name } = z
      .object({ name: z.string().min(1).max(120) })
      .parse(await parseJson(c));
    return c.json({ job: worker.claim(name) });
  });
  app.get("/worker/jobs/:id/original", (c) =>
    serveFile(
      c.req.raw,
      worker.original(clipId.parse(c.req.param("id")), lease(c)),
      "video/mp4",
    ),
  );
  app.post("/worker/jobs/:id/renew", (c) => {
    worker.renew(clipId.parse(c.req.param("id")), lease(c));
    return c.body(null, 204);
  });
  app.put("/worker/jobs/:id/export", async (c) => {
    const encoder = z
      .enum(["h264_videotoolbox", "libx264"])
      .parse(c.req.header("X-Encoder"));
    const body = c.req.raw.body;
    if (!body) throw new Problem("Missing export body.");
    await worker.complete(
      clipId.parse(c.req.param("id")),
      lease(c),
      encoder,
      body,
    );
    return c.body(null, 204);
  });
  app.post("/worker/jobs/:id/fail", async (c) => {
    const { error } = z
      .object({ error: z.string().max(1000) })
      .parse(await parseJson(c));
    worker.fail(clipId.parse(c.req.param("id")), lease(c), error);
    return c.body(null, 204);
  });
  return { app, upload };
}

export function createPublicMedia(
  db: Db,
  config: Config,
  media: MediaStore,
  clock = Date.now,
) {
  return (req: Request) => {
    const notFound = () =>
      new Response(null, {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    if (!linksActive(db, config) || !["GET", "HEAD"].includes(req.method))
      return notFound();
    const url = new URL(req.url);
    if (url.search) return notFound();
    const id = verifyLink(config.mediaKey!, url.pathname, clock());
    if (!id) return notFound();
    try {
      const render = readyRender(db, id);
      return serveFile(
        req,
        media.exportPath(render.clipId, render.version),
        "video/mp4",
      );
    } catch {
      return notFound();
    }
  };
}
