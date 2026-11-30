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
  const apiToken = token("SHUCLIPS_API_TOKEN");
  const workerToken = token("SHUCLIPS_WORKER_TOKEN");
  if (apiToken === workerToken)
    throw new Error("The worker and API tokens must be different.");
  const key = (name: string) => {
    const value = env[name];
    if (!value || !/^[0-9a-f]{64}$/i.test(value))
      throw new Error(`Set ${name} to 32 random bytes in hex.`);
    return Buffer.from(value, "hex");
  };
  const tokenKey = key("SHUCLIPS_TOKEN_KEY");
  const publicOrigin = env.SHUCLIPS_PUBLIC_ORIGIN
    ? origin("SHUCLIPS_PUBLIC_ORIGIN", env.SHUCLIPS_PUBLIC_ORIGIN)
    : undefined;
  const mediaKey = publicOrigin ? key("SHUCLIPS_LINK_KEY") : undefined;
  if (mediaKey?.equals(tokenKey))
    throw new Error("Use separate encryption and link keys.");
  const credentials: Partial<Record<Platform, OAuthClient>> = {};
  for (const platform of platforms) {
    const prefix = `SHUCLIPS_${platform.toUpperCase()}`;
    const clientId = env[`${prefix}_CLIENT_ID`];
    const clientSecret = env[`${prefix}_CLIENT_SECRET`];
    if (platform === "instagram") {
      const configId = env.SHUCLIPS_INSTAGRAM_CONFIG_ID?.trim();
      if (clientId && clientSecret && configId)
        credentials.instagram = { platform, clientId, clientSecret, configId };
    } else if (clientId && clientSecret)
      credentials[platform] = { platform, clientId, clientSecret };
    else if (clientId || clientSecret)
      throw new Error(
        `Set both ${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET.`,
      );
  }
  const privatePort = port("SHUCLIPS_PORT", 7432);
  const appOrigin = origin(
    "SHUCLIPS_ORIGIN",
    env.SHUCLIPS_ORIGIN ?? `http://127.0.0.1:${privatePort}`,
    true,
  );
  if (appOrigin === publicOrigin)
    throw new Error(
      "The public media origin must be separate from the private app origin.",
    );
  const timeZone = env.SHUCLIPS_TIME_ZONE ?? "UTC";
  new Intl.DateTimeFormat("en", { timeZone });
  const data = resolve(env.SHUCLIPS_DATA ?? "data");
  const ntfy = env.SHUCLIPS_NTFY_URL
    ? new URL(env.SHUCLIPS_NTFY_URL)
    : undefined;
  if (ntfy && (ntfy.protocol !== "https:" || ntfy.username || ntfy.password))
    throw new Error(
      "SHUCLIPS_NTFY_URL must be an HTTPS topic URL without credentials.",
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
    host: env.SHUCLIPS_BIND ?? "127.0.0.1",
    publicHost: env.SHUCLIPS_PUBLIC_BIND ?? "127.0.0.1",
    port: privatePort,
    publicPort: port("SHUCLIPS_PUBLIC_PORT", 7433),
    database: `${data}/db/shuclips.db`,
    media: `${data}/media`,
    migrations: env.SHUCLIPS_MIGRATIONS,
    minFree: number("SHUCLIPS_MIN_FREE_MB", 1024) * MiB,
    maxExport: number("SHUCLIPS_MAX_EXPORT_MB", 1024) * MiB,
    originalDays: number("SHUCLIPS_ORIGINAL_DAYS", 7),
    exportDays: number("SHUCLIPS_EXPORT_DAYS", 30),
    lateMs: number("SHUCLIPS_LATE_MINUTES", 15) * 60_000,
    dailyCap: number("SHUCLIPS_DAILY_CAP", 10),
    ntfy,
    ntfyToken: env.SHUCLIPS_NTFY_TOKEN,
  };
}

export type Config = ReturnType<typeof loadConfig>;
