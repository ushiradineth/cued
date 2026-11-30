import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { clips, posts, renders } from "../src/db/schema";
import { addClip, currentRender, getClip } from "../src/domain/clips";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

test("Queue shows real publish times, filters problems, and keeps row actions independent of selection", async () => {
  const data = await mkdtemp(join(tmpdir(), "shuclips-queue-"));
  const config = loadConfig({
    SHUCLIPS_DATA: data,
    SHUCLIPS_API_TOKEN: "a".repeat(32),
    SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
    SHUCLIPS_TOKEN_KEY: "11".repeat(32),
    SHUCLIPS_TIME_ZONE: "Asia/Dubai",
  });
  const db = openDb(":memory:");
  try {
    const { app } = createApp(db, config, new MediaStore(data, 0));
    const ready = "10000000-0000-4000-8000-000000000000";
    const failed = "20000000-0000-4000-8000-000000000000";
    const now = Date.parse("2026-12-01T10:00:00Z");
    for (const [id, originalName] of [
      [ready, "clutch.mp4"],
      [failed, "retake.mp4"],
    ])
      addClip(
        db,
        {
          id,
          originalName,
          sha256: id,
          duration: 47,
          width: 1920,
          height: 1080,
          fps: 60,
          createdAt: now,
        },
        now,
      );
    db.update(renders)
      .set({ status: "ready" })
      .where(eq(renders.clipId, ready))
      .run();
    db.update(renders)
      .set({ status: "failed" })
      .where(eq(renders.clipId, failed))
      .run();
    const [earlier, later] = db
      .select()
      .from(posts)
      .where(eq(posts.clipId, ready))
      .all();
    db.update(posts)
      .set({
        status: "queued",
        scheduledAt: Date.parse("2026-12-02T14:00:00Z"),
      })
      .where(eq(posts.id, earlier.id))
      .run();
    db.update(posts)
      .set({ status: "cancelled", scheduledAt: now })
      .where(eq(posts.id, later.id))
      .run();
    const headers = { Authorization: `Bearer ${config.apiToken}` };
    const page = async (query = "") =>
      (await app.request(`/${query}`, { headers })).text();

    const all = await page();
    expect(all).toContain("Next post");
    expect(all).toContain("02 Dec 18:00");
    expect(all).not.toContain("01 Dec 14:00");
    expect(all).toContain(`href="/clips/${ready}"`);
    const problems = await page("?stage=problems");
    expect(problems).toContain("retake.mp4");
    expect(problems).not.toContain("clutch.mp4");
    const sorted = await page("?sort=desc");
    expect(sorted.indexOf("retake.mp4")).toBeLessThan(
      sorted.indexOf("clutch.mp4"),
    );

    const response = await app.request("/ui/queue", {
      method: "POST",
      headers,
      body: new URLSearchParams({
        action: "approve",
        id: ready,
        stage: "scheduled",
        sort: "desc",
      }),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(
      "/?stage=scheduled&sort=desc",
    );
    expect(getClip(db, ready).approvedVersion).toBe(1);
    expect(getClip(db, failed).approvedVersion).toBeNull();

    db.update(clips).set({ version: 2 }).where(eq(clips.id, failed)).run();
    const render = await app.request("/ui/queue", {
      method: "POST",
      headers,
      body: new URLSearchParams({ action: "render_treated", stage: "treated" }),
    });
    expect(render.status).toBe(303);
    expect(currentRender(db, getClip(db, failed))?.status).toBe("queued");
    expect(currentRender(db, getClip(db, ready))?.status).toBe("ready");
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});
