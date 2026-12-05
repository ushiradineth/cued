import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { addClip, getClip } from "../src/domain/clips";
import { getPost } from "../src/domain/posts";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

test("the private libraries create presets while clips only apply them", async () => {
  const data = await mkdtemp(join(tmpdir(), "shuclips-library-"));
  const db = openDb(":memory:");
  const config = loadConfig({
    SHUCLIPS_DATA: data,
    SHUCLIPS_API_TOKEN: "a".repeat(32),
    SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
    SHUCLIPS_TOKEN_KEY: "11".repeat(32),
  });
  const media = new MediaStore(data, 0);
  const { app } = createApp(db, config, media);
  const headers = { Authorization: `Bearer ${config.apiToken}` };
  try {
    for (const path of ["/templates", "/formats"]) {
      const anonymous = await app.request(path);
      expect(anonymous.status).toBe(303);
      expect(anonymous.headers.get("location")).toBe(
        `/signin?returnTo=${encodeURIComponent(path)}`,
      );
      expect((await app.request(path, { headers })).status).toBe(200);
    }
    const save = await app.request("/ui/templates", {
      method: "POST",
      headers,
      body: new URLSearchParams({
        action: "save",
        name: "Ranked clips",
        caption: "The final round",
        hashtags: "ranked",
        "youtube.text": "shared",
        "youtube.privacy": "unlisted",
      }),
    });
    expect(save.status).toBe(303);
    const savedPage = await app.request(save.headers.get("location")!, {
      headers,
    });
    expect(savedPage.status).toBe(200);
    expect(await savedPage.text()).toContain("The final round");

    const id = crypto.randomUUID();
    addClip(
      db,
      {
        id,
        sha256: id,
        originalName: "Reference.mp4",
        duration: 6,
        width: 1920,
        height: 1080,
        fps: 60,
        createdAt: Date.now(),
      },
      Date.now(),
    );
    await Bun.write(media.original(id), "fixture");
    const formatPage = await app.request(`/formats?clip=${id}`, { headers });
    expect(formatPage.status).toBe(200);
    expect(await formatPage.text()).toContain("Reference.mp4");
    const clipPage = await app.request(`/clips/${id}`, { headers });
    const clipHtml = await clipPage.text();
    expect(clipPage.status).toBe(200);
    expect(clipHtml).toContain("Ranked clips");
    expect(clipHtml).toContain(`/templates?clip=${id}`);
    expect(clipHtml).toContain(`/formats?clip=${id}`);
    expect(clipHtml).not.toContain("Save as format");
    expect(clipHtml).not.toContain("Delete template");
    expect(getClip(db, id).sharedCaption).toBe("");
    expect(
      (
        await app.request(`/ui/clips/${id}/draft`, {
          method: "POST",
          headers,
          body: new URLSearchParams({
            action: "apply_template",
            template: "Ranked clips",
          }),
        })
      ).status,
    ).toBe(303);
    expect(getClip(db, id).sharedCaption).toBe("The final round");
    expect(getClip(db, id).sharedHashtags).toBe("#ranked");
    expect(getPost(db, id, "youtube").title).toBe("The final round");
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});
