import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { renders } from "../src/db/schema";
import {
  addClip,
  currentRender,
  getClip,
  setReview,
} from "../src/domain/clips";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

test("the editor snapshots audio per version and only a capable worker claims normalized jobs", async () => {
  const data = await mkdtemp(join(tmpdir(), "shuclips-treatment-"));
  const db = openDb(":memory:");
  const config = loadConfig({
    SHUCLIPS_DATA: data,
    SHUCLIPS_API_TOKEN: "a".repeat(32),
    SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
    SHUCLIPS_TOKEN_KEY: "11".repeat(32),
  });
  const { app } = createApp(db, config, new MediaStore(data, 0));
  const now = Date.now() - 1000;
  const ingest = (at: number, normalizeAudio?: boolean) => {
    const id = crypto.randomUUID();
    addClip(
      db,
      {
        id,
        sha256: id,
        originalName: "source.mp4",
        width: 1920,
        height: 1080,
        fps: 60,
        duration: 9,
        createdAt: at,
        normalizeAudio,
      },
      at,
    );
    return id;
  };
  const claimResponse = z.object({
    job: z
      .object({
        clipId: z.uuid(),
        version: z.number(),
        treatment: z.object({ normalizeAudio: z.boolean() }),
      })
      .nullable(),
  });
  const claim = async (name: string, audioNormalization?: boolean) => {
    const res = await app.request("/worker/claim", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.workerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name, audioNormalization }),
    });
    expect(res.status).toBe(200);
    return claimResponse.parse(await res.json()).job;
  };
  try {
    const id = ingest(now);
    const legacy = ingest(now + 1, false);
    expect(await claim("old-worker")).toMatchObject({
      clipId: legacy,
      treatment: { normalizeAudio: false },
    });
    expect(await claim("another-old-worker")).toBeNull();
    expect(await claim("new-worker", true)).toMatchObject({
      clipId: id,
      version: 1,
      treatment: { normalizeAudio: true },
    });

    const v1 = currentRender(db, getClip(db, id))!;
    db.update(renders)
      .set({ status: "ready", size: 321 })
      .where(eq(renders.id, v1.id))
      .run();
    setReview(db, id, true);
    const post = (fields: Record<string, string>) =>
      app.request(`/ui/clips/${id}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiToken}` },
        body: new URLSearchParams({
          action: "treat",
          preset: "blur_fit",
          cropX: "0.5",
          ...fields,
        }),
      });
    expect((await post({})).status).toBe(303); // older forms omit the audio setting
    expect(getClip(db, id)).toMatchObject({
      version: 1,
      approvedVersion: 1,
      normalizeAudio: true,
    });
    expect((await post({ audioSetting: "1" })).status).toBe(303);
    expect(getClip(db, id)).toMatchObject({
      version: 2,
      approvedVersion: null,
      normalizeAudio: false,
    });
    expect(
      db.select().from(renders).where(eq(renders.id, v1.id)).get(),
    ).toMatchObject({ version: 1, status: "ready", normalizeAudio: true });
    expect(await claim("old-worker")).toMatchObject({
      clipId: id,
      version: 2,
      treatment: { normalizeAudio: false },
    });
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});
