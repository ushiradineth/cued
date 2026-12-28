import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { accounts, oauthStates } from "../src/db/schema";
import { AccountVault } from "../src/jobs/accounts";
import { MediaStore } from "../src/media/store";
import { exchange, refresh } from "../src/platforms/oauth";
import {
  PlatformError,
  type InstagramAccount,
  type Platform,
} from "../src/platforms/types";
import { createApp } from "../src/web/app";

const tiktokClient = {
  platform: "tiktok" as const,
  clientId: "fixture-client",
  clientSecret: "fixture-secret",
};

function tiktokReplies(profile: Response | object) {
  const requests: { url: URL; init: RequestInit }[] = [];
  const request: typeof fetch = Object.assign(
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(new Request(input, init).url);
      requests.push({ url, init });
      if (url.pathname.endsWith("/oauth/token/"))
        return Response.json({
          access_token: "fixture-access-token",
          refresh_token: "fixture-refresh-token",
          expires_in: 3600,
          open_id: "fixture-open-id",
        });
      if (url.pathname.endsWith("/user/info/"))
        return profile instanceof Response ? profile : Response.json(profile);
      throw new Error("Unscripted provider call");
    },
    { preconnect: () => {} },
  );
  return { request, requests };
}

test("TikTok exchange stores the verified display name", async () => {
  const { request, requests } = tiktokReplies({
    data: {
      user: { open_id: "fixture-open-id", display_name: "Fixture Name" },
    },
    error: { code: "ok" },
  });
  const account = await exchange(
    tiktokClient,
    "https://clips.example/callback",
    "fixture-code",
    request,
  );
  expect(account).toMatchObject({
    id: "fixture-open-id",
    name: "Fixture Name",
  });
  expect(requests[1]?.url.href).toBe(
    "https://open.tiktokapis.com/v2/user/info/?fields=open_id%2Cdisplay_name",
  );
  expect(new Headers(requests[1]?.init.headers).get("Authorization")).toBe(
    "Bearer fixture-access-token",
  );
});

test("TikTok exchange connects without a name when profile lookup fails", async () => {
  for (const profile of [
    new Response("unavailable", { status: 503 }),
    {
      data: { user: { open_id: "fixture-open-id", display_name: "Ignored" } },
      error: { code: "scope_not_granted" },
    },
  ]) {
    const { request } = tiktokReplies(profile);
    const account = await exchange(
      tiktokClient,
      "https://clips.example/callback",
      "fixture-code",
      request,
    );
    expect(account).toMatchObject({ id: "fixture-open-id" });
    expect(account.name).toBeUndefined();
  }
});

test("TikTok exchange connects without a name when the name is empty or absent", async () => {
  for (const user of [
    { open_id: "fixture-open-id", display_name: "" },
    { open_id: "fixture-open-id", display_name: null },
    { open_id: "fixture-open-id" },
  ]) {
    const { request } = tiktokReplies({
      data: { user },
      error: { code: "ok" },
    });
    const account = await exchange(
      tiktokClient,
      "https://clips.example/callback",
      "fixture-code",
      request,
    );
    expect(account).toMatchObject({ id: "fixture-open-id" });
    expect(account.name).toBeUndefined();
  }
});

test("TikTok exchange rejects a profile for a different account without exposing tokens", async () => {
  for (const display_name of ["", 42]) {
    const { request } = tiktokReplies({
      data: { user: { open_id: "different-open-id", display_name } },
      error: { code: "ok" },
    });
    await expect(
      exchange(
        tiktokClient,
        "https://clips.example/callback",
        "fixture-code",
        request,
      ),
    ).rejects.toThrow("TikTok account lookup returned a different account.");
  }
});

test("TikTok refresh keeps the stored account name", async () => {
  const request: typeof fetch = Object.assign(
    async () =>
      Response.json({
        access_token: "refreshed-access-token",
        expires_in: 3600,
        open_id: "fixture-open-id",
      }),
    { preconnect: () => {} },
  );
  const account = await refresh(
    tiktokClient,
    {
      id: "fixture-open-id",
      name: "Stored Name",
      accessToken: "old-token",
      refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() - 1,
      scopes: ["user.info.basic"],
    },
    request,
  );
  expect(account.name).toBe("Stored Name");
});

test("TikTok refresh preserves publisher failures while identifying refused logins", async () => {
  const cases = [
    {
      name: "invalid_grant at 200",
      status: 200,
      body: { error: "invalid_grant" },
      reconnect: true,
    },
    {
      name: "error object at 200",
      status: 200,
      body: { error: { code: "invalid_grant" } },
      reconnect: true,
    },
    {
      name: "invalid_grant at 400",
      status: 400,
      body: { error: "invalid_grant" },
      reconnect: true,
    },
    {
      name: "invalid_request at 400",
      status: 400,
      body: { error: "invalid_request" },
      reconnect: true,
    },
    { name: "401", status: 401, body: "unreadable", reconnect: true },
    {
      name: "408",
      status: 408,
      body: { error: "invalid_grant" },
      reconnect: false,
    },
    {
      name: "429 with Retry-After",
      status: 429,
      body: { error: "invalid_grant" },
      reconnect: false,
      retryAfter: "17",
    },
    {
      name: "503",
      status: 503,
      body: { error: "invalid_grant" },
      reconnect: false,
    },
    {
      name: "network error",
      status: undefined,
      body: undefined,
      reconnect: false,
    },
    {
      name: "malformed JSON at 200",
      status: 200,
      body: "invalid JSON",
      reconnect: false,
    },
    {
      name: "malformed error at 200",
      status: 200,
      body: { error: { code: 42 } },
      reconnect: false,
    },
    {
      name: "malformed token at 200",
      status: 200,
      body: { access_token: "fixture-access-token" },
      reconnect: false,
    },
  ];
  for (const fixture of cases) {
    const response =
      fixture.status === undefined
        ? undefined
        : new Response(
            typeof fixture.body === "string"
              ? fixture.body
              : JSON.stringify(fixture.body),
            {
              status: fixture.status,
              headers: fixture.retryAfter
                ? { "Retry-After": fixture.retryAfter }
                : {},
            },
          );
    const request: typeof fetch = Object.assign(
      async () => {
        if (!response) throw new Error("fixture-provider-secret");
        return response;
      },
      { preconnect: () => {} },
    );
    const error = await refresh(
      tiktokClient,
      {
        id: "fixture-open-id",
        accessToken: "fixture-access-token",
        refreshToken: "fixture-refresh-token",
        expiresAt: 0,
        scopes: ["video.publish"],
      },
      request,
    ).catch((error: unknown) => error);
    expect(error, fixture.name).toBeInstanceOf(PlatformError);
    if (!(error instanceof PlatformError))
      throw new Error("Expected refresh failure");
    const failed =
      fixture.status !== undefined &&
      fixture.status >= 400 &&
      fixture.status < 500 &&
      ![408, 429].includes(fixture.status);
    expect(error.disposition, fixture.name).toBe(failed ? "failed" : "retry");
    expect(error.delayMs, fixture.name).toBe(
      fixture.retryAfter ? 17_000 : undefined,
    );
    expect(error.reason, fixture.name).toBe(
      fixture.reconnect ? "tiktok_reconnect" : undefined,
    );
    expect(error.message, fixture.name).toBe(
      fixture.status === undefined
        ? "TikTok token refresh: no response received."
        : fixture.status === 200
          ? "TikTok token refresh: unexpected response."
          : `TikTok token refresh: HTTP ${fixture.status}.`,
    );
    if (response && fixture.status !== 200)
      expect(response.bodyUsed, fixture.name).toBe(false);
  }
});

const env = {
  CUED_API_TOKEN: "a".repeat(32),
  CUED_WORKER_TOKEN: "w".repeat(32),
  CUED_TOKEN_KEY: "11".repeat(32),
  CUED_ORIGIN: "https://clips.example",
  CUED_YOUTUBE_CLIENT_ID: "youtube-app",
  CUED_YOUTUBE_CLIENT_SECRET: "youtube-secret",
  CUED_TIKTOK_CLIENT_ID: "tiktok-app",
  CUED_TIKTOK_CLIENT_SECRET: "tiktok-secret",
  CUED_INSTAGRAM_CLIENT_ID: "12345",
  CUED_INSTAGRAM_CLIENT_SECRET: "meta-secret",
};

async function dashboard(
  configId?: string,
  replies: Record<string, object> = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "cued-oauth-"));
  const config = loadConfig({
    ...env,
    CUED_DATA: dir,
    CUED_INSTAGRAM_CONFIG_ID: configId,
  });
  const db = openDb(":memory:");
  const calls: string[] = [];
  const request: typeof fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);
      const endpoint = url.origin + url.pathname;
      calls.push(endpoint);
      if (!Object.hasOwn(replies, endpoint))
        throw new Error("Unscripted provider call");
      return Response.json(replies[endpoint]);
    },
    { preconnect: () => {} },
  );
  const vault = new AccountVault(db, config, request);
  const media = new MediaStore(config.media, config.minFree);
  const { app } = createApp(db, config, media, vault);
  const signIn = await app.request(new URL("/signin", config.appOrigin), {
    method: "POST",
    headers: { Origin: config.appOrigin },
    body: new URLSearchParams({ username: "admin", password: config.apiToken }),
  });
  expect(signIn.status).toBe(303);
  const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0];
  if (!cookie) throw new Error("Missing dashboard session");
  const send = (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Cookie", cookie);
    return app.request(new URL(path, config.appOrigin), { ...init, headers });
  };
  const start = (platform: Platform) =>
    send(`/oauth/${platform}/start`, {
      method: "POST",
      headers: { Origin: config.appOrigin },
    });
  const close = async () => {
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { app, calls, close, config, db, send, start, vault };
}

test("Missing Unified Login configuration disables Instagram without disabling YouTube or TikTok", async () => {
  const { calls, close, send, start } = await dashboard();
  try {
    const system = await send("/system");
    expect(system.status).toBe(200);
    const html = await system.text();
    expect(html).toContain("Unified Login configuration ID");
    expect(html).not.toContain("Connect Instagram");
    expect((await start("instagram")).status).toBe(409);
    for (const [platform, host] of [
      ["youtube", "accounts.google.com"],
      ["tiktok", "www.tiktok.com"],
    ] as const) {
      const response = await start(platform);
      expect(response.status).toBe(303);
      expect(new URL(response.headers.get("Location") ?? "").host).toBe(host);
    }
    expect(calls).toEqual([]);
  } finally {
    await close();
  }
});

test("The private Instagram callback checks one-time state and stores only the assigned account", async () => {
  const graph = "https://graph.facebook.com/v27.0/";
  const token = "fixture-business-token";
  const { app, calls, close, config, db, send, start, vault } = await dashboard(
    "67890",
    {
      [`${graph}oauth/access_token`]: { access_token: token },
      [`${graph}me`]: { client_business_id: "999" },
      [`${graph}me/assigned_instagram_accounts`]: {
        data: [{ id: "555", username: "fixture_creator" }],
      },
    },
  );
  try {
    const begin = async () => {
      const signin = await start("instagram");
      expect(signin.status).toBe(303);
      return (
        new URL(signin.headers.get("Location") ?? "").searchParams.get(
          "state",
        ) ?? ""
      );
    };
    const state = await begin();
    const callback = (token: string, platform: Platform = "instagram") =>
      `/oauth/${platform}/callback?${new URLSearchParams({ code: "fixture-code", state: token })}`;
    const stale = await begin();
    db.update(oauthStates)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(oauthStates.token, stale))
      .run();
    expect(
      (await app.request(new URL(callback(state), config.appOrigin))).status,
    ).toBe(401);
    expect((await send(callback(state, "youtube"))).status).toBe(403);
    expect((await send(callback(stale))).status).toBe(403);
    expect((await send(callback("x".repeat(43)))).status).toBe(403);
    const canceled = await begin();
    const denial = await send(
      `/oauth/instagram/callback?${new URLSearchParams({ error: "access_denied", state: canceled })}`,
    );
    expect(denial.status).toBe(400);
    expect(await denial.text()).toContain("did not authorize");
    expect((await send(callback(canceled))).status).toBe(403);
    expect(calls).toEqual([]);

    const connected = await send(callback(state));
    expect(connected.status).toBe(303);
    expect(connected.headers.get("Location")).toBe("/system");
    expect((await send(callback(state))).status).toBe(403);
    expect(calls).toEqual([
      `${graph}oauth/access_token`,
      `${graph}me`,
      `${graph}me/assigned_instagram_accounts`,
    ]);
    expect(await vault.live("instagram")).toMatchObject({
      id: "555",
      accessToken: token,
      expiresAt: null,
      instagram: { businessId: "999" },
    });
    expect(JSON.stringify(db.select().from(accounts).all())).not.toContain(
      token,
    );
    const html = await (await send("/system")).text();
    expect(html).toContain("fixture_creator");
    expect(html).toContain("Reconnect Instagram");
    expect(html).toContain("Not reported");
    expect(html).not.toContain(token);
  } finally {
    await close();
  }
});

test("Instagram never refreshes legacy, mismatched or expired grants", async () => {
  const { calls, close, send, vault } = await dashboard("67890");
  try {
    const legacy = {
      id: "555",
      accessToken: "legacy-token",
      expiresAt: Date.now() + 100_000,
      scopes: [
        "instagram_business_basic",
        "instagram_business_content_publish",
      ],
    };
    vault.store("instagram", legacy);
    expect(vault.get("instagram")).toBeNull();
    await expect(vault.live("instagram")).rejects.toThrow(
      "Connect instagram first",
    );

    const grant: InstagramAccount = {
      id: "555",
      accessToken: "unified-token",
      expiresAt: Date.now() + 100_000,
      scopes: [],
      instagram: { appId: "12345", configId: "67890", businessId: "999" },
    };
    for (const change of [
      { appId: "wrong-app" },
      { configId: "wrong-config" },
    ]) {
      vault.store("instagram", {
        ...grant,
        instagram: { ...grant.instagram, ...change },
      });
      expect(vault.get("instagram")).toBeNull();
      await expect(vault.live("instagram")).rejects.toThrow(
        "Connect instagram first",
      );
    }

    vault.store("instagram", grant);
    expect(await vault.live("instagram")).toEqual(grant);
    vault.store("instagram", { ...grant, expiresAt: Date.now() - 1 });
    await expect(vault.live("instagram")).rejects.toThrow(
      "Reconnect Instagram in System",
    );
    const html = await (await send("/system")).text();
    expect(html).toMatch(/expired/i);
    expect(html).toContain("Reconnect Instagram");
    expect(calls).toEqual([]);
  } finally {
    await close();
  }
});
