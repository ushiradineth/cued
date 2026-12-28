import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
} from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import css from "./static/app.css" with { type: "text" };
import calendarCss from "./static/calendar.css" with { type: "text" };
import systemCss from "./static/system.css" with { type: "text" };
import formatCss from "./static/format-editor.css" with { type: "text" };
import js from "./static/app.js" with { type: "text" };
import formatEditor from "./static/format-editor.js" with { type: "text" };
import publicHome from "./site/index.html" with { type: "text" };
import publicTerms from "./site/terms.html" with { type: "text" };
import publicPrivacy from "./site/privacy.html" with { type: "text" };
import publicSiteCss from "./site/site.css" with { type: "text" };
import { browserGeometry } from "./geometry-asset" with { type: "macro" };
import htmx from "htmx.org/dist/htmx.min.js" with { type: "text" };
import shaScript from "js-sha256/build/sha256.min.js" with { type: "text" };
import type { Config } from "../config";
import type { Db } from "../db/client";
import { clips, platforms, posts, workers } from "../db/schema";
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
import {
  displayedFormat,
  formatAction,
  listVideoFormats,
  writeVideoFormat,
} from "../domain/formats";
import {
  deletePostTemplate,
  duplicatePostTemplate,
  getPost,
  getPostTemplate,
  listPostTemplates,
  Posts,
  postViews,
  savePostTemplate,
  templateFromClip,
} from "../domain/posts";
import {
  hashtagsText,
  tiktokCreatorIssue,
  sharedCaptionText,
  sharedTitleText,
  templateName,
} from "../domain/post-settings";
import { localDate, localToMillis, plusDays, weekOf } from "../domain/time";
import { AccountVault, instagramGrantExpired } from "../jobs/accounts";
import { linksActive, safeMessage } from "../jobs/publisher";
import { purge } from "../jobs/purge";
import { RenderJobs } from "../jobs/render";
import { getSetting, setSetting } from "../jobs/settings";
import { verifyLink } from "../media/links";
import { sourceFormat } from "../media/source-format";
import { serveFile, type MediaStore } from "../media/store";
import { bodyChunk, hashValue, initUpload, Uploads } from "../media/uploads";
import { creatorInfo } from "../platforms/tiktok";
import { PlatformError } from "../platforms/types";
import type { Platform } from "../platforms/types";
import {
  actionSchema,
  clipId,
  platformId,
  postAction,
  queueAction,
} from "./actions";
import { calendarPeriod, monthPath, weekPath } from "./calendar-model";
import { Calendar, type AutoFill } from "./calendar";
import { FormatsPage } from "./formats-page";
import {
  canRenderTreated,
  queueModel,
  queueState,
  queueUrl,
} from "./queue-model";
import {
  lastRenderFailure,
  queueCounts,
  systemJobs,
  workerStatus,
} from "./system-model";
import { SystemPage } from "./system";
import {
  createDashboardSession,
  safeReturnTo,
  SignInPage,
  signInLocation,
} from "./sign-in";
import { readTemplateForm, templatePageUrl, TemplatesPage } from "./templates";
import { ClipPage, ErrorPage, Queue, type ClipProps } from "./views";
const geometryScript = browserGeometry();

function equal(wanted: string, provided: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(wanted), digest(provided));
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
function formIssue(error: unknown) {
  if (error instanceof z.ZodError)
    return { text: formatIssue(error), status: 400 as const };
  if (error instanceof Problem)
    return { text: error.message, status: error.status };
  throw error;
}

export function createApp(
  db: Db,
  config: Config,
  media: MediaStore,
  vault = new AccountVault(db, config),
) {
  const app = new Hono();
  const sessions = createDashboardSession(config);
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
    const { path, method } = c.req;
    if (
      path === "/signin" ||
      (path === "/static/app.css" && (method === "GET" || method === "HEAD"))
    )
      return next();
    const isWorker = path.startsWith("/worker/");
    const apiOnly = /^(?:\/api|\/worker)(?:\/|$)/.test(path);
    const header = c.req.header("Authorization") ?? "";
    const bearer =
      header.startsWith("Bearer ") &&
      equal(isWorker ? config.workerToken : config.apiToken, header.slice(7));
    const cookie = !apiOnly && sessions.hasSession(c);
    if (!bearer && !cookie) {
      if (
        (path === "/" ||
          path === "/terms" ||
          path === "/privacy" ||
          path === "/site.css") &&
        (method === "GET" || method === "HEAD")
      )
        return next();
      if (
        method === "GET" &&
        !apiOnly &&
        !/^\/(?:uploads|static|oauth)\b|\/(?:media|thumb)\//.test(path)
      ) {
        const url = new URL(c.req.url);
        return c.redirect(signInLocation(url.pathname + url.search), 303);
      }
      return c.text("Authentication required.", 401);
    }
    if (!["GET", "HEAD"].includes(method)) {
      const origin = c.req.header("Origin");
      if (
        (origin && origin !== config.appOrigin) ||
        (!bearer && !sessions.isSameOrigin(c))
      ) {
        throw new Problem("Cross-origin writes are not permitted.", 403);
      }
    }
    await next();
  });
  app.get("/signin", (c) =>
    c.html(<SignInPage returnTo={safeReturnTo(c.req.query("returnTo"))} />),
  );
  app.post("/signin", async (c) => {
    if (!sessions.isSameOrigin(c)) return c.text("Forbidden", 403);
    if (
      !c.req
        .header("Content-Type")
        ?.startsWith("application/x-www-form-urlencoded")
    )
      return c.text("Unsupported form encoding.", 415);
    const form = new URLSearchParams(
      (await bodyChunk(c.req.raw, 8192)).toString(),
    );
    const target = safeReturnTo(form.get("returnTo"));
    const result = sessions.attempt(form.get("username"), form.get("password"));
    if (result.kind === "limited") {
      c.header("Retry-After", String(result.retryAfter));
      return c.html(
        <SignInPage
          returnTo={target}
          error="Too many attempts. Try again shortly."
        />,
        429,
      );
    }
    if (result.kind === "invalid")
      return c.html(
        <SignInPage
          returnTo={target}
          error="Incorrect username or password."
        />,
        401,
      );
    sessions.setSession(c);
    return c.redirect(target, 303);
  });
  app.post("/logout", (c) => {
    if (!sessions.isSameOrigin(c)) return c.text("Forbidden", 403);
    sessions.clearSession(c);
    return c.redirect("/signin", 303);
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
    return c.html(
      <ErrorPage
        message={message}
        status={status}
        system={c.req.path.startsWith("/oauth/") || c.req.path === "/ui/system"}
      />,
      status,
    );
  });
  app.notFound((c) =>
    /^\/(api|worker|uploads|static)(\/|$)/.test(c.req.path)
      ? c.text("404 Not Found", 404)
      : c.html(
          <ErrorPage
            message="This dashboard page doesn’t exist."
            status={404}
          />,
          404,
        ),
  );

  const latestWorker = () =>
    db.select().from(workers).orderBy(desc(workers.seenAt)).get() ?? null;
  const currentWorkerStatus = (worker = latestWorker()) => {
    const now = Date.now();
    return workerStatus(worker, lastRenderFailure(db, now), now);
  };
  const startOfDay = () =>
    localToMillis(
      `${localDate(Date.now(), config.timeZone)}T00:00`,
      config.timeZone,
    );
  const system = () => {
    const start = startOfDay();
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
          scopes: account?.scopes,
          expiresAt: account?.expiresAt,
          today,
        };
      }),
      worker: latestWorker(),
      free: media.freeBytes(),
      publicLinks: linksActive(db, config),
      publicConfigured: !!config.publicOrigin,
      timeZone: config.timeZone,
    };
  };
  const systemPage = () => {
    const current = system();
    return {
      ...current,
      workerStatus: currentWorkerStatus(current.worker),
      ...media.space(),
      ...systemJobs(db, startOfDay()),
      totals: queueCounts(db),
      dailyCap: config.dailyCap,
      originalDays: config.originalDays,
      exportDays: config.exportDays,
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
            treat(db, id, a, a.preset === "format" ? a.formatId : undefined),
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
          titleSource: a.titleSource,
          caption: a.caption,
          captionSource: a.captionSource,
          options: a.options,
          consentProof: a.consentProof,
          draftVersion: a.draftVersion,
        });
        break;
      case "schedule":
        return schedule.schedule(a.ids, a.platforms, a.when, a.review);
      case "publish":
        return schedule.schedule(a.ids, a.platforms, undefined, a.review);
      case "move":
        schedule.move(a.id, a.when);
        break;
      case "auto": {
        const { count } = schedule.auto(a.date, a.time, a.platforms, a);
        return { count };
      }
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
  const operatorHealth = () => {
    const counts = queueCounts(db);
    return {
      workerStatus: currentWorkerStatus(),
      rendering: counts.render.active,
      publishing: counts.publish.active,
    };
  };
  const framesFor = (id: string) =>
    [0, 1, 2, 3, 4].filter((frame) => existsSync(media.thumb(id, frame)));
  const viewClip = async (id: string): Promise<ClipProps> => {
    const record = getClip(db, id);
    const clip = clipSummary(db, record);
    const render = currentRender(db, record);
    const formats = listVideoFormats(db);
    const data = {
      clip,
      posts: postViews(db, id),
      sharedCaption: record.sharedCaption,
      sharedHashtags: record.sharedHashtags,
      layout: record.layout,
      formats,
      formatSource: displayedFormat(
        formats,
        record.formatSource,
        record.layout,
      ),
      templates: listPostTemplates(db),
      timeZone: config.timeZone,
      health: operatorHealth(),
      fps: record.fps,
      frames: clip.hasOriginal ? framesFor(id) : [],
      sourceAvailable: clip.hasOriginal && existsSync(media.original(id)),
      exportAvailable:
        clip.hasExport && existsSync(media.exportPath(id, clip.version)),
      previous: db
        .select({ id: clips.id })
        .from(clips)
        .where(lt(clips.id, id))
        .orderBy(desc(clips.id))
        .limit(1)
        .get()?.id,
      next: db
        .select({ id: clips.id })
        .from(clips)
        .where(gt(clips.id, id))
        .orderBy(asc(clips.id))
        .limit(1)
        .get()?.id,
      render: render
        ? { encoder: render.encoder, size: render.size }
        : undefined,
    };
    const target = data.posts.find((post) => post.platform === "tiktok");
    if (
      !target ||
      !["draft", "cancelled", "queued", "uploading", "processing"].includes(
        target.status,
      )
    )
      return data;
    if (!config.credentials.tiktok)
      return {
        ...data,
        creatorIssue:
          "TikTok is not configured. Configure TikTok before posting.",
      };
    const account = vault.get("tiktok");
    if (!account)
      return {
        ...data,
        creatorIssue:
          "Connect TikTok in System before scheduling or publishing.",
      };
    try {
      return {
        ...data,
        creator: await creatorInfo((await vault.live("tiktok")).accessToken),
      };
    } catch (error) {
      const creatorIssue =
        error instanceof PlatformError && error.reason === "tiktok_reconnect"
          ? "Reconnect TikTok in System before scheduling or publishing."
          : error instanceof PlatformError &&
              error.reason === "tiktok_post_unavailable"
            ? "TikTok isn't accepting posts from this account right now. Try again later."
            : "TikTok creator information is unavailable. Try again later.";
      return {
        ...data,
        creatorIssue,
      };
    }
  };
  const calendar = (query?: string) => {
    const week = weekOf(query, config.timeZone);
    return {
      week,
      previous: plusDays(week, -7),
      next: plusDays(week, 7),
      days: schedule.calendar(week).map(({ date, items }) => ({
        date,
        items: items.map(({ date: _, movable: __, ...item }) => item),
      })),
      timeZone: config.timeZone,
    };
  };
  const calendarPage = (period: ReturnType<typeof calendarPeriod>) => ({
    period,
    days: schedule.calendar(period.start, period.count),
    clips: schedule.unscheduled(),
    timeZone: config.timeZone,
    health: operatorHealth(),
  });

  app.on(["GET", "HEAD"], "/", (c) => {
    const header = c.req.header("Authorization") ?? "";
    const authenticated =
      sessions.hasSession(c) ||
      (header.startsWith("Bearer ") && equal(config.apiToken, header.slice(7)));
    if (!authenticated) {
      const html = String(publicHome).replace(
        "<!-- cued:sign-in -->",
        '<a href="/signin">Sign in</a>',
      );
      const headers = { "Content-Type": "text/html; charset=utf-8" };
      return c.req.method === "HEAD"
        ? c.body(null, 200, headers)
        : c.body(html, 200, headers);
    }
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
        workerStatus={currentWorkerStatus()}
      />,
    );
  });
  const publicAsset =
    (content: string, contentType: string) => (c: Context) => {
      const headers = { "Content-Type": contentType };
      return c.req.method === "HEAD"
        ? c.body(null, 200, headers)
        : c.body(content, 200, headers);
    };
  app.on(
    ["GET", "HEAD"],
    "/terms",
    publicAsset(String(publicTerms), "text/html; charset=utf-8"),
  );
  app.on(
    ["GET", "HEAD"],
    "/privacy",
    publicAsset(String(publicPrivacy), "text/html; charset=utf-8"),
  );
  app.on(
    ["GET", "HEAD"],
    "/site.css",
    publicAsset(String(publicSiteCss), "text/css; charset=utf-8"),
  );
  app.get("/clips/:id", async (c) =>
    c.html(
      <ClipPage
        {...await viewClip(clipId.parse(c.req.param("id")))}
        platform={platformId.safeParse(c.req.query("platform")).data}
        draftNotice={
          c.req.query("templateApplied") === "1"
            ? "Template applied."
            : undefined
        }
        postNotice={
          c.req.query("musicConfirmationRequired") === "1"
            ? "Draft saved. Confirm music usage again before scheduling or publishing."
            : undefined
        }
      />,
    ),
  );
  app.get("/calendar", (c) =>
    c.html(
      <Calendar
        {...calendarPage(
          calendarPeriod(new URL(c.req.url).searchParams, config.timeZone),
        )}
      />,
    ),
  );
  app.get("/system", (c) => c.html(<SystemPage {...systemPage()} />));
  app.get("/templates", (c) => {
    const id = clipId.optional().parse(c.req.query("clip"));
    const clip = id ? getClip(db, id) : undefined;
    const active = templateName.optional().parse(c.req.query("name"));
    const value = active
      ? getPostTemplate(db, active)
      : clip
        ? templateFromClip(db, clip)
        : undefined;
    return c.html(
      <TemplatesPage
        clip={clip}
        active={active}
        value={value}
        templates={listPostTemplates(db)}
        notice={
          c.req.query("copied") === "1"
            ? "Template duplicated."
            : c.req.query("saved") === "1"
              ? "Template saved."
              : undefined
        }
      />,
    );
  });
  app.get("/formats", (c) => {
    const id = clipId.optional().parse(c.req.query("clip"));
    const choices = db
      .select({ id: clips.id, originalName: clips.originalName })
      .from(clips)
      .where(and(isNull(clips.originalPurgedAt), isNull(clips.rejectedAt)))
      .orderBy(desc(clips.createdAt), asc(clips.id))
      .all()
      .filter((clip) => existsSync(media.original(clip.id)));
    const selected = choices.find((clip) => clip.id === id) ?? choices[0];
    const record = selected && getClip(db, selected.id);
    const reference = record && {
      clip: clipSummary(db, record),
      layout: record.layout,
      frames: framesFor(record.id),
    };
    return c.html(
      <FormatsPage
        clips={choices}
        reference={reference}
        formats={listVideoFormats(db)}
      />,
    );
  });
  app.get("/static/app.css", (c) =>
    c.body(`${css}\n${calendarCss}\n${systemCss}\n${formatCss}`, 200, {
      "Content-Type": "text/css; charset=utf-8",
    }),
  );
  app.get("/static/app.js", (c) =>
    c.body(js, 200, { "Content-Type": "text/javascript; charset=utf-8" }),
  );
  app.get("/static/format-editor.js", (c) =>
    c.body(formatEditor, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
    }),
  );
  app.get("/static/format-geometry.js", (c) =>
    c.body(geometryScript, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
    }),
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
    const form = await parseForm(c);
    try {
      action(queueAction(form, id));
    } catch (issue) {
      const failure = formIssue(issue);
      if (failure.status === 404) throw issue;
      return c.html(
        <ClipPage {...await viewClip(id)} error={failure.text} />,
        failure.status,
      );
    }
    return c.redirect(`/clips/${id}`, 303);
  });
  app.post("/ui/clips/:id/posts/:platform", async (c) => {
    const id = clipId.parse(c.req.param("id"));
    const platform = platformId.parse(c.req.param("platform"));
    const form = await parseForm(c);
    try {
      const operation = form.get("action");
      let checkedData: ClipProps | undefined;
      if (
        platform === "tiktok" &&
        ["publish_preview", "schedule_preview", "publish", "schedule"].includes(
          operation ?? "",
        )
      ) {
        const data = (checkedData = await viewClip(id));
        const post = data.posts.find((p) => p.platform === "tiktok");
        if (!post || !["draft", "cancelled"].includes(post.status))
          throw new Problem(
            "An approved export and a ready draft are required.",
            409,
          );
        const issue = tiktokCreatorIssue(
          data.creator,
          post.options,
          data.clip.duration,
          data.creatorIssue,
        );
        if (issue) throw new Problem(issue, 409);
      }
      if (operation === "publish_preview" || operation === "schedule_preview") {
        const data = checkedData ?? (await viewClip(id));
        const post = data.posts.find((post) => post.platform === platform);
        if (
          !post ||
          !["draft", "cancelled"].includes(post.status) ||
          !data.clip.approved ||
          !data.clip.hasExport ||
          (platform === "tiktok" && !post.options.privacy)
        ) {
          return c.html(
            <ClipPage
              {...data}
              platform={platform}
              error="An approved export and a ready draft are required."
            />,
            409,
          );
        }
        const accountName = vault.get(platform)?.name;
        return c.html(
          <ClipPage
            {...data}
            platform={platform}
            confirmation={{
              post,
              accountName,
              creator: data.creator,
              when:
                operation === "schedule_preview"
                  ? z.string().min(1).parse(form.get("when"))
                  : undefined,
            }}
          />,
        );
      }
      action(postAction(form, id, platform));
      if (
        platform === "tiktok" &&
        operation === "caption" &&
        form.has("consent") &&
        !JSON.parse(getPost(db, id, platform).options).consent
      )
        return c.redirect(
          `/clips/${id}?musicConfirmationRequired=1#tiktok`,
          303,
        );
    } catch (issue) {
      const failure = formIssue(issue);
      if (failure.status === 404) throw issue;
      return c.html(
        <ClipPage
          {...await viewClip(id)}
          platform={platform}
          error={failure.text}
        />,
        failure.status,
      );
    }
    return c.redirect(`/clips/${id}#${platform}`, 303);
  });
  app.post("/ui/clips/:id/draft", async (c) => {
    const id = clipId.parse(c.req.param("id"));
    const form = await parseForm(c);
    const platform = platformId.safeParse(form.get("platform")).data;
    const action = form.get("action");
    try {
      getClip(db, id);
      switch (action) {
        case "save_shared":
          schedule.saveSharedDraft(id, {
            caption: sharedCaptionText.parse(form.get("sharedCaption")),
            hashtags: hashtagsText
              .optional()
              .parse(form.get("sharedHashtags") ?? undefined),
            title: sharedTitleText
              .optional()
              .parse(form.get("sharedTitle") ?? undefined),
          });
          break;
        case "apply_template":
          schedule.applyTemplate(id, templateName.parse(form.get("template")));
          break;
        default:
          throw new Problem("Choose a draft action.");
      }
    } catch (issue) {
      const failure = formIssue(issue);
      const data = await viewClip(id);
      return c.html(
        <ClipPage
          {...data}
          platform={platform}
          submittedSharedCaption={form.get("sharedCaption") ?? undefined}
          submittedSharedHashtags={form.get("sharedHashtags") ?? undefined}
          draftError={failure.text}
        />,
        failure.status,
      );
    }
    const query = new URLSearchParams();
    if (platform) query.set("platform", platform);
    if (action === "apply_template") query.set("templateApplied", "1");
    return c.redirect(
      `/clips/${id}${query.size ? `?${query}` : ""}#shared-draft`,
      303,
    );
  });
  app.post("/ui/templates", async (c) => {
    const form = await parseForm(c);
    const id = clipId.optional().parse(form.get("clip") ?? undefined);
    const clip = id ? getClip(db, id) : undefined;
    const active = templateName
      .optional()
      .parse(form.get("original") ?? undefined);
    try {
      if (form.get("action") === "delete" && active) {
        deletePostTemplate(db, active);
        return c.redirect(templatePageUrl(id), 303);
      }
      if (form.get("action") === "duplicate" && active) {
        const copy = duplicatePostTemplate(db, active);
        return c.redirect(templatePageUrl(id, copy, "copied"), 303);
      }
      if (form.get("action") !== "save")
        throw new Problem("Choose a template action.");
      const fields = readTemplateForm(
        form,
        active ? getPostTemplate(db, active).title : "",
      );
      savePostTemplate(db, fields, active);
      return c.redirect(templatePageUrl(id, fields.name, "saved"), 303);
    } catch (issue) {
      const failure = formIssue(issue);
      const templates = listPostTemplates(db);
      const value =
        active && templates.some(({ name }) => name === active)
          ? getPostTemplate(db, active)
          : undefined;
      return c.html(
        <TemplatesPage
          clip={clip}
          active={active}
          value={value}
          templates={templates}
          submitted={form}
          issue={failure.text}
        />,
        failure.status,
      );
    }
  });
  app.post("/ui/formats/:id", async (c) => {
    try {
      const clip = getClip(db, clipId.parse(c.req.param("id")));
      const action = formatAction.parse(await parseJson(c));
      return c.json(
        writeVideoFormat(db, clip, action),
        action.action === "save" || action.action === "duplicate" ? 201 : 200,
      );
    } catch (issue) {
      const failure = formIssue(issue);
      return c.json({ error: failure.text }, failure.status);
    }
  });
  app.post("/ui/calendar", async (c) => {
    const form = await parseForm(c);
    const mode = form.get("action");
    const when = form.get("when") ?? "";
    const period = calendarPeriod(form, config.timeZone);
    const redirect = (date: string) =>
      c.redirect(
        period.mode === "month"
          ? monthPath(date)
          : weekPath(weekOf(date, config.timeZone)),
        303,
      );
    if (mode === "auto" || mode === "auto_preview") {
      const values: AutoFill = {
        date: form.get("date") ?? "",
        time: form.get("time") ?? "",
        platforms: form.getAll("platform"),
        every: form.get("every") ?? "day",
        stagger: form.get("stagger") ?? "0",
      };
      try {
        const parsed = actionSchema.parse({
          ...values,
          action: "auto",
          stagger: Number(values.stagger),
        });
        if (parsed.action !== "auto")
          throw new Error("Expected Auto-fill action.");
        const result = schedule.auto(
          parsed.date,
          parsed.time,
          parsed.platforms,
          { ...parsed, preview: mode === "auto_preview" },
        );
        if (mode === "auto") return redirect(values.date);
        return c.html(
          <Calendar {...calendarPage(period)} auto={{ ...values, result }} />,
        );
      } catch (issue) {
        const failure = formIssue(issue);
        return c.html(
          <Calendar
            {...calendarPage(period)}
            auto={{ ...values, error: failure.text }}
            error={period.mode === "month" ? failure.text : undefined}
          />,
          failure.status,
        );
      }
    }
    try {
      if (mode === "schedule")
        action({
          action: mode,
          when,
          ids: [form.get("id")],
          platforms: form.getAll("platform"),
        });
      else
        action({
          action: mode === "move" ? mode : null,
          when,
          id: form.get("id"),
        });
      return redirect(when.slice(0, 10));
    } catch (issue) {
      const failure = formIssue(issue);
      return c.html(
        <Calendar {...calendarPage(period)} error={failure.text} />,
        failure.status,
      );
    }
  });
  app.post("/ui/system", async (c) => {
    const mode = (await parseForm(c)).get("action");
    if (mode === "purge" || mode === "purge_preview") {
      const result = purge(db, media, config, mode === "purge_preview");
      return c.html(<SystemPage {...systemPage()} cleanup={result} />);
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
      return serveFile(
        c.req.raw,
        media.original(clip.id),
        sourceFormat(clip.originalName).mime,
      );
    if (c.req.param("kind") === "export") {
      const platform = c.req.query("platform");
      const pinned = platform
        ? getPost(db, clip.id, platformId.parse(platform)).renderId
        : null;
      const render = pinned ? readyRender(db, pinned) : currentRender(db, clip);
      if (
        c.req.query("version") !== undefined &&
        Number(c.req.query("version")) !== render?.version
      )
        throw new Problem(
          "The export changed. Review it before confirming.",
          409,
        );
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
    const { name, ...capabilities } = z
      .object({
        name: z.string().min(1).max(120),
        audioNormalization: z.boolean().default(false),
        videoFormats: z.boolean().default(false),
      })
      .parse(await parseJson(c));
    return c.json({ job: worker.claim(name, capabilities) });
  });
  app.get("/worker/jobs/:id/original", (c) =>
    serveFile(
      c.req.raw,
      worker.original(clipId.parse(c.req.param("id")), lease(c)),
      "application/octet-stream",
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
