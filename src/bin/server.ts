import { eq, gte } from "drizzle-orm";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config";
import { openDb } from "../db/client";
import { posts } from "../db/schema";
import { localDate, localToMillis, plusDays } from "../domain/time";
import { AccountVault } from "../jobs/accounts";
import { Publisher, safeMessage } from "../jobs/publisher";
import { purge } from "../jobs/purge";
import { getSetting, setSetting } from "../jobs/settings";
import { MediaStore } from "../media/store";
import { createAdapters } from "../platforms";
import { createApp, createPublicMedia } from "../web/app";

export async function main() {
  const config = loadConfig();
  const legacyDb = join(dirname(config.database), "shuclips.db");
  if ([legacyDb, `${legacyDb}-wal`, `${legacyDb}-shm`].some(existsSync))
    throw new Error(
      "Stop Cued and migrate db/shuclips.db to db/cued.db before starting.",
    );
  const db = openDb(config.database, config.migrations);
  const media = new MediaStore(config.media, config.minFree);
  const vault = new AccountVault(db, config);
  const { app, upload } = createApp(db, config, media, vault);
  async function notify(message: string) {
    if (!config.ntfy) return;
    try {
      const result = await fetch(config.ntfy, {
        method: "POST",
        headers: config.ntfyToken
          ? { Authorization: `Bearer ${config.ntfyToken}` }
          : {},
        body: message,
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!result.ok) console.warn("ntfy could not deliver a notification.");
      await result.body?.cancel();
    } catch {
      console.warn("ntfy could not deliver a notification.");
    }
  }
  const publisher = new Publisher({
    db,
    config,
    media,
    vault,
    adapters: createAdapters(),
    notify: (msg) => {
      void notify(msg);
    },
  });
  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    idleTimeout: 120,
    maxRequestBodySize: config.maxExport + 1024,
    fetch: app.fetch,
  });
  const publicMedia = config.publicOrigin
    ? Bun.serve({
        hostname: config.publicHost,
        port: config.publicPort,
        idleTimeout: 120,
        maxRequestBodySize: 0,
        fetch: createPublicMedia(db, config, media),
      })
    : null;
  console.log(
    `Private listener on ${config.host}:${config.port}; calendar: ${config.timeZone}`,
  );
  if (publicMedia)
    console.log(
      `Signed media listener on ${config.publicHost}:${config.publicPort} (enable in System).`,
    );
  const active = new Set<Promise<unknown>>();
  const tick = setInterval(() => {
    for (let n = active.size; n < 3; n++) {
      const task = publisher
        .one()
        .catch((error) => console.error(safeMessage(error)))
        .finally(() => active.delete(task));
      active.add(task);
    }
  }, 1000);
  let maintaining = false;
  const maintain = async () => {
    if (maintaining) return;
    maintaining = true;
    try {
      await upload.prune();
      purge(db, media, config, false);
      const zone = config.timeZone;
      const today = localDate(Date.now(), zone);
      if (config.ntfy && getSetting(db, "summary") !== today) {
        const since = localToMillis(`${plusDays(today, -1)}T00:00`, zone);
        const affected = db
          .select({ status: posts.status })
          .from(posts)
          .where(gte(posts.updatedAt, since))
          .all();
        const count = (status: string) =>
          affected.filter((p) => p.status === status).length;
        await notify(
          `${count("published")} published; ${count("failed")} failed; ${count("needs_check")} need verification.`,
        );
        setSetting(db, "summary", today);
      }
    } catch (error) {
      console.error(safeMessage(error));
    } finally {
      maintaining = false;
    }
  };
  const sweep = setInterval(() => {
    void maintain();
  }, 60 * 60_000);
  void maintain();
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(tick);
    clearInterval(sweep);
    await Promise.allSettled([
      server.stop(true),
      publicMedia?.stop(true),
      ...active,
    ]);
    db.$client.close();
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      void stop();
    });
}

if (import.meta.main) await main();
