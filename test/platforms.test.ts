import { expect, test } from "bun:test";
import { mkdtemp, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdapters } from "../src/platforms";
import { authorizationUrl, exchange, refresh } from "../src/platforms/oauth";
import { creatorInfo } from "../src/platforms/tiktok";
import { type Delivery } from "../src/platforms/types";

const signed = "https://verified.example/media/video.mp4?signature=secret";
const account = {
  id: "account123",
  accessToken: "token123",
  expiresAt: 0,
  scopes: [],
};
const json = (body: unknown) => Response.json(body);
const ok = (data: unknown) => json({ error: { code: "ok" }, data });

function delivery(options: Delivery["options"] = {}) {
  const refs: string[] = [];
  const d: Delivery = {
    title: "Title",
    caption: "Caption",
    options,
    path: "",
    size: 0,
    duration: 10,
    account,
    ref: null,
    mediaUrl: () => signed,
    saveRef: (ref) => {
      d.ref = ref;
      refs.push(ref);
    },
  };
  return { d, refs };
}

type Reply = (r: Request) => Response | Promise<Response>;
function fixture(...replies: Reply[]) {
  const calls: Request[] = [];
  const fetchMock: typeof fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const r = new Request(input, init);
      calls.push(r);
      const reply = replies.shift();
      if (!reply) throw new Error("Unscripted provider call");
      return reply(r);
    },
    { preconnect: () => {} },
  );
  return { calls, fetchMock, done: () => expect(replies).toHaveLength(0) };
}

test("YouTube persists the session, uploads chunks, probes a lost final response and verifies privacy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cued-platform-"));
  try {
    const { d, refs } = delivery({ privacy: "public", madeForKids: true });
    const chunk = 8 * 1024 * 1024;
    d.path = join(dir, "fixture.mp4");
    d.size = chunk + 5;
    await Bun.write(d.path, "fixture");
    await truncate(d.path, d.size);
    const session =
      "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=opaque";
    const { fetchMock, calls, done } = fixture(
      async (r) => {
        expect(refs).toEqual(["pending:youtube:init"]);
        expect(r.method).toBe("POST");
        expect(new URL(r.url).searchParams.get("uploadType")).toBe("resumable");
        expect(await r.json()).toEqual({
          snippet: { title: "Title", description: "Caption" },
          status: { privacyStatus: "public", selfDeclaredMadeForKids: true },
        });
        return new Response(null, { headers: { Location: session } });
      },
      async (r) => {
        expect(d.ref).toBe(`session:${session}`);
        expect(r.url).toBe(session);
        expect(r.headers.get("Content-Range")).toBe(
          `bytes 0-${chunk - 1}/${d.size}`,
        );
        expect((await r.arrayBuffer()).byteLength).toBe(chunk);
        return new Response(null, {
          status: 308,
          headers: { Range: `bytes=0-${chunk - 1}` },
        });
      },
      () => {
        throw new Error(`Lost final response for ${session}`);
      },
      (r) => {
        expect(r.headers.get("Content-Range")).toBe(`bytes */${d.size}`);
        expect(r.headers.get("Content-Length")).toBe("0");
        return json({ id: "posted123" });
      },
      () =>
        json({
          items: [
            {
              id: "posted123",
              status: { privacyStatus: "private", uploadStatus: "uploaded" },
              processingDetails: { processingStatus: "processing" },
            },
          ],
        }),
      () =>
        json({
          items: [
            {
              id: "posted123",
              status: { privacyStatus: "private", uploadStatus: "processed" },
              processingDetails: { processingStatus: "succeeded" },
            },
          ],
        }),
    );
    const adapter = createAdapters(fetchMock).youtube;
    await expect(adapter.send(d)).rejects.toMatchObject({
      disposition: "retry",
      message: "YouTube resumable upload: no response received.",
    });
    expect(calls[2]?.headers.get("Content-Range")).toBe(
      `bytes ${chunk}-${d.size - 1}/${d.size}`,
    );
    expect(await adapter.check(d)).toMatchObject({ state: "processing" });
    expect(d.ref).toBe("video:posted123");
    expect(await adapter.check(d)).toMatchObject({ state: "processing" });
    expect(await adapter.check(d)).toMatchObject({ state: "manual" });
    expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
    done();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("YouTube resumes at the probed range and never creates a session after expiry", async () => {
  const { d } = delivery();
  d.path = import.meta.path;
  d.size = Bun.file(d.path).size;
  d.ref =
    "session:https://www.googleapis.com/upload/youtube/v3/videos?upload_id=old";
  const { fetchMock, calls, done } = fixture(
    () => new Response(null, { status: 308, headers: { Range: "bytes=0-9" } }),
    (r) => {
      expect(r.headers.get("Content-Range")).toBe(
        `bytes 10-${d.size - 1}/${d.size}`,
      );
      return new Response(null, { status: 410 });
    },
  );
  expect(await createAdapters(fetchMock).youtube.send(d)).toMatchObject({
    state: "needs_check",
  });
  expect(calls.map((r) => r.method)).toEqual(["PUT", "PUT"]);
  done();
});

const creator = () =>
  ok({
    creator_nickname: "Example",
    privacy_level_options: ["SELF_ONLY"],
    max_video_post_duration_sec: 30,
    comment_disabled: true,
    duet_disabled: false,
    stitch_disabled: false,
  });

test("TikTok enforces current creator limits and only reports Direct Post completion", async () => {
  const { d, refs } = delivery({
    consent: false,
    privacy: "PUBLIC_TO_EVERYONE",
    comments: true,
    duet: true,
  });
  const { fetchMock, calls, done } = fixture(
    creator,
    creator,
    creator,
    async (r) => {
      expect(d.ref).toBe("pending:tiktok:init");
      expect(new URL(r.url).pathname).toBe("/v2/post/publish/video/init/");
      expect(await r.json()).toEqual({
        post_info: {
          title: "Caption",
          privacy_level: "SELF_ONLY",
          brand_organic_toggle: false,
          brand_content_toggle: false,
          disable_comment: true,
          disable_duet: false,
          disable_stitch: true,
        },
        source_info: { source: "PULL_FROM_URL", video_url: signed },
      });
      return ok({ publish_id: "v_pub_url~v2.123" });
    },
    () => ok({ status: "PROCESSING_DOWNLOAD" }),
    () => ok({ status: "SEND_TO_USER_INBOX" }),
    () => ok({ status: "PUBLISH_COMPLETE" }),
  );
  const adapter = createAdapters(fetchMock).tiktok;
  expect(await adapter.send(d)).toMatchObject({ state: "manual" });
  expect(calls).toHaveLength(0);
  d.options.consent = true;
  expect(await adapter.send(d)).toMatchObject({ state: "manual" });
  d.options.privacy = "SELF_ONLY";
  d.duration = 31;
  expect(await adapter.send(d)).toMatchObject({ state: "manual" });
  d.duration = 30;
  expect(await adapter.send(d)).toMatchObject({ state: "processing" });
  expect(refs).toEqual(["pending:tiktok:init", "publish:v_pub_url~v2.123"]);
  expect(await adapter.check(d)).toMatchObject({ state: "processing" });
  expect(await adapter.check(d)).toMatchObject({ state: "manual" });
  expect(await adapter.check(d)).toEqual({ state: "published" });
  done();
});

test("TikTok exposes typed creator data and preserves ambiguous init without leaking secrets", async () => {
  const { d } = delivery({ consent: true, privacy: "SELF_ONLY" });
  const { fetchMock, calls, done } = fixture(creator, creator, () => {
    throw new Error(`${signed} ${account.accessToken}`);
  });
  expect(await creatorInfo(account.accessToken, fetchMock)).toEqual({
    nickname: "Example",
    privacy: ["SELF_ONLY"],
    maxDuration: 30,
    commentsDisabled: true,
    duetDisabled: false,
    stitchDisabled: false,
  });
  const adapter = createAdapters(fetchMock).tiktok;
  await expect(adapter.send(d)).rejects.toMatchObject({
    disposition: "needs_check",
    message: "TikTok Direct Post initialization: no response received.",
  });
  expect(await adapter.send(d)).toMatchObject({ state: "needs_check" });
  expect(calls).toHaveLength(3);
  done();
});

test("Instagram persists the container, then publishes in a separate step and resolves a clean permalink", async () => {
  const { d, refs } = delivery({ shareToFeed: false });
  const { fetchMock, calls, done } = fixture(
    async (r) => {
      expect(d.ref).toBe("pending:instagram:create");
      expect(new URL(r.url).pathname.endsWith("/account123/media")).toBe(true);
      expect(Object.fromEntries(new URLSearchParams(await r.text()))).toEqual({
        media_type: "REELS",
        video_url: signed,
        caption: "Caption",
        share_to_feed: "false",
      });
      return json({ id: "container123" });
    },
    () => json({ status_code: "IN_PROGRESS" }),
    () => json({ status_code: "FINISHED" }),
    async (r) => {
      expect(d.ref).toBe("pending:instagram:publish:container123");
      expect(
        new URL(r.url).pathname.endsWith("/account123/media_publish"),
      ).toBe(true);
      expect(new URLSearchParams(await r.text()).get("creation_id")).toBe(
        "container123",
      );
      return json({ id: "media123" });
    },
    () =>
      json({
        permalink: "https://www.instagram.com/reel/AbC_42/?igsh=drop-me",
      }),
  );
  const adapter = createAdapters(fetchMock).instagram;
  expect(await adapter.send(d)).toMatchObject({ state: "processing" });
  expect(calls).toHaveLength(1);
  expect(await adapter.check(d)).toMatchObject({ state: "processing" });
  expect(await adapter.check(d)).toMatchObject({ state: "processing" });
  expect(await adapter.check(d)).toEqual({
    state: "published",
    url: "https://www.instagram.com/reel/AbC_42/",
  });
  expect(refs).toEqual([
    "pending:instagram:create",
    "container:container123",
    "pending:instagram:publish:container123",
    "media:media123",
  ]);
  const graph = "https://graph.facebook.com/v27.0/";
  expect(calls.map((request) => [request.method, request.url])).toEqual([
    ["POST", `${graph}account123/media`],
    ["GET", `${graph}container123?fields=status_code`],
    ["GET", `${graph}container123?fields=status_code`],
    ["POST", `${graph}account123/media_publish`],
    ["GET", `${graph}media123?fields=permalink`],
  ]);
  expect(
    calls.every((r) => r.headers.get("Authorization") === "Bearer token123"),
  ).toBe(true);
  done();
});

test("Instagram never repeats a possible live publish even if container still says FINISHED", async () => {
  const { d } = delivery();
  d.ref = "container:container123";
  const { fetchMock, calls, done } = fixture(
    () => json({ status_code: "FINISHED" }),
    () => {
      throw new Error("Lost response");
    },
    () => json({ status_code: "FINISHED" }),
    () => json({ status_code: "PUBLISHED" }),
  );
  const adapter = createAdapters(fetchMock).instagram;
  await expect(adapter.check(d)).rejects.toMatchObject({
    disposition: "needs_check",
  });
  expect(await adapter.send(d)).toMatchObject({ state: "needs_check" });
  expect(await adapter.check(d)).toMatchObject({ state: "needs_check" });
  expect(calls.map((r) => r.method)).toEqual(["GET", "POST", "GET", "GET"]);
  done();
});

test("YouTube and TikTok keep or rotate their refresh tokens", async () => {
  const credentials = { clientId: "key", clientSecret: "secret" };
  const redirect = "https://app.example/callback";
  const platforms = ["youtube", "tiktok"] as const;
  expect(
    platforms.map((p) =>
      new URL(
        authorizationUrl({ platform: p, ...credentials }, redirect, "one-time"),
      ).searchParams.get("state"),
    ),
  ).toEqual(["one-time", "one-time"]);
  expect(
    platforms.every(
      (p) =>
        !authorizationUrl(
          { platform: p, ...credentials },
          redirect,
          "one-time",
        ).includes("secret"),
    ),
  ).toBe(true);
  const response = { access_token: "access", expires_in: 3600 };
  const { fetchMock, calls, done } = fixture(
    async (r) => {
      expect(r.url).toBe("https://oauth2.googleapis.com/token");
      expect(new URLSearchParams(await r.text()).get("client_id")).toBe("key");
      return json({ ...response, refresh_token: "google-refresh" });
    },
    (r) => {
      expect(new URL(r.url).searchParams.get("mine")).toBe("true");
      return json({
        items: [{ id: "channel", snippet: { title: "Channel" } }],
      });
    },
    () => json(response),
    async (r) => {
      expect(r.url).toBe("https://open.tiktokapis.com/v2/oauth/token/");
      expect(new URLSearchParams(await r.text()).get("client_key")).toBe("key");
      return json({
        ...response,
        open_id: "creator",
        refresh_token: "old",
        scope: "user.info.basic,video.publish",
      });
    },
    () =>
      json({
        data: {
          user: { open_id: "creator", display_name: "Creator" },
        },
        error: { code: "ok" },
      }),
    () => json({ ...response, open_id: "creator", refresh_token: "new" }),
  );
  const youtubeClient = { platform: "youtube" as const, ...credentials };
  const tiktokClient = { platform: "tiktok" as const, ...credentials };
  const youtube = await exchange(youtubeClient, redirect, "code", fetchMock);
  expect(youtube).toMatchObject({ id: "channel", name: "Channel" });
  if (youtube.instagram) throw new Error("Expected a YouTube grant.");
  expect(youtube.expiresAt).toBeGreaterThan(Date.now() + 3_000_000);
  expect((await refresh(youtubeClient, youtube, fetchMock)).refreshToken).toBe(
    "google-refresh",
  );
  const tiktok = await exchange(tiktokClient, redirect, "code", fetchMock);
  if (tiktok.instagram) throw new Error("Expected a TikTok grant.");
  expect(await refresh(tiktokClient, tiktok, fetchMock)).toMatchObject({
    id: "creator",
    refreshToken: "new",
    scopes: ["user.info.basic", "video.publish"],
  });
  expect(
    calls
      .filter((r) => r.url === "https://open.tiktokapis.com/v2/oauth/token/")
      .map((r) => r.headers.get("Content-Type")),
  ).toEqual([
    "application/x-www-form-urlencoded",
    "application/x-www-form-urlencoded",
  ]);
  done();
});

const instagramClient = {
  platform: "instagram" as const,
  clientId: "12345",
  clientSecret: "fixture-secret",
  configId: "67890",
};
const instagramCallback = "https://clips.example/oauth/instagram/callback";

test("Unified Login uses a Meta configuration and binds the token to the assigned Instagram account", async () => {
  const client = instagramClient;
  const redirect = instagramCallback;
  const dialog = new URL(authorizationUrl(client, redirect, "one-time"));
  expect(dialog.origin + dialog.pathname).toBe(
    "https://www.facebook.com/dialog/oauth",
  );
  expect(dialog.searchParams.get("client_id")).toBe(client.clientId);
  expect(dialog.searchParams.get("config_id")).toBe(client.configId);
  expect(dialog.searchParams.get("redirect_uri")).toBe(redirect);
  expect(dialog.searchParams.get("state")).toBe("one-time");
  expect(dialog.searchParams.get("response_type")).toBe("code");
  expect(dialog.searchParams.get("prompt")).toBe("login");
  expect(dialog.searchParams.has("scope")).toBe(false);
  expect(dialog.href).not.toContain(client.clientSecret);

  const { fetchMock, done } = fixture(
    (request) => {
      const url = new URL(request.url);
      expect(url.origin + url.pathname).toBe(
        "https://graph.facebook.com/v27.0/oauth/access_token",
      );
      expect(request.method).toBe("GET");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: redirect,
        code: "one-use-code",
      });
      return json({ access_token: "business-token", token_type: "bearer" });
    },
    (request) => {
      expect(request.url).toBe(
        "https://graph.facebook.com/v27.0/me?fields=client_business_id",
      );
      expect(request.headers.get("authorization")).toBe(
        "Bearer business-token",
      );
      return json({ id: "777", client_business_id: "666" });
    },
    (request) => {
      const url = new URL(request.url);
      expect(url.origin + url.pathname).toBe(
        "https://graph.facebook.com/v27.0/me/assigned_instagram_accounts",
      );
      expect(url.searchParams.get("fields")).toBe("id,username");
      expect(request.headers.get("authorization")).toBe(
        "Bearer business-token",
      );
      return json({ data: [{ id: "555", username: "creator" }] });
    },
  );
  expect(await exchange(client, redirect, "one-use-code", fetchMock)).toEqual({
    id: "555",
    name: "creator",
    accessToken: "business-token",
    expiresAt: null,
    scopes: [],
    instagram: {
      appId: client.clientId,
      configId: client.configId,
      businessId: "666",
    },
  });
  done();
});

const profile = { id: "555", username: "creator" };

test.each([
  { data: [] },
  { data: [profile, { id: "444", username: "second" }] },
  { data: [profile], paging: { next: "https://graph.facebook.com/next" } },
])(
  "Unified Login refuses to guess which Instagram account to use (%j)",
  async (assigned) => {
    const { fetchMock, calls, done } = fixture(
      () => json({ access_token: "business-token" }),
      () => json({ client_business_id: "666" }),
      () => json(assigned),
    );
    await expect(
      exchange(instagramClient, instagramCallback, "code", fetchMock),
    ).rejects.toThrow("share exactly one Instagram professional account");
    expect(calls).toHaveLength(3);
    done();
  },
);

test("Unified Login rejects a reported grant without Instagram publishing permission", async () => {
  const { fetchMock, calls } = fixture(() =>
    json({ access_token: "business-token", scope: "instagram_basic" }),
  );
  await expect(
    exchange(instagramClient, instagramCallback, "code", fetchMock),
  ).rejects.toThrow("content publishing permissions");
  expect(calls).toHaveLength(1);
});

test("TikTok sends exact disclosure booleans and refuses invalid disclosure before init", async () => {
  for (const [brandOrganic, brandContent] of [
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const { d } = delivery({
      consent: true,
      privacy: "PUBLIC_TO_EVERYONE",
      discloseCommercial: true,
      brandOrganic,
      brandContent,
    });
    const f = fixture(
      () =>
        ok({
          creator_nickname: "Creator",
          creator_username: "creator",
          privacy_level_options: ["PUBLIC_TO_EVERYONE"],
          max_video_post_duration_sec: 30,
          comment_disabled: false,
          duet_disabled: false,
          stitch_disabled: false,
        }),
      async (r) => {
        expect(await r.json()).toEqual({
          post_info: {
            title: "Caption",
            privacy_level: "PUBLIC_TO_EVERYONE",
            disable_comment: true,
            disable_duet: true,
            disable_stitch: true,
            brand_organic_toggle: brandOrganic,
            brand_content_toggle: brandContent,
          },
          source_info: { source: "PULL_FROM_URL", video_url: signed },
        });
        return ok({ publish_id: "fixture" });
      },
    );
    expect(await createAdapters(f.fetchMock).tiktok.send(d)).toMatchObject({
      state: "processing",
    });
    f.done();
  }
  for (const options of [
    { discloseCommercial: true },
    { discloseCommercial: true, brandContent: true, privacy: "SELF_ONLY" },
    { brandOrganic: true },
    { brandContent: true },
  ]) {
    const f = fixture();
    const { d } = delivery({
      consent: true,
      privacy: "PUBLIC_TO_EVERYONE",
      ...options,
    });
    expect(await createAdapters(f.fetchMock).tiktok.send(d)).toMatchObject({
      state: "manual",
    });
    expect(f.calls).toHaveLength(0);
  }
});

test("TikTok parses optional username and rejects HTTP 200 creator errors safely", async () => {
  const f = fixture(() =>
    ok({
      creator_nickname: "Display",
      creator_username: "handle",
      privacy_level_options: ["SELF_ONLY"],
      max_video_post_duration_sec: 30,
      comment_disabled: false,
      duet_disabled: true,
      stitch_disabled: false,
    }),
  );
  expect(await creatorInfo(account.accessToken, f.fetchMock)).toMatchObject({
    nickname: "Display",
    username: "handle",
  });
  f.done();
  for (const code of [
    "spam_risk_too_many_posts",
    "spam_risk_user_banned_from_posting",
    "reached_active_user_cap",
  ]) {
    for (const status of [200, 403]) {
      const f = fixture(() =>
        Response.json(
          { error: { code, message: account.accessToken } },
          { status },
        ),
      );
      await expect(
        creatorInfo(account.accessToken, f.fetchMock),
      ).rejects.toMatchObject({
        message: "TikTok creator info: TikTok rejected the request.",
        reason: "tiktok_post_unavailable",
      });
      f.done();
    }
  }
});
