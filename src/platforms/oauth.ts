import { z } from "zod";
import { bearer, id, read, remote, requireOk } from "./http";
import { graph } from "./instagram";
import { PlatformError, type Account, type RefreshableAccount } from "./types";

type AppCredentials = { clientId: string; clientSecret: string };
type RefreshableClient = AppCredentials & { platform: "youtube" | "tiktok" };
export type OAuthClient =
  | RefreshableClient
  | (AppCredentials & { platform: "instagram"; configId: string });

const youtubeScopes = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];
const tiktokScopes = ["user.info.basic", "video.publish"];
const instagramScopes = ["instagram_basic", "instagram_content_publish"];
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
const tiktokRefreshError = z.object({
  error: z.union([z.string(), z.object({ code: z.string() })]),
});
const tiktokRefreshResponse = z.union([tiktokToken, tiktokRefreshError]);
const tiktokUser = z.object({
  data: z
    .object({
      user: z.object({
        open_id: id,
        display_name: z.string().optional().catch(undefined),
      }),
    })
    .optional(),
  error: z.object({ code: z.string() }).optional(),
});
const instagramGrant = token.pick({ access_token: true, scope: true }).extend({
  expires_in: lifetime.or(z.literal(0)).optional(),
});
const instagramBusiness = z.object({ client_business_id: id });
const assignedInstagramAccounts = z.object({
  data: z.array(z.object({ id, username: string })),
  paging: z.object({ next: string.optional() }).optional(),
});
const channels = z.object({
  items: z.array(z.object({ id, snippet: z.object({ title: string }) })),
});

export function authorizationUrl(
  client: OAuthClient,
  redirectUri: string,
  state: string,
): string {
  const common = { redirect_uri: redirectUri, response_type: "code", state };
  switch (client.platform) {
    case "youtube":
      return withQuery("https://accounts.google.com/o/oauth2/v2/auth", {
        ...common,
        client_id: client.clientId,
        scope: youtubeScopes.join(" "),
        access_type: "offline",
        prompt: "consent",
      }).href;
    case "tiktok":
      return withQuery("https://www.tiktok.com/v2/auth/authorize/", {
        ...common,
        client_key: client.clientId,
        scope: tiktokScopes.join(","),
      }).href;
    case "instagram":
      return withQuery("https://www.facebook.com/dialog/oauth", {
        ...common,
        client_id: client.clientId,
        config_id: client.configId,
        prompt: "login",
      }).href;
  }
}

function withQuery(base: string, params: Record<string, string>): URL {
  const url = new URL(base);
  url.search = new URLSearchParams(params).toString();
  return url;
}

function form(data: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data),
  };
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

function grantedScopes(
  scope: z.infer<typeof scopesField> | undefined,
  fallback: string[],
) {
  return typeof scope === "string"
    ? scope.split(/[\s,]+/).filter(Boolean)
    : (scope ?? fallback);
}

function accountFromToken(
  result: z.infer<typeof token>,
  previous: Pick<RefreshableAccount, "id" | "name" | "refreshToken" | "scopes">,
): RefreshableAccount {
  const refreshToken = result.refresh_token ?? previous.refreshToken;
  return {
    id: previous.id,
    accessToken: result.access_token,
    expiresAt: Date.now() + result.expires_in * 1000,
    scopes: grantedScopes(result.scope, previous.scopes),
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(previous.name === undefined ? {} : { name: previous.name }),
  };
}

const googleToken = "https://oauth2.googleapis.com/token";
const tikToken = "https://open.tiktokapis.com/v2/oauth/token/";

export async function exchange(
  client: OAuthClient,
  redirectUri: string,
  code: string,
  request: typeof fetch = fetch,
): Promise<Account> {
  const grant = {
    redirect_uri: redirectUri,
    code,
    client_secret: client.clientSecret,
  };
  const common = { ...grant, grant_type: "authorization_code" };
  switch (client.platform) {
    case "youtube": {
      const result = await call(
        request,
        googleToken,
        form({ ...common, client_id: client.clientId }),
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
        form({ ...common, client_key: client.clientId }),
        tiktokToken,
        "TikTok token exchange",
      );
      if (!result.open_id)
        throw new PlatformError("TikTok did not return an account ID.");
      let name: string | undefined;
      let profileOpenId: string | undefined;
      try {
        const profile = await call(
          request,
          withQuery("https://open.tiktokapis.com/v2/user/info/", {
            fields: "open_id,display_name",
          }),
          { headers: bearer(result.access_token) },
          tiktokUser,
          "TikTok account lookup",
        );
        if (profile.error?.code === "ok" && profile.data?.user) {
          profileOpenId = profile.data.user.open_id;
          name = profile.data.user.display_name || undefined;
        }
      } catch {
        // A profile lookup is optional; token exchange still connects the account.
      }
      if (profileOpenId !== undefined && profileOpenId !== result.open_id) {
        throw new PlatformError(
          "TikTok account lookup returned a different account.",
        );
      }
      return accountFromToken(result, {
        id: result.open_id,
        ...(name === undefined ? {} : { name }),
        scopes: tiktokScopes,
      });
    }
    case "instagram": {
      // Meta requires GET for this exchange. Keep the query string out of diagnostics.
      const result = await call(
        request,
        withQuery(`${graph}oauth/access_token`, {
          ...grant,
          client_id: client.clientId,
        }),
        {},
        instagramGrant,
        "Instagram Unified Login token exchange",
      );
      const scopes = grantedScopes(result.scope, []);
      if (
        result.scope !== undefined &&
        !instagramScopes.every((scope) => scopes.includes(scope))
      ) {
        throw new PlatformError(
          "Grant Instagram profile and content publishing permissions in Unified Login.",
        );
      }
      const headers = bearer(result.access_token);
      const expiresAt = result.expires_in
        ? Date.now() + result.expires_in * 1000
        : null;
      const business = await call(
        request,
        withQuery(`${graph}me`, { fields: "client_business_id" }),
        { headers },
        instagramBusiness,
        "Instagram business portfolio lookup",
      );
      const accounts = await call(
        request,
        withQuery(`${graph}me/assigned_instagram_accounts`, {
          fields: "id,username",
          limit: "2",
        }),
        { headers },
        assignedInstagramAccounts,
        "Assigned Instagram accounts lookup",
      );
      const [profile] = accounts.data;
      if (!profile || accounts.data.length !== 1 || accounts.paging?.next)
        throw new PlatformError(
          "Reconnect and share exactly one Instagram professional account.",
        );
      return {
        id: profile.id,
        name: profile.username,
        accessToken: result.access_token,
        expiresAt,
        scopes,
        instagram: {
          appId: client.clientId,
          configId: client.configId,
          businessId: business.client_business_id,
        },
      };
    }
  }
}

export async function refresh(
  client: RefreshableClient,
  account: RefreshableAccount,
  request: typeof fetch = fetch,
): Promise<RefreshableAccount> {
  if (!account.refreshToken)
    throw new PlatformError(
      "Reconnect this account to refresh its access token.",
      "failed",
      undefined,
      client.platform === "tiktok" ? "tiktok_reconnect" : undefined,
    );
  const common = {
    grant_type: "refresh_token",
    client_secret: client.clientSecret,
    refresh_token: account.refreshToken,
  };
  if (client.platform === "youtube") {
    const result = await call(
      request,
      googleToken,
      form({ ...common, client_id: client.clientId }),
      token,
      "YouTube token refresh",
    );
    return accountFromToken(result, account);
  }
  const response = await remote(
    request,
    tikToken,
    form({ ...common, client_key: client.clientId }),
    "TikTok token refresh",
  );
  if ([408, 429].includes(response.status) || response.status >= 500)
    requireOk(response, "TikTok token refresh");
  const result = await read(
    response,
    tiktokRefreshResponse,
    "TikTok token refresh",
  ).catch((error: unknown) => {
    requireOk(response, "TikTok token refresh");
    throw error;
  });
  const refusal = "error" in result ? result : undefined;
  if (
    refusal &&
    (refusal.error === "invalid_grant" ||
      (typeof refusal.error !== "string" &&
        refusal.error.code === "invalid_grant"))
  )
    throw new PlatformError(
      "TikTok refresh was refused.",
      "failed",
      undefined,
      "tiktok_reconnect",
    );
  requireOk(response, "TikTok token refresh");
  if ("error" in result)
    throw new PlatformError(
      "TikTok token refresh: unexpected response.",
      "retry",
    );
  if (result.open_id && result.open_id !== account.id)
    throw new PlatformError("TikTok refresh returned a different account.");
  return accountFromToken(result, account);
}
