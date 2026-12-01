import { eq } from "drizzle-orm";
import { existsSync, statSync } from "node:fs";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { attempts, jobs, posts } from "../db/schema";
import { getClip, readyRender } from "../domain/clips";
import { Problem } from "../domain/errors";
import { optionsSchema } from "../domain/post-settings";
import { signedPath } from "../media/links";
import type { MediaStore } from "../media/store";
import type { Adapter, Delivery, Outcome, Platform } from "../platforms/types";
import { PlatformError } from "../platforms/types";
import type { AccountVault } from "./accounts";
import { claim, leased, PUBLISH_LEASE_MS, renew } from "./leases";
import { getSetting } from "./settings";

const POLL_MS = 15_000;
const PROCESSING_MS = 2 * 60 * 60_000;

export type PublisherDeps = {
  db: Db;
  config: Config;
  media: MediaStore;
  vault: Pick<AccountVault, "live">;
  adapters: Record<Platform, Adapter>;
  notify?: (text: string) => void;
  clock?: () => number;
};

export function linksActive(db: Db, config: Config) {
  return (
    !!config.publicOrigin &&
    !!config.mediaKey &&
    getSetting(db, "links") === "on"
  );
}

export function safeMessage(error: unknown, secrets: string[] = []) {
  let text = error instanceof Error ? error.message : "Unexpected error.";
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, "[redacted]");
  return text
    .replace(/https?:\/\/[^\s"'\])]+/gi, (url) => {
      try {
        const parsed = new URL(url);
        return parsed.search || parsed.pathname.includes("/m/")
          ? `${parsed.origin}/[redacted]`
          : url;
      } catch {
        return "[redacted]";
      }
    })
    .slice(0, 2000);
}

export class Publisher {
  private owner = crypto.randomUUID();
  private clock: () => number;
  constructor(private deps: PublisherDeps) {
    this.clock = deps.clock ?? Date.now;
  }

  async one() {
    const { db, config, media, vault, adapters, notify } = this.deps;
    const now = this.clock();
    if (getSetting(db, "paused") === "on") return false;
    const job = claim(db, "publish", this.owner, now, PUBLISH_LEASE_MS);
    if (!job) return false;
    const token = job.leaseToken!;
    const post = db.select().from(posts).where(eq(posts.id, job.refId)).get();
    if (!post || !["queued", "uploading", "processing"].includes(post.status)) {
      db.delete(jobs).where(eq(jobs.id, job.id)).run();
      return true;
    }
    const checking = post.status === "processing";
    const processingSince = post.processingSince ?? now;
    let ref = post.remoteRef;
    let settled = false;
    let secrets: string[] = [];
    const saveRef = (next: string) => {
      db.transaction(
        (tx) => {
          leased(tx, job.id, "publish", token, this.clock());
          tx.update(posts)
            .set({ remoteRef: next || null, updatedAt: this.clock() })
            .where(eq(posts.id, post.id))
            .run();
        },
        { behavior: "immediate" },
      );
      ref = next || null;
    };
    const finish = (
      options: Pick<
        typeof posts.$inferInsert,
        "status" | "error" | "note" | "url" | "publishedAt" | "processingSince"
      >,
      delay?: number,
    ) => {
      const at = this.clock();
      db.transaction(
        (tx) => {
          leased(tx, job.id, "publish", token, at);
          tx.update(posts)
            .set({ ...options, updatedAt: at })
            .where(eq(posts.id, post.id))
            .run();
          if (options.error || options.note)
            tx.insert(attempts)
              .values({
                postId: post.id,
                at,
                message: (options.error ?? options.note)!,
              })
              .run();
          if (delay !== undefined) {
            tx.update(jobs)
              .set({
                notBefore: at + delay,
                leaseOwner: null,
                leaseToken: null,
                leaseUntil: null,
              })
              .where(eq(jobs.id, job.id))
              .run();
          } else {
            tx.delete(jobs).where(eq(jobs.id, job.id)).run();
          }
        },
        { behavior: "immediate" },
      );
      settled = true;
      if (
        options.status &&
        ["failed", "needs_check", "manual"].includes(options.status)
      )
        notify?.(`${post.platform} ${options.status}: ${post.clipId}`);
    };
    if (
      post.status === "queued" &&
      post.attempts === 0 &&
      !ref &&
      post.scheduledAt !== null &&
      now - post.scheduledAt > config.lateMs
    ) {
      finish({
        status: "failed",
        error: "Missed the scheduled slot. Retry when you want it sent.",
      });
      return true;
    }
    if (checking && now - processingSince >= PROCESSING_MS) {
      finish({
        status: "needs_check",
        error:
          "The platform did not confirm the post within two hours. Check the account before retrying.",
      });
      return true;
    }
    const count = post.attempts + (checking ? 0 : 1);
    if (!checking)
      db.update(posts)
        .set({ status: "uploading", attempts: count, updatedAt: now })
        .where(eq(posts.id, post.id))
        .run();
    const heartbeat = setInterval(() => {
      try {
        renew(db, job.id, "publish", token, this.clock(), PUBLISH_LEASE_MS);
      } catch {
        clearInterval(heartbeat);
      }
    }, 30_000);
    try {
      const render = readyRender(db, post.renderId ?? "");
      const clip = getClip(db, render.clipId);
      const path = media.exportPath(clip.id, render.version);
      if (!existsSync(path) || statSync(path).size !== render.size)
        throw new Problem(
          "The approved export is missing or has changed.",
          409,
        );
      const account = await vault.live(post.platform);
      secrets = [account.accessToken, account.refreshToken ?? ""];
      if (account.id !== post.accountId)
        throw new Problem(
          "The connected account changed. Verify the intended account before proceeding.",
          409,
        );
      const options = optionsSchema.parse(JSON.parse(post.options));
      const delivery: Delivery = {
        title: post.title,
        caption: post.caption,
        options,
        path,
        size: render.size!,
        duration: clip.duration,
        account,
        ref,
        saveRef,
        mediaUrl: () => {
          if (!linksActive(db, config))
            throw new Problem("Public export links are disabled.", 409);
          return `${config.publicOrigin}${signedPath(config.mediaKey!, render.id, this.clock())}`;
        },
      };
      const adapter = adapters[post.platform];
      const result: Outcome = await (checking
        ? adapter.check(delivery)
        : adapter.send(delivery));
      if (result.ref !== undefined) saveRef(result.ref);
      const note = result.note
        ? safeMessage(new Error(result.note), secrets)
        : null;
      if (result.state === "processing")
        finish(
          { status: "processing", error: null, note, processingSince },
          result.delayMs ?? POLL_MS,
        );
      else
        finish({
          status: result.state,
          error: null,
          note,
          url: result.url,
          publishedAt: result.state === "published" ? this.clock() : null,
        });
    } catch (error) {
      if (settled) return true;
      // If the lease went away, the next owner will reconcile the persisted remote reference.
      try {
        leased(db, job.id, "publish", token, this.clock());
      } catch {
        return true;
      }
      const message = safeMessage(error, secrets);
      const retryable =
        error instanceof PlatformError && error.disposition === "retry";
      if (retryable && (checking || count < 5)) {
        finish(
          {
            status: checking ? "processing" : "queued",
            error: message,
            processingSince: checking ? processingSince : post.processingSince,
          },
          Math.max(
            POLL_MS,
            error.delayMs ??
              (checking ? 30_000 : 60_000 * 2 ** Math.max(0, count - 1)),
          ),
        );
      } else {
        const ambiguous =
          (error instanceof PlatformError &&
            error.disposition === "needs_check") ||
          !!ref?.startsWith("pending:") ||
          (!retryable && !!ref && !(error instanceof PlatformError));
        finish({
          status: ambiguous ? "needs_check" : "failed",
          error: message,
        });
      }
    } finally {
      clearInterval(heartbeat);
    }
    return true;
  }
}
