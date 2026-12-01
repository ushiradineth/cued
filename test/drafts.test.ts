import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
const proof = (caption: string) =>
  createHash("sha256").update(caption).digest("hex");

test("shared captions and templates update editable followers, not overrides or queued snapshots", async () => {
  const data = await mkdtemp(join(tmpdir(), "shuclips-drafts-"));
  const db = openDb(":memory:");
  const config = loadConfig({
    SHUCLIPS_DATA: data,
    SHUCLIPS_API_TOKEN: "a".repeat(32),
    SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
    SHUCLIPS_TOKEN_KEY: "11".repeat(32),
  });
  const { app } = createApp(db, config, new MediaStore(data, 0));
  const headers = { Authorization: `Bearer ${config.apiToken}` };
  const post = (path: string, fields: Record<string, string>) =>
    app.request(path, {
      method: "POST",
      headers,
      body: new URLSearchParams(fields),
    });
  const ingest = (name: string) => {
    const id = crypto.randomUUID();
    const now = Date.now();
    addClip(
      db,
      {
        id,
        sha256: id,
        originalName: name,
        width: 1920,
        height: 1080,
        fps: 60,
        duration: 9,
        createdAt: now,
      },
      now,
    );
    return id;
  };
  try {
    const id = ingest("first.mp4");
    const shared = `/ui/clips/${id}/draft`;
    const platform = (name: string) => `/ui/clips/${id}/posts/${name}`;
    const youtube = () => getPost(db, id, "youtube");
    const tiktok = () => getPost(db, id, "tiktok");
    const instagram = () => getPost(db, id, "instagram");
    expect(
      (
        await post(shared, {
          action: "save_shared",
          sharedCaption: "One round left",
        })
      ).status,
    ).toBe(303);
    expect([youtube(), tiktok(), instagram()].map((p) => p.caption)).toEqual(
      Array(3).fill("One round left"),
    );
    expect(JSON.parse(youtube().options)).toMatchObject({
      privacy: "public",
      madeForKids: false,
    });
    expect(JSON.parse(instagram().options)).toMatchObject({
      shareToFeed: true,
    });
    expect(JSON.parse(tiktok().options)).toEqual({});

    expect(
      (
        await post(platform("youtube"), {
          action: "caption",
          caption: "Longer YouTube description",
          title: "My existing title",
          captionSource: "override",
          privacy: "public",
        })
      ).status,
    ).toBe(303);
    expect(
      (
        await post(platform("tiktok"), {
          action: "caption",
          captionSource: "shared",
          privacy: "SELF_ONLY",
          comments: "on",
          consent: "on",
          consentProof: proof("One round left"),
        })
      ).status,
    ).toBe(303);
    expect(JSON.parse(tiktok().options).consent).toBe(true);
    const renderId = currentRender(db, getClip(db, id))!.id;
    db.update(posts)
      .set({ status: "queued", renderId })
      .where(eq(posts.id, instagram().id))
      .run();
    const pinned = instagram();
    expect(
      (
        await post(shared, {
          action: "save_template",
          templateName: "Clutch",
          sharedCaption: "Final round #clutch",
          templateYoutubeTitle: "Last round",
        })
      ).status,
    ).toBe(303);
    const other = ingest("second.mp4");
    const otherUrl = `/ui/clips/${other}/draft`;
    expect(
      (await post(otherUrl, { action: "apply_template", template: "Clutch" }))
        .status,
    ).toBe(303);
    expect(getPost(db, other, "instagram").caption).toBe("Final round #clutch");
    expect(getPost(db, other, "youtube").title).toBe("Last round");
    expect(
      (await post(shared, { action: "apply_template", template: "Clutch" }))
        .status,
    ).toBe(303);
    expect(youtube().caption).toBe("Longer YouTube description");
    expect(youtube().title).toBe("My existing title");
    expect(instagram()).toEqual(pinned);
    expect(tiktok().caption).toBe("Final round #clutch");
    expect(JSON.parse(tiktok().options)).toMatchObject({
      privacy: "SELF_ONLY",
      comments: true,
      consent: false,
    });
    expect(
      (
        await post(platform("tiktok"), {
          action: "caption",
          captionSource: "shared",
          consent: "on",
          privacy: "SELF_ONLY",
          consentProof: proof("One round left"),
        })
      ).status,
    ).toBe(303);
    expect(JSON.parse(tiktok().options).consent).toBe(false);
    const wrongOptions = await app.request("/api/action", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "caption",
        platform: "youtube",
        id,
        options: { privacy: "SELF_ONLY", stitch: true },
      }),
    });
    expect(wrongOptions.status).toBe(400);
    expect(JSON.parse(youtube().options)).toMatchObject({ privacy: "public" });
    expect(
      (await post(platform("instagram"), { action: "cancel" })).status,
    ).toBe(303);
    expect(instagram().caption).toBe("Final round #clutch");
    expect(
      (
        await post(platform("youtube"), {
          action: "caption",
          captionSource: "shared",
          caption: "Ignore stale text",
        })
      ).status,
    ).toBe(303);
    expect(youtube().caption).toBe("Final round #clutch");
    expect(youtube().captionOverride).toBe(false);
    const consent = {
      action: "caption",
      privacy: "SELF_ONLY",
      consent: "on",
      consentProof: proof("Final round #clutch"),
    };
    expect(
      (await post(platform("tiktok"), { ...consent, captionSource: "shared" }))
        .status,
    ).toBe(303);
    expect(JSON.parse(tiktok().options).consent).toBe(true);
    expect(
      (
        await post(platform("tiktok"), {
          ...consent,
          captionSource: "override",
          caption: "Changed TikTok copy",
        })
      ).status,
    ).toBe(303);
    expect(JSON.parse(tiktok().options).consent).toBe(false);
    expect(
      (
        await post(platform("tiktok"), {
          ...consent,
          captionSource: "override",
          caption: "Changed TikTok copy",
          consentProof: proof("Changed TikTok copy"),
        })
      ).status,
    ).toBe(303);
    expect(JSON.parse(tiktok().options).consent).toBe(true);
    expect(
      (await post(otherUrl, { action: "delete_template", template: "Clutch" }))
        .status,
    ).toBe(303);
    expect(
      (await post(shared, { action: "apply_template", template: "Clutch" }))
        .status,
    ).toBe(404);
    expect(getPost(db, other, "instagram").caption).toBe("Final round #clutch");
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});

test("old DBs keep distinct captions, post payloads, and approved renders on upgrade", async () => {
  const data = await mkdtemp(join(tmpdir(), "shuclips-legacy-"));
  const legacy = join(data, "migrations");
  const original = new URL("../src/db/migrations/", import.meta.url);
  const journal = await Bun.file(
    new URL("meta/_journal.json", original),
  ).json();
  const [baseline] = journal.entries;
  const path = join(data, "legacy.sqlite");
  try {
    await mkdir(join(legacy, "meta"), { recursive: true });
    await copyFile(
      new URL(`${baseline.tag}.sql`, original),
      join(legacy, `${baseline.tag}.sql`),
    );
    await writeFile(
      join(legacy, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: [baseline] }),
    );
    const old = openDb(path, legacy);
    try {
      old.$client.exec(`
        INSERT INTO clips (id, sha256, original_name, duration, width, height, fps, approved_version, created_at)
          VALUES ('clip', 'hash', 'clip.mp4', 9, 1920, 1080, 60, 1, 1);
        INSERT INTO renders (id, clip_id, version, preset, crop_x, status, size, created_at, updated_at)
          VALUES ('export-1', 'clip', 1, 'blur_fit', 0.5, 'ready', 12, 1, 1);
        INSERT INTO posts (id, clip_id, platform, caption, status, render_id, updated_at, options) VALUES
          ('yt', 'clip', 'youtube', 'Same caption', 'queued', 'export-1', 2, '{"privacy":"unlisted"}'),
          ('tt', 'clip', 'tiktok', 'Same caption', 'draft', NULL, 3, '{"privacy":"SELF_ONLY","consent":true}'),
          ('ig', 'clip', 'instagram', 'Different', 'published', 'export-1', 4, '{}');
      `);
    } finally {
      old.$client.close();
    }
    const db = openDb(path);
    try {
      const clip = getClip(db, "clip");
      expect(clip).toMatchObject({
        version: 1,
        approvedVersion: 1,
        normalizeAudio: false,
        sharedCaption: "Same caption",
      });
      expect(currentRender(db, clip)).toMatchObject({
        id: "export-1",
        status: "ready",
        size: 12,
        normalizeAudio: false,
      });
      expect(getPost(db, "clip", "youtube")).toMatchObject({
        caption: "Same caption",
        captionOverride: false,
        status: "queued",
        options: '{"privacy":"unlisted"}',
        renderId: "export-1",
        updatedAt: 2,
      });
      expect(getPost(db, "clip", "tiktok")).toMatchObject({
        caption: "Same caption",
        captionOverride: false,
        options: '{"privacy":"SELF_ONLY","consent":true}',
      });
      expect(getPost(db, "clip", "instagram")).toMatchObject({
        caption: "Different",
        captionOverride: true,
        status: "published",
        renderId: "export-1",
      });
    } finally {
      db.$client.close();
    }
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});
