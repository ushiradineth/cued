import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { Hono } from "hono";
import {
  createDashboardSession,
  safeReturnTo,
  signInLocation,
  SignInPage,
} from "../src/web/sign-in";

const appOrigin = "https://clips.example.test";
const apiToken = "api-token-fixture-not-a-live-credential";

test("migrates an existing session without extending its expiry", async () => {
  let time = 1_800_000_000_000;
  const expiry = time / 1000 + 120;
  const payload = `v1.${expiry}.${Buffer.alloc(16).toString("base64url")}`;
  const key = createHmac("sha256", apiToken)
    .update(`shuclips/dashboard-session/v1\0${appOrigin}`)
    .digest();
  const mac = createHmac("sha256", key).update(payload).digest("base64url");
  const legacy = `__Host-shuclips_session=${payload}.${mac}`;
  const app = fixture({ now: () => time });
  const accepted = await app.request("/private", {
    headers: { Cookie: legacy },
  });
  expect(accepted.status).toBe(200);
  const cookies = accepted.headers.getSetCookie();
  expect(cookies[0]).toStartWith(`__Host-cued_session=v1.${expiry}.`);
  expect(cookies[0]).toContain("Max-Age=120");
  expect(cookies[1]).toStartWith("__Host-shuclips_session=;");
  const Cookie = cookies[0].split(";", 1)[0];
  expect((await app.request("/private", { headers: { Cookie } })).status).toBe(
    200,
  );
  const renamedLegacy = legacy.replace("shuclips", "cued");
  expect(
    (await app.request("/private", { headers: { Cookie: renamedLegacy } }))
      .status,
  ).toBe(401);
  time += 120_000;
  for (const expired of [legacy, Cookie]) {
    const response = await app.request("/private", {
      headers: { Cookie: expired },
    });
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  }
});

function fixture({
  origin = appOrigin,
  token = apiToken,
  now = Date.now,
} = {}) {
  const session = createDashboardSession(
    { apiToken: token, appOrigin: origin },
    now,
  );
  const app = new Hono();
  app.post("/start", (c) => {
    if (!session.isSameOrigin(c)) return c.text("Forbidden", 403);
    session.setSession(c);
    return c.text("ok");
  });
  app.post("/logout", (c) => {
    if (!session.isSameOrigin(c)) return c.text("Forbidden", 403);
    session.clearSession(c);
    return c.text("ok");
  });
  app.get("/private", (c) =>
    c.text("private", session.hasSession(c) ? 200 : 401),
  );
  app.get("/signin", (c) =>
    c.html(
      SignInPage({ returnTo: c.req.query("returnTo"), error: "Try again." }),
    ),
  );
  return app;
}

describe("return destination", () => {
  test("keeps paths and query strings, not authorities or auth loops", () => {
    const destination = "/calendar?filter=active&next=%2Fqueue";
    expect(safeReturnTo(destination)).toBe(destination);
    expect(signInLocation(destination)).toBe(
      "/signin?returnTo=%2Fcalendar%3Ffilter%3Dactive%26next%3D%252Fqueue",
    );
    expect(safeReturnTo("/clips/../calendar")).toBe("/calendar");
    for (const value of [
      undefined,
      ["/calendar"],
      appOrigin + "/calendar",
      "//elsewhere.test/",
      "/\\elsewhere.test/",
      "/a/..//elsewhere.test/",
      "/a/%2e%2e//elsewhere.test/",
      "/%2felsewhere.test",
      "/%5Celsewhere.test",
      "\t/calendar",
      "/cal\r\nendar",
      "/calendar#fragment",
      "/signin?returnTo=/calendar",
      "/logout",
    ])
      expect(safeReturnTo(value)).toBe("/");
  });
});

test("sign-in page renders a standard password-manager form and sanitizes the destination", async () => {
  const response = await fixture().request(
    "/signin?returnTo=%2F%2Felsewhere.test",
  );
  const html = await response.text();
  expect(html).toContain('<form method="post" action="/signin">');
  expect(html).toContain('name="returnTo" value="/"');
  expect(html).toContain('name="username" type="text" autocomplete="username"');
  expect(html).toContain('value="admin"');
  expect(html).toContain(
    'name="password" type="password" autocomplete="current-password"',
  );
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("elsewhere.test");
});

test("signs a fresh, expiring cookie without exposing the API token", async () => {
  let time = 1_800_000_000_000;
  const now = () => time;
  const app = fixture({ now });
  const headers = { Origin: appOrigin };
  const issued = await app.request("/start", { method: "POST", headers });
  const cookie = issued.headers.get("Set-Cookie") ?? "";
  const Cookie = cookie.split(";", 1)[0];
  expect(cookie).toStartWith("__Host-cued_session=");
  for (const flag of [
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Secure",
    "Max-Age=43200",
  ])
    expect(cookie).toContain(flag);
  expect(cookie).not.toContain(apiToken);
  expect(cookie).not.toContain("Domain=");
  expect((await app.request("/private", { headers: { Cookie } })).status).toBe(
    200,
  );

  const next = await app.request("/start", { method: "POST", headers });
  expect(next.headers.get("Set-Cookie")).not.toBe(cookie);
  const tampered = Cookie.slice(0, -1) + (Cookie.endsWith("A") ? "B" : "A");
  for (const bad of [tampered, `${Cookie}%0A`, "__Host-cued_session=untrusted"])
    expect(
      (await app.request("/private", { headers: { Cookie: bad } })).status,
    ).toBe(401);
  const rotated = fixture({ now, token: `${apiToken}-rotated` });
  expect(
    (await rotated.request("/private", { headers: { Cookie } })).status,
  ).toBe(401);

  time += 43_200_000;
  expect((await app.request("/private", { headers: { Cookie } })).status).toBe(
    401,
  );
});

test("accepts only the configured Origin and expires the same host-only cookie on logout", async () => {
  const app = fixture();
  for (const headers of [
    undefined,
    { Origin: "null" },
    { Origin: "https://other.test" },
  ]) {
    for (const path of ["/start", "/logout"]) {
      const blocked = await app.request(path, { method: "POST", headers });
      expect(blocked.status).toBe(403);
      expect(blocked.headers.has("Set-Cookie")).toBe(false);
    }
  }
  const cleared = await app.request("/logout", {
    method: "POST",
    headers: { Origin: appOrigin },
  });
  const cookie = cleared.headers.get("Set-Cookie") ?? "";
  expect(cookie).toStartWith("__Host-cued_session=;");
  expect(cleared.headers.getSetCookie()[1]).toStartWith(
    "__Host-shuclips_session=;",
  );
  for (const flag of [
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Secure",
    "Max-Age=0",
  ])
    expect(cookie).toContain(flag);
});

test("uses a compatible session cookie for local HTTP development", async () => {
  const origin = "http://localhost:3000";
  const app = fixture({ origin });
  const issued = await app.request("/start", {
    method: "POST",
    headers: { Origin: origin },
  });
  const cookie = issued.headers.get("Set-Cookie") ?? "";
  expect(cookie).toStartWith("cued_session=");
  expect(cookie).not.toContain("Secure");
  const Cookie = cookie.split(";", 1)[0];
  expect((await app.request("/private", { headers: { Cookie } })).status).toBe(
    200,
  );
});

test("requires admin credentials and bounds consecutive failed attempts", () => {
  let now = 0;
  const { attempt } = createDashboardSession(
    { apiToken, appOrigin },
    () => now,
  );
  expect(attempt("not-admin", apiToken)).toEqual({ kind: "invalid" });
  expect(attempt("admin", [apiToken])).toEqual({ kind: "invalid" });
  expect(attempt("admin", apiToken)).toEqual({ kind: "ok" });
  for (let i = 0; i < 8; i++)
    expect(attempt("admin", "bad-password")).toEqual({ kind: "invalid" });
  expect(attempt("admin", apiToken)).toEqual({
    kind: "limited",
    retryAfter: 60,
  });
  now += 59_900;
  expect(attempt("admin", apiToken)).toEqual({
    kind: "limited",
    retryAfter: 1,
  });
  now += 100;
  expect(attempt("admin", apiToken)).toEqual({ kind: "ok" });
});
