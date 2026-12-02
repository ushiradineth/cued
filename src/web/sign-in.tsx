import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { raw } from "hono/html";
export { default as signInCss } from "./static/sign-in.css" with { type: "text" };

const returnBase = "https://return.invalid";

export function safeReturnTo(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\#\u0000-\u0020\u007f]/.test(value) ||
    /%(?:2f|5c)/i.test(value.split("?", 1)[0])
  )
    return "/";

  const target = new URL(value, returnBase);
  if (
    target.origin !== returnBase ||
    target.pathname.startsWith("//") ||
    /^\/(?:signin|logout|signout)\/?$/i.test(target.pathname)
  )
    return "/";

  return target.pathname + target.search;
}

export function signInLocation(returnTo: unknown): string {
  const path = safeReturnTo(returnTo);
  return path === "/"
    ? "/signin"
    : `/signin?${new URLSearchParams({ returnTo: path })}`;
}

const sessionTtlSeconds = 12 * 60 * 60;
const maxFailures = 8;
const failureWindowMs = 60_000;

type SignInAttempt =
  | { kind: "ok" }
  | { kind: "invalid" }
  | { kind: "limited"; retryAfter: number };

const digest = (input: string) => createHash("sha256").update(input).digest();

export function createDashboardSession(
  { apiToken, appOrigin }: { apiToken: string; appOrigin: string },
  now = Date.now,
) {
  const secure = new URL(appOrigin).protocol === "https:";
  const cookieName = secure ? "__Host-shuclips_session" : "shuclips_session";
  const cookieOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure,
  } as const;
  const key = createHmac("sha256", apiToken)
    .update(`shuclips/dashboard-session/v1\0${appOrigin}`)
    .digest();
  const signature = (payload: string) =>
    createHmac("sha256", key).update(payload).digest("base64url");
  const expectedPassword = digest(apiToken);
  let failures = 0;
  let resetAt = 0;

  return {
    isSameOrigin(c: Context): boolean {
      return c.req.header("Origin") === appOrigin;
    },

    attempt(username: unknown, password: unknown): SignInAttempt {
      const time = now();
      if (time >= resetAt) {
        failures = 0;
        resetAt = time + failureWindowMs;
      }
      if (failures >= maxFailures)
        return {
          kind: "limited",
          retryAfter: Math.ceil((resetAt - time) / 1000),
        };

      const passwordMatches =
        typeof password === "string" &&
        password.length <= 256 &&
        timingSafeEqual(digest(password), expectedPassword);
      if (passwordMatches && username === "admin") {
        failures = 0;
        resetAt = 0;
        return { kind: "ok" };
      }
      failures++;
      return { kind: "invalid" };
    },

    hasSession(c: Context): boolean {
      const value = getCookie(c, cookieName);
      if (!value || !/^v1\.\d{1,12}\.[\w-]{22}\.[\w-]{43}$/.test(value))
        return false;

      const [version, expiry, nonce, mac] = value.split(".");
      const expected = signature(`${version}.${expiry}.${nonce}`);
      const valid = timingSafeEqual(Buffer.from(mac), Buffer.from(expected));
      const current = Math.floor(now() / 1000);
      const expires = Number(expiry);
      return (
        valid && current < expires && expires <= current + sessionTtlSeconds
      );
    },

    setSession(c: Context): void {
      const expiry = Math.floor(now() / 1000) + sessionTtlSeconds;
      const nonce = randomBytes(16).toString("base64url");
      const payload = `v1.${expiry}.${nonce}`;
      setCookie(c, cookieName, `${payload}.${signature(payload)}`, {
        ...cookieOptions,
        maxAge: sessionTtlSeconds,
      });
    },

    clearSession(c: Context): void {
      deleteCookie(c, cookieName, cookieOptions);
    },
  };
}

export function SignInPage({
  returnTo,
  error,
}: {
  returnTo?: string;
  error?: string;
}) {
  return (
    <>
      {raw("<!doctype html>")}
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Sign in · ShuClips</title>
          <link rel="stylesheet" href="/static/sign-in.css" />
        </head>
        <body>
          <main class="sign-in">
            <h1>Sign in to ShuClips</h1>
            <p>Use your existing dashboard password.</p>
            {error && (
              <p class="sign-in-error" role="alert">
                {error}
              </p>
            )}
            <form method="post" action="/signin">
              <input
                type="hidden"
                name="returnTo"
                value={safeReturnTo(returnTo)}
              />
              <label for="username">Username</label>
              <input
                id="username"
                name="username"
                type="text"
                autocomplete="username"
                autocapitalize="none"
                spellcheck={false}
                value="admin"
                required
              />
              <label for="password">Password</label>
              <input
                id="password"
                name="password"
                type="password"
                autocomplete="current-password"
                required
              />
              <button type="submit">Sign in</button>
            </form>
          </main>
        </body>
      </html>
    </>
  );
}
