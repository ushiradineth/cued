import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { accounts, oauthStates } from "../db/schema";
import { Problem } from "../domain/errors";
import { authorizationUrl, exchange, refresh } from "../platforms/oauth";
import type { Account, Platform } from "../platforms/types";

const identity = z.object({
  id: z.string().min(1),
  accessToken: z.string().min(1),
  scopes: z.array(z.string()),
  name: z.string().optional(),
});
const timestamp = z.number().finite();
const accountSchema = z.union([
  identity.extend({
    refreshToken: z.string().optional(),
    expiresAt: timestamp,
    instagram: z.undefined().optional(),
  }),
  identity.extend({
    expiresAt: timestamp.nullable(),
    instagram: z.object({
      appId: z.string().min(1),
      configId: z.string().min(1),
      businessId: z.string().min(1),
    }),
  }),
]);

export function instagramGrantExpired(account: Account | null) {
  return (
    !!account?.instagram &&
    account.expiresAt !== null &&
    account.expiresAt <= Date.now()
  );
}

export class AccountVault {
  private refreshes = new Map<Platform, Promise<Account>>();
  constructor(
    private db: Db,
    private config: Config,
    private request: typeof fetch = fetch,
  ) {}

  store(platform: Platform, account: Account) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.config.tokenKey, nonce);
    cipher.setAAD(Buffer.from(platform));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(account), "utf8"),
      cipher.final(),
    ]);
    const sealed = Buffer.concat([
      nonce,
      cipher.getAuthTag(),
      encrypted,
    ]).toString("base64url");
    this.db
      .insert(accounts)
      .values({ platform, sealed })
      .onConflictDoUpdate({ target: accounts.platform, set: { sealed } })
      .run();
  }

  get(platform: Platform): Account | null {
    const row = this.db
      .select()
      .from(accounts)
      .where(eq(accounts.platform, platform))
      .get();
    if (!row) return null;
    const bytes = Buffer.from(row.sealed, "base64url");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      this.config.tokenKey,
      bytes.subarray(0, 12),
    );
    cipher.setAAD(Buffer.from(platform));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const account = accountSchema.parse(
      JSON.parse(
        Buffer.concat([
          cipher.update(bytes.subarray(28)),
          cipher.final(),
        ]).toString(),
      ),
    );
    if (platform !== "instagram") return account.instagram ? null : account;
    const client = this.config.credentials.instagram;
    // An Instagram Login token or a grant for a previous app configuration cannot use Unified Login.
    return client?.platform === "instagram" &&
      account.instagram?.appId === client.clientId &&
      account.instagram.configId === client.configId
      ? account
      : null;
  }

  private credentials(platform: Platform) {
    const credentials = this.config.credentials[platform];
    if (!credentials && platform === "instagram")
      throw new Problem(
        "Configure the Meta app ID, app secret and Unified Login configuration ID first.",
        409,
      );
    if (!credentials)
      throw new Problem(`Configure the ${platform} developer app first.`, 409);
    return credentials;
  }

  private callback(platform: Platform) {
    return `${this.config.appOrigin}/oauth/${platform}/callback`;
  }

  start(platform: Platform) {
    const credentials = this.credentials(platform);
    const now = Date.now();
    const token = randomBytes(32).toString("base64url");
    this.db.delete(oauthStates).where(lte(oauthStates.expiresAt, now)).run();
    this.db
      .insert(oauthStates)
      .values({ platform, token, expiresAt: now + 10 * 60_000 })
      .run();
    return authorizationUrl(credentials, this.callback(platform), token);
  }

  async finish(platform: Platform, state: string, code?: string) {
    const used = this.db
      .delete(oauthStates)
      .where(
        and(
          eq(oauthStates.platform, platform),
          eq(oauthStates.token, state),
          gt(oauthStates.expiresAt, Date.now()),
        ),
      )
      .returning({ token: oauthStates.token })
      .get();
    if (!used)
      throw new Problem(
        "Sign-in state expired or was already used. Connect again.",
        403,
      );
    if (code === undefined)
      throw new Problem("The platform did not authorize the connection.");
    const credentials = this.credentials(platform);
    const connected = await exchange(
      credentials,
      this.callback(platform),
      code,
      this.request,
    );
    if (!connected.instagram && !connected.refreshToken) {
      const previous = this.get(platform);
      if (previous?.id === connected.id)
        connected.refreshToken = previous.refreshToken;
    }
    this.store(platform, connected);
  }

  async live(platform: Platform) {
    const account = this.get(platform);
    if (!account) throw new Problem(`Connect ${platform} first.`, 409);
    if (account.instagram) {
      if (instagramGrantExpired(account))
        throw new Problem(
          "Instagram access expired. Reconnect Instagram in System.",
          409,
        );
      return account;
    }
    const creds = this.credentials(platform);
    if (creds.platform === "instagram")
      throw new Problem("Reconnect Instagram in System.", 409);
    if (account.expiresAt - Date.now() > 120_000) return account;
    const inFlight = this.refreshes.get(platform);
    if (inFlight) return inFlight;
    const rotating = refresh(creds, account, this.request)
      .then((next) => {
        const current = this.get(platform);
        if (current && current.accessToken !== account.accessToken)
          return current;
        this.store(platform, next);
        return next;
      })
      .finally(() => this.refreshes.delete(platform));
    this.refreshes.set(platform, rotating);
    return rotating;
  }
}
