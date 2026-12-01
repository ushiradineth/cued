import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { posts, renders } from "../src/db/schema";
import { addClip, getClip, setReview } from "../src/domain/clips";
import { getPost, tiktokConsentProof } from "../src/domain/posts";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

test("a full post template copies text and reusable options but never carries TikTok approval or overwrites a pinned post", async () => {
  const data = await mkdtemp(join(tmpdir(), "shuclips-post-templates-"));
  const config = loadConfig({
    SHUCLIPS_DATA: data,
    SHUCLIPS_API_TOKEN: "a".repeat(32),
    SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
    SHUCLIPS_TOKEN_KEY: "11".repeat(32),
  });
  const db = openDb(":memory:");
  const { app } = createApp(db, config, new MediaStore(data, 0));
  const headers = { Authorization: `Bearer ${config.apiToken}` };
  const ingest = () => {
    const id = crypto.randomUUID();
    addClip(
      db,
      {
        id,
        sha256: id,
        originalName: "fixture.mp4",
        duration: 8,
        width: 1920,
        height: 1080,
        fps: 60,
        createdAt: Date.now(),
      },
      Date.now(),
    );
    return id;
  };
  const json = (path: string, body: object) =>
    app.request(path, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const form = (path: string, body: Record<string, string>) =>
    app.request(path, {
      method: "POST",
      headers,
      body: new URLSearchParams(body),
    });
  try {
    const source = ingest(),
      target = ingest(),
      another = ingest();
    const library = "/ui/templates";
    const preferences = {
      privacy: "PUBLIC_TO_EVERYONE",
      comments: true,
      duet: false,
      stitch: true,
    };
    const template = {
      name: "Ranked",
      caption: "Last round #mytag",
      clip: source,
      "youtube.include": "on",
      "youtube.title": "The final round",
      "youtube.override": "on",
      "youtube.caption": "Long description",
      "youtube.privacy": "unlisted",
      "youtube.madeForKids": "on",
      "instagram.include": "on",
      "instagram.override": "on",
      "instagram.caption": "",
      "tiktok.include": "on",
      "tiktok.title": "Fallback",
      "tiktok.privacy": preferences.privacy,
      "tiktok.comments": "on",
      "tiktok.stitch": "on",
    };
    expect(
      (
        await form(library, {
          action: "save",
          ...template,
          "tiktok.consent": "on",
        })
      ).status,
    ).toBe(303);
    expect(getClip(db, source).sharedCaption).toBe("");
    expect(getPost(db, source, "youtube").title).toBe("");
    expect((await form(library, { action: "save", ...template })).status).toBe(
      409,
    );

    const targetRender = db
      .select()
      .from(renders)
      .where(eq(renders.clipId, target))
      .get()!;
    db.update(renders)
      .set({ status: "ready", size: 3000 })
      .where(eq(renders.id, targetRender.id))
      .run();
    setReview(db, target, true);
    db.update(posts)
      .set({
        status: "queued",
        renderId: targetRender.id,
        title: "Do not change",
        options: '{"shareToFeed":true}',
        caption: "pinned",
      })
      .where(eq(posts.id, getPost(db, target, "instagram").id))
      .run();
    db.update(posts)
      .set({
        options: JSON.stringify({ ...preferences, consent: true }),
        caption: template.caption,
      })
      .where(eq(posts.id, getPost(db, target, "tiktok").id))
      .run();
    const pinned = getPost(db, target, "instagram");
    const previouslyReviewed = getPost(db, target, "tiktok");
    const apply = (clip: string, name = template.name) =>
      form(`/ui/clips/${clip}/draft`, {
        action: "apply_template",
        template: name,
      });
    expect((await apply(target)).status).toBe(303);
    expect(getClip(db, target)).toMatchObject({
      sharedCaption: template.caption,
      approvedVersion: 1,
      normalizeAudio: true,
    });
    expect(getPost(db, target, "instagram")).toEqual(pinned);
    expect(
      await (
        await app.request(`/templates?clip=${target}`, { headers })
      ).text(),
    ).not.toContain("Do not change");
    const youtube = getPost(db, target, "youtube"),
      tiktok = getPost(db, target, "tiktok");
    expect(youtube).toMatchObject({
      title: "The final round",
      caption: "Long description",
      captionOverride: true,
    });
    expect(JSON.parse(youtube.options)).toEqual({
      privacy: "unlisted",
      madeForKids: true,
    });
    expect(tiktok).toMatchObject({
      caption: template.caption,
      captionOverride: false,
      title: "Fallback",
      tiktokPreferences: preferences,
    });
    expect(JSON.parse(tiktok.options)).toEqual({});
    const unable = await json("/api/action", {
      action: "publish",
      ids: [target],
      platforms: ["tiktok"],
    });
    expect(unable.status).toBe(400);
    expect(await unable.text()).toContain(
      "Choose TikTok visibility and explicitly consent",
    );
    const stale = await form(`/ui/clips/${target}/posts/tiktok`, {
      action: "caption",
      captionSource: "shared",
      draftVersion: String(previouslyReviewed.updatedAt),
      privacy: "SELF_ONLY",
      consent: "on",
      consentProof: tiktokConsentProof(template.caption),
    });
    expect(stale.status).toBe(409);
    expect(getPost(db, target, "tiktok")).toEqual(tiktok);

    expect((await apply(another)).status).toBe(303);
    expect(getPost(db, another, "instagram")).toMatchObject({
      caption: "",
      captionOverride: true,
      options: '{"shareToFeed":false}',
    });
    expect(
      (
        await form(library, {
          ...template,
          action: "save",
          original: template.name,
          name: "Ranked revised",
          caption: "Different",
        })
      ).status,
    ).toBe(303);
    expect(getClip(db, another).sharedCaption).toBe(template.caption);
    expect((await apply(another)).status).toBe(404);
    expect((await apply(another, "Ranked revised")).status).toBe(303);
    expect(getClip(db, another).sharedCaption).toBe("Different");
    expect(getPost(db, another, "instagram")).toMatchObject({
      caption: "",
      captionOverride: true,
      options: '{"shareToFeed":false}',
    });
    expect(
      (await form(library, { action: "delete", original: "Ranked revised" }))
        .status,
    ).toBe(303);
    expect(getPost(db, target, "tiktok")).toEqual(tiktok);
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});
