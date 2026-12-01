import { hostname } from "node:os";
import { join } from "node:path";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { Writable } from "node:stream";
import { z } from "zod";
import { renderTreatment } from "../render/treatment";
import { capture, detectEncoder, renderArgs } from "../render/video";

const claimResult = z.object({
  job: z
    .object({
      id: z.uuid(),
      token: z.uuid(),
      clipId: z.uuid(),
      version: z.number(),
      treatment: renderTreatment,
    })
    .nullable(),
});

export async function main() {
  const env = Bun.env;
  const workerToken = env.SHUCLIPS_WORKER_TOKEN;
  if (!workerToken) throw new Error("Set SHUCLIPS_WORKER_TOKEN.");
  const root = new URL(env.SHUCLIPS_URL ?? "http://127.0.0.1:7432");
  if (
    root.protocol !== "https:" &&
    !["127.0.0.1", "localhost", "[::1]"].includes(root.hostname)
  ) {
    throw new Error("Use HTTPS for a remote worker connection.");
  }
  const temp = env.SHUCLIPS_WORKER_TMP ?? process.env.TMPDIR ?? "/tmp";
  const encoder = await detectEncoder();
  async function call(
    path: string,
    init: RequestInit = {},
    token?: string,
    timeout = 60_000,
  ) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${workerToken}`);
    if (token) headers.set("X-Lease-Token", token);
    const res = await fetch(new URL(path, root), {
      ...init,
      headers,
      signal: AbortSignal.timeout(timeout),
      redirect: "error",
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`${res.status}: ${err.slice(0, 500)}`);
    }
    return res;
  }
  const json = (body: object) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.once(signal, () => {
      stopping = true;
    });
  while (!stopping) {
    try {
      const { job } = claimResult.parse(
        await (
          await call(
            "/worker/claim",
            json({
              name: env.SHUCLIPS_WORKER_NAME ?? hostname(),
              audioNormalization: true,
              videoFormats: true,
            }),
          )
        ).json(),
      );
      if (!job) {
        await Bun.sleep(3_000);
        continue;
      }
      const route = `/worker/jobs/${job.id}`;
      const dir = await mkdtemp(join(temp, "shuclips-"));
      let healthy = true;
      const tick = setInterval(() => {
        void call(
          `${route}/renew`,
          { method: "POST" },
          job.token,
          15_000,
        ).catch((e: Error) => {
          if (e.message.startsWith("409:")) healthy = false;
        });
      }, 25_000);
      try {
        const original = join(dir, "original.mp4");
        const output = join(dir, "vertical.mp4");
        const response = await call(
          `${route}/original`,
          {},
          job.token,
          30 * 60_000,
        );
        if (!response.body) throw new Error("Original download had no body.");
        await response.body.pipeTo(
          Writable.toWeb(createWriteStream(original, { mode: 0o600 })),
        );
        let used = encoder;
        try {
          await capture(
            renderArgs(original, output, job.treatment, used),
            30 * 60_000,
          );
        } catch (error) {
          if (used !== "h264_videotoolbox" || !healthy) throw error;
          used = "libx264";
          await capture(
            renderArgs(original, output, job.treatment, used),
            30 * 60_000,
          );
        }
        if (healthy) {
          await call(
            `${route}/export`,
            {
              method: "PUT",
              headers: { "X-Encoder": used, "Content-Type": "video/mp4" },
              body: Bun.file(output),
            },
            job.token,
            30 * 60_000,
          );
          console.log(`Rendered ${job.clipId} v${job.version} (${used})`);
        }
      } catch (error) {
        const message = String(error).replaceAll(dir, "<work>").slice(0, 1000);
        if (healthy)
          await call(
            `${route}/fail`,
            json({ error: message }),
            job.token,
          ).catch(() => {});
        console.error(`Render ${job.clipId} v${job.version}: ${message}`);
      } finally {
        clearInterval(tick);
        await rm(dir, { recursive: true, force: true });
      }
    } catch (error) {
      console.error(
        "Worker request:",
        error instanceof Error ? error.message : error,
      );
      await Bun.sleep(5_000);
    }
  }
}

if (import.meta.main) await main();
