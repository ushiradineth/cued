import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { posts, renders } from "../src/db/schema";
import { addClip, getClip, setReview } from "../src/domain/clips";
import {
  getPost,
  getPostTemplate,
  Posts,
  tiktokConsentProof,
} from "../src/domain/posts";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

test("post templates copy saved captions, hashtags and options only to editable drafts", async () => {
  const data = await mkdtemp(join(tmpdir(), "cued-post-templates-"));
  const config = loadConfig({
    CUED_DATA: data,
    CUED_API_TOKEN: "a".repeat(32),
    CUED_WORKER_TOKEN: "w".repeat(32),
    CUED_TOKEN_KEY: "11".repeat(32),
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
      caption: "\nLast round",
      hashtags: "mytag",
      clip: source,
      "youtube.text": "custom",
      "youtube.titleSource": "override",
      "youtube.title": "The final round",
      "youtube.caption": "Long description",
      "youtube.privacy": "unlisted",
      "youtube.madeForKids": "on",
      "instagram.text": "custom",
      "instagram.caption": "",
      "tiktok.text": "shared",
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
    const saved = getPostTemplate(db, template.name);
    expect(saved.drafts?.tiktok).toEqual({ caption: null });
    const templateHtml = await (
      await app.request(`/templates?name=${template.name}`, { headers })
    ).text();
    for (const field of [
      "privacy",
      "comments",
      "duet",
      "stitch",
      "consent",
      "discloseCommercial",
      "brandOrganic",
      "brandContent",
    ])
      expect(templateHtml).not.toContain(`name="tiktok.${field}"`);
    for (const copy of ["Ranked copy", "Ranked copy 2"]) {
      const result = await form(library, {
        action: "duplicate",
        original: template.name,
        name: "Unsaved edits",
        caption: "Ignored",
      });
      expect(result.status).toBe(303);
      expect(
        new URL(
          result.headers.get("location")!,
          "http://localhost",
        ).searchParams.get("name"),
      ).toBe(copy);
      expect(getPostTemplate(db, copy)).toEqual({ ...saved, name: copy });
    }
    expect(getPostTemplate(db, template.name)).toEqual(saved);
    const combined = `${template.caption}\n\n#mytag`;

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
        caption: combined,
      })
      .where(eq(posts.id, getPost(db, target, "tiktok").id))
      .run();
    const pinned = getPost(db, target, "instagram");
    const previouslyReviewed = getPost(db, target, "tiktok");
    const apply = (clip: string, name = template.name) =>
      form(`/ui/clips/${clip}/draft`, {
        action: "apply_template",
        template: name,
        platform: "tiktok",
      });
    const applied = await apply(target);
    expect(applied.status).toBe(303);
    const location = applied.headers.get("location") ?? "";
    const page = await app.request(location, { headers });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('data-platform-target="tiktok" aria-current="true"');
    expect(html).toContain('role="status">Template applied.');
    const tiktokPanel = html.match(
      /<section id="tiktok"[\s\S]*?<\/section>/,
    )?.[0];
    expect(html).not.toContain("Shared caption for this post");
    expect(html).not.toContain("Description from shared caption");
    expect(html).toMatch(
      /name="sharedCaption"[^>]*>\n\nLast round<\/textarea>/,
    );
    expect(tiktokPanel).not.toMatch(/name="consent"[^>]*checked=""/);
    expect(tiktokPanel).toContain('<option value="" selected="">');
    expect(getClip(db, target)).toMatchObject({
      sharedCaption: template.caption,
      sharedHashtags: "#mytag",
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
      titleOverride: true,
      caption: "Long description",
      captionOverride: true,
    });
    expect(JSON.parse(youtube.options)).toEqual({
      privacy: "unlisted",
      madeForKids: true,
    });
    expect(tiktok).toMatchObject({
      caption: combined,
      captionOverride: false,
      title: "",
      titleOverride: false,
      tiktokPreferences: null,
    });
    expect(JSON.parse(tiktok.options)).toEqual({});
    const stale = await form(`/ui/clips/${target}/posts/tiktok`, {
      action: "caption",
      captionSource: "shared",
      draftVersion: String(previouslyReviewed.updatedAt),
      privacy: "SELF_ONLY",
      consent: "on",
      consentProof: tiktokConsentProof(combined),
    });
    expect(stale.status).toBe(409);
    expect(getPost(db, target, "tiktok")).toEqual(tiktok);
    db.update(posts)
      .set({
        status: "published",
        renderId: targetRender.id,
        publishedAt: Date.now(),
      })
      .where(eq(posts.id, youtube.id))
      .run();
    const published = getPost(db, target, "youtube");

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
          "tiktok.text": "custom",
          "tiktok.caption": "\nTikTok cut\n#clutch",
          "tiktok.privacy": "SELF_ONLY",
          "tiktok.duet": "on",
        })
      ).status,
    ).toBe(303);
    expect(getClip(db, another).sharedCaption).toBe(template.caption);
    expect((await apply(another)).status).toBe(404);
    expect((await apply(another, "Ranked revised")).status).toBe(303);
    expect(getClip(db, another).sharedCaption).toBe("Different");
    expect(getPost(db, another, "tiktok")).toMatchObject({
      caption: "\nTikTok cut\n#clutch",
      captionOverride: true,
      tiktokPreferences: null,
    });
    expect(JSON.parse(getPost(db, another, "tiktok").options)).toEqual({});
    expect(getPost(db, another, "instagram")).toMatchObject({
      caption: "",
      captionOverride: true,
      options: '{"shareToFeed":false}',
    });
    expect((await apply(target, "Ranked revised")).status).toBe(303);
    expect(getPost(db, target, "youtube")).toEqual(published);
    expect(getPost(db, target, "instagram")).toEqual(pinned);
    let appliedTikTok = getPost(db, target, "tiktok");
    const unable = await json("/api/action", {
      action: "publish",
      ids: [target],
      platforms: ["tiktok"],
    });
    expect(unable.status).toBe(400);
    expect(await unable.text()).toContain(
      "Choose TikTok visibility and explicitly consent",
    );
    const review = await form(`/ui/clips/${target}/posts/tiktok`, {
      action: "publish_preview",
    });
    expect(review.status).toBe(409);
    expect(await review.text()).toContain("TikTok is not configured.");
    expect(getPost(db, target, "tiktok")).toEqual(appliedTikTok);
    expect(
      (await form(library, { action: "delete", original: "Ranked revised" }))
        .status,
    ).toBe(303);
    expect(getPost(db, target, "tiktok")).toEqual(appliedTikTok);
    const scheduler = new Posts(db, {
      timeZone: config.timeZone,
      dailyCap: 10,
      accountId: () => "fixture-tiktok",
      hasPublicLinks: () => true,
    });
    expect(() =>
      scheduler.schedule([target], ["tiktok"], undefined, {
        draftVersion: tiktok.updatedAt,
        renderVersion: 1,
      }),
    ).toThrow("draft or export changed");
    expect(() =>
      scheduler.schedule([target], ["tiktok"], undefined, {
        draftVersion: appliedTikTok.updatedAt,
        renderVersion: 2,
      }),
    ).toThrow("draft or export changed");
    expect(getPost(db, target, "tiktok")).toEqual(appliedTikTok);
    scheduler.caption(target, "tiktok", { options: { privacy: "SELF_ONLY" } });
    appliedTikTok = getPost(db, target, "tiktok");
    scheduler.schedule([target], ["tiktok"], undefined, {
      draftVersion: appliedTikTok.updatedAt,
      renderVersion: 1,
    });
    const queued = getPost(db, target, "tiktok");
    expect(queued).toMatchObject({
      status: "queued",
      renderId: targetRender.id,
    });
    expect(JSON.parse(queued.options)).toEqual({
      privacy: "SELF_ONLY",
      consent: true,
    });
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});
