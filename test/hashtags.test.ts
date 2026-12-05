import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { posts } from "../src/db/schema";
import { addClip, currentRender, getClip } from "../src/domain/clips";
import { getPost } from "../src/domain/posts";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

test("shared caption and hashtags compose per platform without rewriting a queued post", async () => {
  const data = await mkdtemp(join(tmpdir(), "shuclips-hashtags-"));
  const db = openDb(":memory:");
  try {
    const config = loadConfig({
      SHUCLIPS_DATA: data,
      SHUCLIPS_API_TOKEN: "a".repeat(32),
      SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
      SHUCLIPS_TOKEN_KEY: "11".repeat(32),
    });
    const { app } = createApp(db, config, new MediaStore(data, 0));
    const id = crypto.randomUUID();
    addClip(
      db,
      {
        id,
        sha256: id,
        originalName: "Round.mp4",
        width: 1920,
        height: 1080,
        duration: 6,
        fps: 30,
        createdAt: 1,
      },
      1,
    );
    const form = (path: string, fields: Record<string, string>) =>
      app.request(path, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiToken}` },
        body: new URLSearchParams(fields),
      });
    const caption = "Final fight\nRound won";
    const hashtags = "ranked #overwatch";
    const draft = `/ui/clips/${id}/draft`;
    expect(
      (
        await form(draft, {
          action: "save_shared",
          sharedCaption: caption,
          sharedHashtags: hashtags,
        })
      ).status,
    ).toBe(303);
    expect(getPost(db, id, "youtube")).toMatchObject({
      title: "Final fight Round won",
      caption: "#ranked #overwatch",
    });
    expect(getPost(db, id, "tiktok")).toMatchObject({
      title: "",
      caption: `${caption}\n\n#ranked #overwatch`,
    });
    expect(getPost(db, id, "instagram").caption).toBe(
      `${caption}\n\n#ranked #overwatch`,
    );
    const badTags = await form(draft, {
      action: "save_shared",
      sharedCaption: "Unfinished edit",
      sharedHashtags: "#bad-tag",
    });
    expect(badTags.status).toBe(400);
    expect(await badTags.text()).toContain("Unfinished edit");
    expect(getClip(db, id).sharedCaption).toBe(caption);

    const before = getPost(db, id, "instagram");
    db.update(posts)
      .set({
        status: "queued",
        renderId: currentRender(db, getClip(db, id))!.id,
      })
      .where(eq(posts.id, before.id))
      .run();
    const queued = getPost(db, id, "instagram");
    expect(
      (
        await form(draft, {
          action: "save_shared",
          sharedCaption: "New caption",
          sharedHashtags: "",
        })
      ).status,
    ).toBe(303);
    expect(getPost(db, id, "youtube")).toMatchObject({
      title: "New caption",
      caption: "",
    });
    expect(getPost(db, id, "tiktok").caption).toBe("New caption");
    expect(getPost(db, id, "instagram")).toEqual(queued);

    expect(
      (
        await form(draft, {
          action: "save_shared",
          sharedCaption: "",
          sharedHashtags: "#onlytags",
        })
      ).status,
    ).toBe(303);
    expect(getPost(db, id, "tiktok").caption).toBe("#onlytags");
    expect(getPost(db, id, "youtube")).toMatchObject({
      title: "",
      caption: "#onlytags",
    });
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});
