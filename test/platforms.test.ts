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
  const dir = await mkdtemp(join(tmpdir(), "shuclips-platform-"));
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

test("OAuth uses platform-specific endpoints and keeps or rotates refresh tokens correctly", async () => {
  const credentials = { clientId: "key", clientSecret: "secret" };
  const redirect = "https://app.example/callback";
  const platforms = ["youtube", "tiktok", "instagram"] as const;
  expect(
    platforms.map((p) =>
      new URL(
        authorizationUrl(p, credentials, redirect, "one-time"),
      ).searchParams.get("state"),
    ),
  ).toEqual(["one-time", "one-time", "one-time"]);
  expect(
    platforms.every(
      (p) =>
        !authorizationUrl(p, credentials, redirect, "one-time").includes(
          "secret",
        ),
    ),
  ).toBe(true);
  const response = { access_token: "access", expires_in: 3600 };
  const { fetchMock, done } = fixture(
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
    () => json({ ...response, open_id: "creator", refresh_token: "new" }),
    () =>
      json({
        access_token: "short",
        permissions: ["instagram_business_basic"],
      }),
    (r) => {
      expect(new URL(r.url).searchParams.get("grant_type")).toBe(
        "ig_exchange_token",
      );
      return json({ ...response, access_token: "long" });
    },
    () => json({ user_id: "professional123", username: "creator" }),
    (r) => {
      expect(new URL(r.url).searchParams.get("access_token")).toBe("long");
      expect(new URL(r.url).searchParams.get("grant_type")).toBe(
        "ig_refresh_token",
      );
      return json({ ...response, access_token: "refreshed" });
    },
  );
  const youtube = await exchange(
    "youtube",
    credentials,
    redirect,
    "code",
    fetchMock,
  );
  expect(youtube).toMatchObject({ id: "channel", name: "Channel" });
  expect(youtube.expiresAt).toBeGreaterThan(Date.now() + 3_000_000);
  expect(
    (await refresh("youtube", credentials, youtube, fetchMock)).refreshToken,
  ).toBe("google-refresh");
  const tiktok = await exchange(
    "tiktok",
    credentials,
    redirect,
    "code",
    fetchMock,
  );
  expect(await refresh("tiktok", credentials, tiktok, fetchMock)).toMatchObject(
    {
      id: "creator",
      refreshToken: "new",
      scopes: ["user.info.basic", "video.publish"],
    },
  );
  const instagram = await exchange(
    "instagram",
    credentials,
    redirect,
    "code",
    fetchMock,
  );
  expect(
    await refresh("instagram", credentials, instagram, fetchMock),
  ).toMatchObject({
    id: "professional123",
    name: "creator",
    accessToken: "refreshed",
    scopes: ["instagram_business_basic"],
  });
  done();
});
