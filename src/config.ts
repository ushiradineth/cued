import { resolve } from "node:path";
import { z } from "zod";
import { platforms } from "./db/schema";
import { MiB } from "./media/store";
import type { Platform } from "./platforms/types";
import type { OAuthClient } from "./platforms/oauth";

function origin(name: string, raw: string, local = false) {
  const url = new URL(raw);
  if (
    url.origin === "null" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        local &&
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  ) {
    throw new Error(
      `${name} must be an HTTPS origin (HTTP is allowed on private loopback only).`,
    );
  }
  return url.origin;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const port = (name: string, fallback: number) =>
    z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(env[name] ?? fallback);
  const number = (name: string, fallback: number) =>
    z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(env[name] ?? fallback);
  const token = (name: string) => {
    const value = env[name];
    if (!value || !/^[\x21-\x7e]{32,256}$/.test(value))
      throw new Error(
        `Set ${name} to a unique random token of at least 32 characters.`,
      );
    return value;
  };
  const apiToken = token("CUED_API_TOKEN");
  const workerToken = token("CUED_WORKER_TOKEN");
  if (apiToken === workerToken)
    throw new Error("The worker and API tokens must be different.");
  const key = (name: string) => {
    const value = env[name];
    if (!value || !/^[0-9a-f]{64}$/i.test(value))
      throw new Error(`Set ${name} to 32 random bytes in hex.`);
    return Buffer.from(value, "hex");
  };
  const tokenKey = key("CUED_TOKEN_KEY");
  const publicOrigin = env.CUED_PUBLIC_ORIGIN
    ? origin("CUED_PUBLIC_ORIGIN", env.CUED_PUBLIC_ORIGIN)
    : undefined;
  const mediaKey = publicOrigin ? key("CUED_LINK_KEY") : undefined;
  if (mediaKey?.equals(tokenKey))
    throw new Error("Use separate encryption and link keys.");
  const credentials: Partial<Record<Platform, OAuthClient>> = {};
  for (const platform of platforms) {
    const prefix = `CUED_${platform.toUpperCase()}`;
    const clientId = env[`${prefix}_CLIENT_ID`];
    const clientSecret = env[`${prefix}_CLIENT_SECRET`];
    if (platform === "instagram") {
      const configId = env.CUED_INSTAGRAM_CONFIG_ID?.trim();
      if (clientId && clientSecret && configId)
        credentials.instagram = { platform, clientId, clientSecret, configId };
    } else if (clientId && clientSecret)
      credentials[platform] = { platform, clientId, clientSecret };
    else if (clientId || clientSecret)
      throw new Error(
        `Set both ${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET.`,
      );
  }
  const privatePort = port("CUED_PORT", 7432);
  const appOrigin = origin(
    "CUED_ORIGIN",
    env.CUED_ORIGIN ?? `http://127.0.0.1:${privatePort}`,
    true,
  );
  if (appOrigin === publicOrigin)
    throw new Error(
      "The public media origin must be separate from the private app origin.",
    );
  const timeZone = env.CUED_TIME_ZONE ?? "UTC";
  new Intl.DateTimeFormat("en", { timeZone });
  const data = resolve(env.CUED_DATA ?? "data");
  const ntfy = env.CUED_NTFY_URL ? new URL(env.CUED_NTFY_URL) : undefined;
  if (ntfy && (ntfy.protocol !== "https:" || ntfy.username || ntfy.password))
    throw new Error(
      "CUED_NTFY_URL must be an HTTPS topic URL without credentials.",
    );
  return {
    apiToken,
    workerToken,
    tokenKey,
    appOrigin,
    publicOrigin,
    mediaKey,
    credentials,
    timeZone,
    host: env.CUED_BIND ?? "127.0.0.1",
    publicHost: env.CUED_PUBLIC_BIND ?? "127.0.0.1",
    port: privatePort,
    publicPort: port("CUED_PUBLIC_PORT", 7433),
    database: `${data}/db/shuclips.db`,
    media: `${data}/media`,
    migrations: env.CUED_MIGRATIONS,
    minFree: number("CUED_MIN_FREE_MB", 1024) * MiB,
    maxExport: number("CUED_MAX_EXPORT_MB", 1024) * MiB,
    originalDays: number("CUED_ORIGINAL_DAYS", 7),
    exportDays: number("CUED_EXPORT_DAYS", 30),
    lateMs: number("CUED_LATE_MINUTES", 15) * 60_000,
    dailyCap: number("CUED_DAILY_CAP", 10),
    ntfy,
    ntfyToken: env.CUED_NTFY_TOKEN,
  };
}

export type Config = ReturnType<typeof loadConfig>;
