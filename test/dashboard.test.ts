import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { jobs, posts, renders } from "../src/db/schema";
import { addClip, setReview } from "../src/domain/clips";
import { localDate, localToMillis, plusDays } from "../src/domain/time";
import { getPost, tiktokConsentProof } from "../src/domain/posts";
import { AccountVault } from "../src/jobs/accounts";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

async function fixture() {
  const data = await mkdtemp(join(tmpdir(), "cued-calendar-"));
  const config = loadConfig({
    CUED_DATA: data,
    CUED_API_TOKEN: "a".repeat(32),
    CUED_WORKER_TOKEN: "w".repeat(32),
    CUED_TOKEN_KEY: "11".repeat(32),
    CUED_TIME_ZONE: "Asia/Dubai",
    CUED_YOUTUBE_CLIENT_ID: "youtube-client",
    CUED_YOUTUBE_CLIENT_SECRET: "youtube-secret",
    CUED_TIKTOK_CLIENT_ID: "tiktok-client",
    CUED_TIKTOK_CLIENT_SECRET: "tiktok-secret",
    CUED_PUBLIC_ORIGIN: "https://media.example.test",
    CUED_LINK_KEY: "22".repeat(32),
  });
  const db = openDb(":memory:");
  const vault = new AccountVault(db, config);
  const media = new MediaStore(data, 0);
  const { app } = createApp(db, config, media, vault);
  const headers = { Authorization: `Bearer ${config.apiToken}` };
  const get = (path: string) => app.request(path, { headers });
  const post = (
    path: string,
    fields: ConstructorParameters<typeof URLSearchParams>[0],
  ) =>
    app.request(path, {
      method: "POST",
      headers,
      body: new URLSearchParams(fields),
    });
  const clip = (originalName: string) => {
    const id = crypto.randomUUID();
    const now = Date.now();
    addClip(
      db,
      {
        id,
        originalName,
        sha256: id,
        duration: 8,
        width: 1920,
        height: 1080,
        fps: 60,
        createdAt: now,
      },
      now,
    );
    db.update(renders)
      .set({ status: "ready", size: 1234 })
      .where(eq(renders.clipId, id))
      .run();
    setReview(db, id, true);
    return id;
  };
  return {
    db,
    config,
    vault,
    media,
    app,
    get,
    post,
    clip,
    async close() {
      db.$client.close();
      await rm(data, { recursive: true, force: true });
    },
  };
}

test("Calendar month reads scheduled posts across weeks using the configured time zone", async () => {
  const f = await fixture();
  try {
    const id = f.clip("after-midnight.mp4");
    f.db
      .update(posts)
      .set({
        status: "queued",
        scheduledAt: Date.parse("2026-12-14T21:30:00Z"),
      })
      .where(eq(posts.clipId, id))
      .run();
    const result = await f.get("/calendar?month=2026-12");
    expect(result.status).toBe(200);
    const page = await result.text();
    expect(page).toContain("December 2026");
    expect(page).toContain('data-drop-date="2026-12-15"');
    expect(page).toContain("01:30");
    expect(page).toContain("/calendar?month=2027-01");
    expect((await f.get("/calendar?month=2026-13")).status).toBe(400);
    expect(
      await (await f.get("/calendar?week=2026-12-01")).text(),
    ).not.toContain("01:30");
    expect(await (await f.get("/calendar?week=2026-12-15")).text()).toContain(
      "01:30",
    );
  } finally {
    await f.close();
  }
});

test("Auto-fill preview leaves posts and jobs untouched; apply uses cadence and stagger", async () => {
  const f = await fixture();
  try {
    const ids = [f.clip("first.mp4"), f.clip("second.mp4")];
    for (const platform of ["youtube", "tiktok"] as const) {
      f.vault.store(platform, {
        id: `${platform}-fixture`,
        accessToken: "fixture-oauth-token",
        scopes: [],
        expiresAt: Date.now() + 60_000,
      });
    }
    f.db
      .update(posts)
      .set({
        title: "Test clip",
        options: JSON.stringify({
          privacy: "private",
          madeForKids: false,
          consent: true,
        }),
      })
      .run();
    await f.post("/ui/system", { action: "links_on" });
    const date = plusDays(localDate(Date.now(), f.config.timeZone), 2);
    const fields = [
      ["date", date],
      ["time", "18:00"],
      ["every", "week"],
      ["stagger", "30"],
      ["platform", "youtube"],
      ["platform", "tiktok"],
    ];
    const before = f.db.select().from(jobs).all();
    const preview = await f.post("/ui/calendar", [
      ...fields,
      ["action", "auto_preview"],
    ]);
    expect(preview.status).toBe(200);
    expect(await preview.text()).toContain("2 clips · 4 posts");
    expect(f.db.select().from(jobs).all()).toEqual(before);
    expect(
      f.db
        .select()
        .from(posts)
        .all()
        .every((p) => p.status === "draft"),
    ).toBe(true);
    const applied = await f.post("/ui/calendar", [
      ...fields,
      ["action", "auto"],
    ]);
    expect(applied.status).toBe(303);
    for (const [platform, time] of [
      ["youtube", "18:00"],
      ["tiktok", "18:30"],
    ] as const) {
      const queued = f.db
        .select()
        .from(posts)
        .where(eq(posts.platform, platform))
        .all();
      expect(queued.map((p) => p.clipId).sort()).toEqual(ids.sort());
      expect(queued.every((p) => p.status === "queued")).toBe(true);
      expect(queued.map((p) => p.scheduledAt).sort()).toEqual(
        [date, plusDays(date, 7)].map((day) =>
          localToMillis(`${day}T${time}`, f.config.timeZone),
        ),
      );
    }
  } finally {
    await f.close();
  }
});

test("System reads connected scope metadata without exposing tokens and keeps its existing controls", async () => {
  const f = await fixture();
  try {
    f.vault.store("youtube", {
      id: "youtube-fixture",
      name: "Fixture channel",
      accessToken: "do-not-render-this-token",
      scopes: ["youtube.upload"],
      expiresAt: Date.now() + 60_000,
    });
    const state = async () => (await f.get("/api/system")).json();
    const initial = await (await f.get("/system")).text();
    expect(initial).toContain("Fixture channel");
    expect(initial).toContain("youtube.upload");
    expect(initial).toContain('action="/oauth/youtube/start"');
    expect(initial).not.toContain("do-not-render-this-token");
    expect(initial).not.toContain(f.config.apiToken);
    expect((await f.post("/ui/system", { action: "links_on" })).status).toBe(
      303,
    );
    expect((await state()).publicLinks).toBe(true);
    const cleanup = await f.post("/ui/system", { action: "purge_preview" });
    expect(cleanup.status).toBe(200);
    expect(await cleanup.text()).toContain("no files deleted");
    expect((await f.post("/ui/system", { action: "links_off" })).status).toBe(
      303,
    );
    expect((await state()).publicLinks).toBe(false);
    expect((await state()).accounts[0].connected).toBe(true);
  } finally {
    await f.close();
  }
});

test("Clip Detail reviews the saved caption before Publish Now and keeps errors on the platform panel", async () => {
  const f = await fixture();
  try {
    const id = f.clip("clutch.mp4");
    const detail = `/clips/${id}`;
    const target = `/ui${detail}/posts/youtube`;
    const status = () =>
      f.db
        .select({ status: posts.status })
        .from(posts)
        .where(and(eq(posts.clipId, id), eq(posts.platform, "youtube")))
        .get()?.status;
    f.vault.store("youtube", {
      id: "fixture-youtube",
      name: "Fixture channel",
      accessToken: "fixture-private-token",
      scopes: ["youtube.upload"],
      expiresAt: Date.now() + 60_000,
    });
    const draft = await f.post(target, {
      action: "caption",
      title: "Dust II clutch",
      caption: "One round left.",
      privacy: "unlisted",
    });
    expect(draft.headers.get("Location")).toBe(`${detail}#youtube`);
    const invalid = await f.post(target, {
      action: "schedule",
      when: "2020-01-01T08:00",
    });
    expect(invalid.status).toBe(400);
    const error = await invalid.text();
    expect(error).toContain("The scheduled time is in the past.");
    expect(error).toContain("Save draft");
    const preview = await f.post(target, { action: "publish_preview" });
    expect(preview.status).toBe(200);
    const html = await preview.text();
    expect(html).toContain("Publish to YouTube?");
    expect(html).toContain("One round left.");
    expect(html).toContain("Fixture channel");
    expect(html).not.toContain("fixture-private-token");
    expect(status()).toBe("draft");
    const applied = await f.post(target, { action: "publish" });
    expect(applied.headers.get("Location")).toBe(`${detail}#youtube`);
    expect(status()).toBe("queued");
  } finally {
    await f.close();
  }
});

test("the login cookie protects the dashboard but does not authorize machine endpoints", async () => {
  const f = await fixture();
  try {
    const request = (path: string, init?: RequestInit) =>
      f.app.request(new URL(path, f.config.appOrigin), init);
    const fields = {
      username: "admin",
      password: f.config.apiToken,
      returnTo: "/templates",
    };
    const signIn = (origin: string, password = fields.password) =>
      request("/signin", {
        method: "POST",
        headers: { Origin: origin },
        body: new URLSearchParams({ ...fields, password }),
      });
    expect((await signIn("https://different.invalid")).status).toBe(403);
    expect((await signIn(f.config.appOrigin, "wrong")).status).toBe(401);
    const redirect = await signIn(f.config.appOrigin);
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get("location")).toBe("/templates");
    const setCookie = redirect.headers.get("set-cookie") ?? "";
    expect(setCookie).not.toContain(f.config.apiToken);
    expect(setCookie).toContain("HttpOnly");
    const headers = { Cookie: setCookie.split(";", 1)[0] ?? "" };
    expect((await request("/templates", { headers })).status).toBe(200);
    expect((await request("/api/system", { headers })).status).toBe(401);
    expect(
      (await request("/worker/claim", { method: "POST", headers })).status,
    ).toBe(401);
    expect(
      (await request("/ui/templates", { method: "POST", headers })).status,
    ).toBe(403);
    const logout = await request("/logout", {
      method: "POST",
      headers: { ...headers, Origin: f.config.appOrigin },
    });
    expect(logout.headers.get("location")).toBe("/signin");
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
  } finally {
    await f.close();
  }
});

test("Unknown dashboard routes provide navigation without exposing any page before authentication", async () => {
  const f = await fixture();
  try {
    const response = await f.get("/not-a-page");
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("Back to Queue");
    expect((await f.get(`/clips/${crypto.randomUUID()}`)).status).toBe(404);
    const unauthenticated = await f.app.request("/not-a-page");
    expect(unauthenticated.status).toBe(303);
    expect(unauthenticated.headers.get("location")).toBe(
      "/signin?returnTo=%2Fnot-a-page",
    );
    expect(await unauthenticated.text()).not.toContain("Back to Queue");
  } finally {
    await f.close();
  }
});

test("TikTok posting screens use fresh creator data and reject blocked preview and confirmed requests", async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  let response: () => Response = () =>
    Response.json({
      error: { code: "ok" },
      data: {
        creator_nickname: "Current nickname",
        creator_username: "current_handle",
        privacy_level_options: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"],
        max_video_post_duration_sec: 30,
        comment_disabled: false,
        duet_disabled: true,
        stitch_disabled: false,
      },
    });
  const calls: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push(url);
      expect(url).toBe(
        "https://open.tiktokapis.com/v2/post/publish/creator_info/query/",
      );
      return response();
    },
    { preconnect: () => {} },
  );
  try {
    const id = f.clip("fixture.mp4");
    await Bun.write(f.media.exportPath(id, 1), "exact-export-fixture");
    const mediaResponse = await f.get(`/clips/${id}/media/export?version=1`);
    expect(mediaResponse.status).toBe(200);
    expect(await mediaResponse.text()).toBe("exact-export-fixture");
    expect((await f.get(`/clips/${id}/media/export?version=2`)).status).toBe(
      409,
    );
    f.vault.store("tiktok", {
      id: "fixture-tiktok",
      name: "Stale name",
      accessToken: "fixture-secret-token",
      scopes: ["video.publish"],
      expiresAt: Date.now() + 3600_000,
    });
    const path = `/ui/clips/${id}/posts/tiktok`;
    const setOptions = (options: object) =>
      f.db
        .update(posts)
        .set({ options: JSON.stringify(options), caption: "Exact caption" })
        .where(and(eq(posts.clipId, id), eq(posts.platform, "tiktok")))
        .run();
    const base = {
      privacy: "PUBLIC_TO_EVERYONE",
      consent: true,
      comments: true,
      duet: true,
      discloseCommercial: true,
      brandContent: true,
    };
    setOptions(base);
    const page = await (await f.get(`/clips/${id}`)).text();
    expect(page).toContain("Posting to Current nickname (@current_handle)");
    expect(page).toContain('value="SELF_ONLY" disabled=""');
    for (const action of ["publish_preview", "schedule_preview"]) {
      const preview = await f.post(path, { action, when: "2099-01-01T12:00" });
      expect(preview.status).toBe(200);
      const html = await preview.text();
      const confirmation = html.slice(
        html.indexOf('<dialog id="publish-confirmation"'),
      );
      expect(confirmation).toContain(
        "Posting to Current nickname (@current_handle)",
      );
      expect(confirmation).toContain(
        `<video controls="" preload="metadata" src="/clips/${id}/media/export?version=1"`,
      );
      expect(confirmation).toContain("Exact caption");
      expect(confirmation).toContain("Allowed interactions: Comments");
      expect(confirmation).toContain("Paid partnership");
      expect(confirmation).toContain("Branded Content Policy");
      expect(confirmation).toContain("Music Usage Confirmation");
      expect(confirmation).toContain("a few minutes");
    }
    const good = response;
    const reasons: (() => Response)[] = [
      ...[
        "spam_risk_too_many_posts",
        "spam_risk_user_banned_from_posting",
        "reached_active_user_cap",
      ].flatMap((code) =>
        [200, 403].map(
          (status) => () =>
            Response.json(
              { error: { code, message: "fixture-secret-token" } },
              { status },
            ),
        ),
      ),
      () =>
        Response.json({ error: { code: "internal_error" } }, { status: 500 }),
      () => Response.json({ error: { code: "ok" }, data: {} }),
      () => {
        throw new Error("fixture-secret-token");
      },
      () =>
        Response.json({
          error: { code: "ok" },
          data: {
            creator_nickname: "Creator",
            privacy_level_options: ["SELF_ONLY"],
            max_video_post_duration_sec: 30,
            comment_disabled: false,
            duet_disabled: false,
            stitch_disabled: false,
          },
        }),
      () =>
        Response.json({
          error: { code: "ok" },
          data: {
            creator_nickname: "Creator",
            privacy_level_options: ["PUBLIC_TO_EVERYONE"],
            max_video_post_duration_sec: 5,
            comment_disabled: false,
            duet_disabled: false,
            stitch_disabled: false,
          },
        }),
    ];
    for (const reason of reasons) {
      response = reason;
      for (const action of [
        "publish_preview",
        "schedule_preview",
        "publish",
        "schedule",
      ]) {
        const result = await f.post(path, {
          action,
          when: "2099-01-01T12:00",
          reviewDraft: "0",
          reviewRender: "1",
        });
        expect(result.status).toBe(409);
        const html = await result.text();
        expect(html).not.toContain("fixture-secret-token");
        expect(html).not.toContain('<dialog id="publish-confirmation"');
      }
      const html = await (await f.get(`/clips/${id}`)).text();
      expect(html).toMatch(/value="publish_preview"[^>]*disabled=""/);
      const youtube = html.match(
        /<section id="youtube"[\s\S]*?<\/section>/,
      )?.[0];
      expect(youtube).not.toMatch(/value="publish_preview"[^>]*disabled=""/);
    }
    response = good;
    for (const invalid of [
      { discloseCommercial: true },
      { discloseCommercial: true, brandContent: true, privacy: "SELF_ONLY" },
      { discloseCommercial: false, brandContent: true },
    ]) {
      setOptions({ ...base, brandContent: false, ...invalid });
      const api = await f.app.request("/api/action", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${f.config.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "publish",
          ids: [id],
          platforms: ["tiktok"],
        }),
      });
      expect(api.status).toBe(400);
      for (const action of [
        "publish_preview",
        "schedule_preview",
        "publish",
        "schedule",
      ])
        expect(
          (await f.post(path, { action, when: "2099-01-01T12:00" })).status,
        ).toBe(409);
    }
    await f.post("/ui/system", { action: "links_on" });
    setOptions({ privacy: "SELF_ONLY", consent: true });
    const preview = await f.post(path, { action: "publish_preview" });
    expect(preview.status).toBe(200);
    const html = await preview.text();
    const version = html.match(/name="reviewDraft" value="(\d+)"/)![1];
    const final = await f.post(path, {
      action: "publish",
      reviewDraft: version,
      reviewRender: "1",
    });
    expect(final.status).toBe(303);
    expect(await (await f.get(`/clips/${id}`)).text()).toContain(
      "a few minutes",
    );
    expect(calls.length).toBeGreaterThan(20);
  } finally {
    globalThis.fetch = originalFetch;
    await f.close();
  }
});

test("TikTok creator failures explain next steps and block preview and publish", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    const cases = [
      {
        name: "unconfigured",
        message: "TikTok is not configured. Configure TikTok before posting.",
      },
      {
        name: "disconnected",
        message: "Connect TikTok in System before scheduling or publishing.",
      },
      ...[
        "missing_refresh",
        "invalid_grant",
        "access_token_invalid",
        "scope_not_authorized",
      ].map((name) => ({
        name,
        message: "Reconnect TikTok in System before scheduling or publishing.",
      })),
      ...[
        "spam_risk_too_many_posts",
        "spam_risk_user_banned_from_posting",
        "reached_active_user_cap",
      ].map((name) => ({
        name,
        message:
          "TikTok isn't accepting posts from this account right now. Try again later.",
      })),
      ...[
        "temporary_refresh_failure",
        "temporary_refresh_network",
        "temporary_refresh_5xx",
        "malformed_creator_reply",
        "network_failure",
      ].map((name) => ({
        name,
        message: "TikTok creator information is unavailable. Try again later.",
      })),
    ] as const;
    for (const item of cases) {
      const reason = item.name;
      globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL) => {
          calls++;
          const url = String(input);
          if (reason === "network_failure")
            throw new Error("fixture-secret-token fixture-refresh-token");
          if (url.includes("/oauth/token/")) {
            if (reason === "temporary_refresh_network")
              throw new Error("fixture-secret-token fixture-refresh-token");
            if (reason === "temporary_refresh_5xx")
              return Response.json({}, { status: 503 });
            if (reason === "invalid_grant")
              return Response.json(
                { error: "invalid_grant", error_description: "secret" },
                { status: 400 },
              );
            if (reason === "temporary_refresh_failure")
              return Response.json({}, { status: 429 });
          }
          if (reason === "malformed_creator_reply") return Response.json({});
          return Response.json({
            error: { code: reason, message: "fixture-secret-token" },
          });
        },
        { preconnect: () => {} },
      );
      const f = await fixture();
      try {
        const id = f.clip("fixture.mp4");
        if (reason === "unconfigured") delete f.config.credentials.tiktok;
        if (reason !== "unconfigured" && reason !== "disconnected")
          f.vault.store("tiktok", {
            id: "fixture",
            accessToken: "fixture-secret-token",
            ...(reason === "missing_refresh"
              ? {}
              : { refreshToken: "fixture-refresh-token" }),
            scopes: ["video.publish"],
            expiresAt:
              reason === "missing_refresh" ||
              reason === "invalid_grant" ||
              reason.startsWith("temporary_refresh_")
                ? Date.now() - 1000
                : Date.now() + 3600_000,
          });
        const expected = item.message;
        const before = calls;
        for (const action of [
          undefined,
          "publish_preview",
          "schedule_preview",
          "publish",
          "schedule",
        ]) {
          const result =
            action === undefined
              ? await f.get(`/clips/${id}`)
              : await f.post(`/ui/clips/${id}/posts/tiktok`, {
                  action,
                  when: "2099-01-01T12:00",
                  reviewDraft: "0",
                  reviewRender: "1",
                });
          expect(result.status).toBe(action === undefined ? 200 : 409);
          const html = await result.text();
          expect(
            html.replaceAll("&#39;", "'"),
            `${reason} at ${action ?? "page"}`,
          ).toContain(expected);
          expect(html).not.toContain("fixture-secret-token");
          expect(html).not.toContain("fixture-refresh-token");
          const panel = html.match(
            /<section id="tiktok"[\s\S]*?<\/section>/,
          )![0];
          expect(panel).toMatch(/value="publish_preview"[^>]*disabled=""/);
          expect(panel).toMatch(/value="schedule_preview"[^>]*disabled=""/);
          expect(html).not.toContain('<dialog id="publish-confirmation"');
        }
        expect(calls > before).toBe(
          reason !== "unconfigured" &&
            reason !== "disconnected" &&
            reason !== "missing_refresh",
        );
        setReview(f.db, id, false);
        expect(
          (await (await f.get(`/clips/${id}`)).text()).replaceAll("&#39;", "'"),
        ).toContain(expected);
      } finally {
        await f.close();
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("TikTok queries creator info only for editable and pending post states", async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = Object.assign(
    async () => {
      calls++;
      throw new Error("fixture-secret-token");
    },
    { preconnect: () => {} },
  );
  try {
    const id = f.clip("fixture.mp4");
    f.vault.store("tiktok", {
      id: "fixture",
      accessToken: "fixture-secret-token",
      scopes: ["video.publish"],
      expiresAt: Date.now() + 3600_000,
    });
    for (const status of [
      "draft",
      "cancelled",
      "queued",
      "uploading",
      "processing",
      "published",
      "failed",
      "manual",
      "needs_check",
    ] as const) {
      f.db
        .update(posts)
        .set({ status })
        .where(and(eq(posts.clipId, id), eq(posts.platform, "tiktok")))
        .run();
      const before = calls;
      const html = await (await f.get(`/clips/${id}`)).text();
      const pending = [
        "draft",
        "cancelled",
        "queued",
        "uploading",
        "processing",
      ].includes(status);
      expect(calls - before).toBe(pending ? 1 : 0);
      expect(html.includes("TikTok creator information is unavailable.")).toBe(
        pending,
      );
      if (!pending) {
        const rejected = await f.post(`/ui/clips/${id}/posts/tiktok`, {
          action: "publish_preview",
        });
        expect(rejected.status).toBe(409);
        expect(await rejected.text()).not.toContain(
          "TikTok creator information is unavailable.",
        );
        expect(calls).toBe(before);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    await f.close();
  }
});

test("TikTok saves warn when checked music confirmation is invalidated by new text or disclosure", async () => {
  const f = await fixture();
  try {
    const id = f.clip("fixture.mp4");
    const path = `/ui/clips/${id}/posts/tiktok`;
    const consent = () =>
      JSON.parse(getPost(f.db, id, "tiktok").options).consent;
    const save = (
      caption: string,
      proof: string,
      extra: Record<string, string> = {},
    ) =>
      f.post(path, {
        action: "caption",
        captionSource: "override",
        caption,
        privacy: "PUBLIC_TO_EVERYONE",
        consent: "on",
        consentProof: proof,
        ...extra,
      });
    await save("Before", tiktokConsentProof("Before"));
    expect(consent()).toBe(true);
    const changed = await save("After", tiktokConsentProof("Before"));
    expect(consent()).toBe(false);
    expect(changed.status).toBe(303);
    expect(changed.headers.get("Location")).toContain(
      "musicConfirmationRequired=1",
    );
    const changedHtml = await (
      await f.get(changed.headers.get("Location")!)
    ).text();
    expect(
      changedHtml.match(/<section id="tiktok"[\s\S]*?<\/section>/)?.[0],
    ).toContain(
      "Draft saved. Confirm music usage again before scheduling or publishing.",
    );
    const reviewed = await save("After", tiktokConsentProof("After"));
    expect(consent()).toBe(true);
    expect(reviewed.headers.get("Location")).not.toContain(
      "musicConfirmationRequired",
    );
    const disclosed = await save("After", tiktokConsentProof("After"), {
      discloseCommercial: "on",
      brandContent: "on",
    });
    expect(consent()).toBe(false);
    expect(disclosed.headers.get("Location")).toContain(
      "musicConfirmationRequired=1",
    );
    expect(
      await (await f.get(disclosed.headers.get("Location")!)).text(),
    ).toContain("Confirm music usage again");
    const confirmed = await save(
      "After",
      tiktokConsentProof("After", {
        discloseCommercial: true,
        brandContent: true,
      }),
      { discloseCommercial: "on", brandContent: "on" },
    );
    expect(consent()).toBe(true);
    expect(confirmed.headers.get("Location")).not.toContain(
      "musicConfirmationRequired",
    );
    expect(
      await (await f.get(confirmed.headers.get("Location")!)).text(),
    ).not.toContain("Draft saved. Confirm music usage again");
  } finally {
    await f.close();
  }
});
