import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { AppShell } from "./shell";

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
  const cookieName = secure ? "__Host-cued_session" : "cued_session";
  const legacyCookieName = secure
    ? "__Host-shuclips_session"
    : "shuclips_session";
  const cookieOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure,
  } as const;
  const signingKey = (namespace: string) =>
    createHmac("sha256", apiToken)
      .update(`${namespace}\0${appOrigin}`)
      .digest();
  const key = signingKey("cued/dashboard-session/v1");
  const legacyKey = signingKey("shuclips/dashboard-session/v1");
  const signature = (key: Buffer, payload: string) =>
    createHmac("sha256", key).update(payload).digest("base64url");
  const seconds = () => Math.floor(now() / 1000);
  function validExpiry(
    value: string | undefined,
    key: Buffer,
    current: number,
  ) {
    if (!value || !/^v1\.\d{1,12}\.[\w-]{22}\.[\w-]{43}$/.test(value)) return;
    const [version, expiry, nonce, mac] = value.split(".");
    const expires = Number(expiry);
    if (current >= expires || expires > current + sessionTtlSeconds) return;
    const expected = signature(key, `${version}.${expiry}.${nonce}`);
    if (timingSafeEqual(Buffer.from(mac), Buffer.from(expected)))
      return expires;
  }
  function issue(c: Context, expiry: number, current: number) {
    const nonce = randomBytes(16).toString("base64url");
    const payload = `v1.${expiry}.${nonce}`;
    setCookie(c, cookieName, `${payload}.${signature(key, payload)}`, {
      ...cookieOptions,
      maxAge: expiry - current,
    });
  }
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
      const current = seconds();
      const value = getCookie(c, cookieName);
      if (value !== undefined)
        return validExpiry(value, key, current) !== undefined;
      const expiry = validExpiry(
        getCookie(c, legacyCookieName),
        legacyKey,
        current,
      );
      if (expiry === undefined) return false;
      if (c.req.method === "GET" || c.req.method === "HEAD") {
        issue(c, expiry, current);
        deleteCookie(c, legacyCookieName, cookieOptions);
      }
      return true;
    },

    setSession(c: Context): void {
      const current = seconds();
      issue(c, current + sessionTtlSeconds, current);
    },

    clearSession(c: Context): void {
      deleteCookie(c, cookieName, cookieOptions);
      deleteCookie(c, legacyCookieName, cookieOptions);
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
    <AppShell signedOut>
      <main id="main" class="app-main app-rail sign-in" tabindex={-1}>
        <section class="sign-in-panel" aria-labelledby="sign-in-title">
          <h1 id="sign-in-title">Sign in</h1>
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
            <label class="field" for="username">
              Username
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
            </label>
            <label class="field" for="password">
              Password
              <input
                id="password"
                name="password"
                type="password"
                autocomplete="current-password"
                required
              />
            </label>
            <button type="submit" class="primary-action">
              Sign in
            </button>
          </form>
        </section>
      </main>
    </AppShell>
  );
}
