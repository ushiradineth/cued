import { z } from "zod";
import { bearer, id, read, remote, requireOk } from "./http";
import { graph } from "./instagram";
import { PlatformError, type Account, type Platform } from "./types";

export type Credentials = { clientId: string; clientSecret: string };

const youtubeScopes = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];
const tiktokScopes = ["user.info.basic", "video.publish"];
const instagramScopes = [
  "instagram_business_basic",
  "instagram_business_content_publish",
];
const string = z.string().min(1);
const lifetime = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER / 1000);
const scopesField = z.union([z.string(), z.array(z.string())]);
const token = z.object({
  access_token: string,
  expires_in: lifetime,
  refresh_token: string.optional(),
  scope: scopesField.optional(),
});
const tiktokToken = token.extend({ open_id: id.optional() });
const instagramGrant = z.object({
  access_token: string,
  permissions: scopesField.optional(),
});
const instagramShort = z.union([
  instagramGrant,
  z
    .object({ data: z.tuple([instagramGrant]) })
    .transform(({ data }) => data[0]),
]);
const instagramProfile = z.object({ user_id: id, username: string });
const channels = z.object({
  items: z.array(z.object({ id, snippet: z.object({ title: string }) })),
});

export function authorizationUrl(
  platform: Platform,
  credentials: Credentials,
  redirectUri: string,
  state: string,
): string {
  const common = { redirect_uri: redirectUri, response_type: "code", state };
  switch (platform) {
    case "youtube":
      return withQuery("https://accounts.google.com/o/oauth2/v2/auth", {
        ...common,
        client_id: credentials.clientId,
        scope: youtubeScopes.join(" "),
        access_type: "offline",
        prompt: "consent",
      }).href;
    case "tiktok":
      return withQuery("https://www.tiktok.com/v2/auth/authorize/", {
        ...common,
        client_key: credentials.clientId,
        scope: tiktokScopes.join(","),
      }).href;
    case "instagram":
      return withQuery("https://www.instagram.com/oauth/authorize", {
        ...common,
        client_id: credentials.clientId,
        scope: instagramScopes.join(","),
        enable_fb_login: "0",
        force_authentication: "1",
      }).href;
  }
}

function withQuery(base: string, params: Record<string, string>): URL {
  const url = new URL(base);
  url.search = new URLSearchParams(params).toString();
  return url;
}

function form(data: Record<string, string>): RequestInit {
  return { method: "POST", body: new URLSearchParams(data) };
}

async function call<T>(
  request: typeof fetch,
  url: string | URL,
  init: RequestInit,
  schema: z.ZodType<T>,
  stage: string,
): Promise<T> {
  const response = await remote(request, url, init, stage);
  requireOk(response, stage);
  return read(response, schema, stage);
}

function accountFromToken(
  result: z.infer<typeof token>,
  previous: Pick<Account, "id" | "name" | "refreshToken" | "scopes">,
): Account {
  const scope = result.scope;
  const refreshToken = result.refresh_token ?? previous.refreshToken;
  return {
    id: previous.id,
    accessToken: result.access_token,
    expiresAt: Date.now() + result.expires_in * 1000,
    scopes:
      scope === undefined
        ? previous.scopes
        : typeof scope === "string"
          ? scope.split(/[\s,]+/).filter(Boolean)
          : scope,
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(previous.name === undefined ? {} : { name: previous.name }),
  };
}

const googleToken = "https://oauth2.googleapis.com/token";
const tikToken = "https://open.tiktokapis.com/v2/oauth/token/";

export async function exchange(
  platform: Platform,
  credentials: Credentials,
  redirectUri: string,
  code: string,
  request: typeof fetch = fetch,
): Promise<Account> {
  const common = {
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code,
    client_secret: credentials.clientSecret,
  };
  switch (platform) {
    case "youtube": {
      const result = await call(
        request,
        googleToken,
        form({ ...common, client_id: credentials.clientId }),
        token,
        "YouTube token exchange",
      );
      const url = withQuery("https://www.googleapis.com/youtube/v3/channels", {
        part: "id,snippet",
        mine: "true",
      });
      const profile = await call(
        request,
        url,
        { headers: bearer(result.access_token) },
        channels,
        "YouTube channel lookup",
      );
      if (profile.items.length !== 1)
        throw new PlatformError(
          "Connect a Google login with exactly one selected YouTube channel.",
        );
      const channel = profile.items[0];
      if (!channel)
        throw new PlatformError(
          "The Google login did not return a YouTube channel.",
        );
      return accountFromToken(result, {
        id: channel.id,
        name: channel.snippet.title,
        scopes: youtubeScopes,
      });
    }
    case "tiktok": {
      const result = await call(
        request,
        tikToken,
        form({ ...common, client_key: credentials.clientId }),
        tiktokToken,
        "TikTok token exchange",
      );
      if (!result.open_id)
        throw new PlatformError("TikTok did not return an account ID.");
      return accountFromToken(result, {
        id: result.open_id,
        scopes: tiktokScopes,
      });
    }
    case "instagram": {
      const short = await call(
        request,
        "https://api.instagram.com/oauth/access_token",
        form({ ...common, client_id: credentials.clientId }),
        instagramShort,
        "Instagram token exchange",
      );
      const url = withQuery("https://graph.instagram.com/access_token", {
        grant_type: "ig_exchange_token",
        client_secret: credentials.clientSecret,
        access_token: short.access_token,
      });
      const result = await call(
        request,
        url,
        {},
        token,
        "Instagram long-lived token exchange",
      );
      const profile = await call(
        request,
        withQuery(`${graph}me`, { fields: "user_id,username" }),
        { headers: bearer(result.access_token) },
        instagramProfile,
        "Instagram account lookup",
      );
      const longLived =
        short.permissions === undefined || result.scope !== undefined
          ? result
          : { ...result, scope: short.permissions };
      return accountFromToken(longLived, {
        id: profile.user_id,
        name: profile.username,
        scopes: instagramScopes,
      });
    }
  }
}

export async function refresh(
  platform: Platform,
  credentials: Credentials,
  account: Account,
  request: typeof fetch = fetch,
): Promise<Account> {
  if (platform === "instagram") {
    const url = withQuery("https://graph.instagram.com/refresh_access_token", {
      grant_type: "ig_refresh_token",
      access_token: account.accessToken,
    });
    const result = await call(
      request,
      url,
      {},
      token,
      "Instagram token refresh",
    );
    return accountFromToken(result, account);
  }
  if (!account.refreshToken)
    throw new PlatformError(
      "Reconnect this account to refresh its access token.",
    );
  const common = {
    grant_type: "refresh_token",
    client_secret: credentials.clientSecret,
    refresh_token: account.refreshToken,
  };
  if (platform === "youtube") {
    const result = await call(
      request,
      googleToken,
      form({ ...common, client_id: credentials.clientId }),
      token,
      "YouTube token refresh",
    );
    return accountFromToken(result, account);
  }
  const result = await call(
    request,
    tikToken,
    form({ ...common, client_key: credentials.clientId }),
    tiktokToken,
    "TikTok token refresh",
  );
  if (result.open_id && result.open_id !== account.id)
    throw new PlatformError("TikTok refresh returned a different account.");
  return accountFromToken(result, account);
}
