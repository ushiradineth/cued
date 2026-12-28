import { expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "../src/db/client";
import { clips, posts, renders } from "../src/db/schema";
import { addClip, getClip } from "../src/domain/clips";
import { sharedTitleText } from "../src/domain/post-settings";
import {
  getPost,
  getPostTemplate,
  Posts,
  postViews,
  savePostTemplate,
  templateFromClip,
  tiktokConsentProof,
} from "../src/domain/posts";

const preferences = {
  privacy: "SELF_ONLY",
  comments: true,
  duet: false,
  stitch: true,
} as const;

function scheduler(db: Db) {
  return new Posts(db, {
    timeZone: "UTC",
    dailyCap: 10,
    accountId: () => "account",
    hasPublicLinks: () => true,
  });
}

function fixture() {
  const db = openDb(":memory:");
  const id = "clip";
  addClip(
    db,
    {
      id,
      sha256: id,
      originalName: "clip.mp4",
      duration: 10,
      width: 1080,
      height: 1920,
      fps: 30,
      createdAt: 1,
    },
    1,
  );
  return { db, id, drafts: scheduler(db) };
}

function databaseBefore(root: string, lastMigration: number) {
  const full = new URL("../src/db/migrations/", import.meta.url).pathname;
  const old = join(root, "migrations");
  mkdirSync(join(old, "meta"), { recursive: true });
  const journal = JSON.parse(
    readFileSync(join(full, "meta", "_journal.json"), "utf8"),
  );
  journal.entries = journal.entries.filter(
    (entry: { idx: number }) => entry.idx <= lastMigration,
  );
  writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
  for (const { tag } of journal.entries)
    copyFileSync(join(full, `${tag}.sql`), join(old, `${tag}.sql`));
  return openDb(join(root, "db.sqlite"), old);
}

test("0003 file upgrade keeps legacy title bytes, payloads, and fallback", () => {
  const root = mkdtempSync(join(tmpdir(), "cued-metadata-"));
  try {
    const title = "  Custom\r\n題🎥  ";
    const legacy = databaseBefore(root, 3);
    try {
      legacy.$client.exec(`
        INSERT INTO clips (id,sha256,original_name,duration,width,height,fps,created_at)
          VALUES ('old','old','old.mp4',10,1080,1920,30,1);
        INSERT INTO renders (id,clip_id,version,preset,crop_x,created_at,updated_at)
          VALUES ('pin','old',1,'blur_fit',0.5,1,1);
        INSERT INTO caption_templates (name,caption,youtube_title)
          VALUES ('legacy','template caption','Legacy fallback');
        INSERT INTO posts (id,clip_id,platform,updated_at) VALUES ('empty','old','youtube',1);
      `);
      legacy.$client.run(
        `
        INSERT INTO posts (id,clip_id,platform,status,title,caption,options,render_id,updated_at)
        VALUES ('pin','old','tiktok','queued',?,'pinned caption','{ "consent":true }','pin',1)
      `,
        [title],
      );
    } finally {
      legacy.$client.close();
    }
    const db = openDb(join(root, "db.sqlite"));
    try {
      expect(getClip(db, "old").sharedTitle).toBe("");
      expect(getPostTemplate(db, "legacy").title).toBeNull();
      expect(getPost(db, "old", "youtube").titleOverride).toBe(false);
      const pinned = getPost(db, "old", "tiktok");
      expect(pinned).toMatchObject({
        title,
        titleOverride: true,
        caption: "pinned caption",
        options: '{ "consent":true }',
        renderId: "pin",
        updatedAt: 1,
      });

      const drafts = scheduler(db);
      const legacyTemplate = getPostTemplate(db, "legacy");
      savePostTemplate(
        db,
        {
          name: legacyTemplate.name,
          title: null,
          caption: legacyTemplate.caption,
          drafts: {},
        },
        "legacy",
      );
      expect(getPostTemplate(db, "legacy")).toMatchObject({
        title: null,
        youtubeTitle: "Legacy fallback",
      });
      drafts.applyTemplate("old", "legacy");
      expect(getPost(db, "old", "youtube")).toMatchObject({
        title: "Legacy fallback",
        titleOverride: true,
      });
      drafts.saveSharedDraft("old", {
        caption: "new caption",
        title: "new title",
      });
      drafts.applyTemplate("old", "legacy");
      expect(getClip(db, "old").sharedTitle).toBe("new title");
      expect(getPost(db, "old", "youtube")).toMatchObject({
        title: "Legacy fallback",
        titleOverride: true,
      });
      expect(getPost(db, "old", "tiktok")).toEqual(pinned);
      drafts.cancel("old", "tiktok");
      expect(getPost(db, "old", "tiktok")).toMatchObject({
        title,
        titleOverride: true,
        renderId: "pin",
      });
    } finally {
      db.$client.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("0004 file upgrade leaves legacy text and templates alone until the author switches", () => {
  const root = mkdtempSync(join(tmpdir(), "cued-caption-upgrade-"));
  try {
    const old = databaseBefore(root, 4);
    try {
      old.$client.exec(`
        INSERT INTO clips (id,sha256,original_name,duration,width,height,fps,shared_caption,shared_title,created_at)
          VALUES ('old','old','old.mp4',10,1080,1920,30,'Earlier description #old','Earlier title',1);
        INSERT INTO posts (id,clip_id,platform,title,caption,updated_at)
          VALUES ('yt','old','youtube','Earlier title','Earlier description #old',1);
        INSERT INTO posts (id,clip_id,platform,title,title_override,caption,options,updated_at)
          VALUES ('tt','old','tiktok','Custom short caption',1,'','{ "consent":true, "privacy":"SELF_ONLY" }',1);
        INSERT INTO caption_templates (name,caption,title)
          VALUES ('Earlier','Saved description #raw','Saved title');
      `);
    } finally {
      old.$client.close();
    }
    const db = openDb(join(root, "db.sqlite"));
    try {
      expect(getClip(db, "old")).toMatchObject({
        sharedHashtags: null,
        sharedTitle: "Earlier title",
        sharedCaption: "Earlier description #old",
      });
      expect(getPostTemplate(db, "Earlier")).toMatchObject({
        hashtags: null,
        title: "Saved title",
        caption: "Saved description #raw",
      });
      const tt = getPost(db, "old", "tiktok");
      expect(tt).toMatchObject({
        title: "Custom short caption",
        titleOverride: true,
        caption: "",
        options: '{ "consent":true, "privacy":"SELF_ONLY" }',
      });
      const drafts = scheduler(db);
      drafts.caption("old", "tiktok", {
        caption: "",
        captionSource: "override",
      });
      expect(getPost(db, "old", "tiktok")).toMatchObject({
        title: "",
        caption: "",
        captionOverride: true,
      });
      drafts.caption("old", "tiktok", { captionSource: "shared" });
      drafts.applyTemplate("old", "Earlier");
      expect(getPost(db, "old", "youtube")).toMatchObject({
        title: "Saved title",
        caption: "Saved description #raw",
      });
      // Switch an old draft explicitly. Inline hashtags remain in its authored caption.
      drafts.saveSharedDraft("old", {
        caption: "Saved description #raw",
        hashtags: "#new",
      });
      expect(getPost(db, "old", "youtube")).toMatchObject({
        title: "Saved description #raw",
        caption: "#new",
      });
      expect(getPost(db, "old", "tiktok")).toMatchObject({
        title: "",
        titleOverride: false,
        caption: "Saved description #raw\n\n#new",
      });
      expect(getPostTemplate(db, "Earlier").hashtags).toBeNull();
    } finally {
      db.$client.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shared title propagates only to editable followers and cancel refreshes unlocked followers", () => {
  const { db, id, drafts } = fixture();
  try {
    expect(sharedTitleText.safeParse("a".repeat(101)).success).toBe(false);
    expect(getPost(db, id, "youtube")).toMatchObject({
      title: "",
      titleOverride: false,
    });
    drafts.saveSharedDraft(id, { caption: "", title: "First title" });
    drafts.caption(id, "youtube", { title: "" });
    drafts.caption(id, "tiktok", {
      options: { ...preferences, consent: true },
      consentProof: tiktokConsentProof("First title"),
    });
    expect(getPost(db, id, "youtube")).toMatchObject({
      title: "",
      titleOverride: true,
    });
    expect(getPost(db, id, "instagram")).toMatchObject({
      title: "",
      titleOverride: false,
    });

    db.update(clips).set({ approvedVersion: 1 }).where(eq(clips.id, id)).run();
    db.update(renders)
      .set({ status: "ready", size: 100 })
      .where(eq(renders.clipId, id))
      .run();
    drafts.schedule([id], ["tiktok"]);
    const queued = getPost(db, id, "tiktok");
    expect(queued.renderId).not.toBeNull();
    db.update(posts)
      .set({
        status: "published",
        caption: "Published caption",
        options: '{ "shareToFeed":true }',
        renderId: queued.renderId,
      })
      .where(eq(posts.platform, "instagram"))
      .run();
    const published = getPost(db, id, "instagram");

    drafts.saveSharedDraft(id, {
      caption: "Later caption",
      title: "Later title",
    });
    savePostTemplate(db, {
      name: "Full",
      caption: "Template caption",
      title: "Template title",
      drafts: {
        youtube: {
          title: null,
          caption: null,
          options: { privacy: "unlisted", madeForKids: true },
        },
        tiktok: {
          title: "Should not apply",
          caption: "Should not apply",
          preferences,
          consent: false,
        },
        instagram: { caption: null, options: { shareToFeed: false } },
      },
    });
    drafts.applyTemplate(id, "Full");
    expect(getPost(db, id, "youtube")).toMatchObject({
      title: "Template title",
      titleOverride: false,
      caption: "Template caption",
    });
    expect(getPost(db, id, "tiktok")).toEqual(queued);
    expect(getPost(db, id, "instagram")).toEqual(published);
    expect(() =>
      drafts.caption(id, "tiktok", { titleSource: "shared" }),
    ).toThrow("Cancel this post");
    drafts.cancel(id, "tiktok");
    expect(getPost(db, id, "tiktok")).toMatchObject({
      title: "Template title",
      caption: "Template caption",
      renderId: queued.renderId,
      status: "cancelled",
    });
    expect(
      postViews(db, id).find((p) => p.platform === "tiktok")?.options.consent,
    ).toBe(false);
  } finally {
    db.$client.close();
  }
});

test("TikTok consent tracks effective text; templates clear manual choices and consent", () => {
  const { db, id, drafts } = fixture();
  try {
    const tiktok = () => getPost(db, id, "tiktok");
    const consent = () =>
      postViews(db, id).find((p) => p.platform === "tiktok")?.options.consent;
    drafts.saveSharedDraft(id, { caption: "Caption", title: "Title" });
    drafts.caption(id, "tiktok", {
      caption: "Caption",
      options: { ...preferences, consent: true },
    });
    expect(consent()).toBe(true);
    const version = tiktok().updatedAt;
    drafts.saveSharedDraft(id, {
      caption: "Unused caption",
      title: "New title",
    });
    expect(tiktok()).toMatchObject({
      caption: "Caption",
      captionOverride: true,
      title: "New title",
      titleOverride: false,
    });
    expect(consent()).toBe(true);
    expect(() =>
      drafts.caption(id, "tiktok", { draftVersion: version }),
    ).toThrow("changed in another tab");
    drafts.caption(id, "tiktok", {
      caption: "",
      titleSource: "shared",
      title: "New title",
      options: { consent: true },
    });
    expect(consent()).toBe(false);
    drafts.caption(id, "tiktok", {
      title: "Explicit title",
      options: { consent: true },
    });
    expect(consent()).toBe(true);
    drafts.caption(id, "tiktok", {
      titleSource: "shared",
      options: { consent: true },
      consentProof: tiktokConsentProof("Explicit title"),
    });
    expect(consent()).toBe(false);
    drafts.caption(id, "tiktok", {
      titleSource: "shared",
      options: { consent: true },
      consentProof: tiktokConsentProof("New title"),
    });
    expect(consent()).toBe(true);

    const captured = templateFromClip(db, getClip(db, id));
    expect(captured.title).toBe("New title");
    expect(captured.drafts.tiktok).toEqual({
      title: null,
      caption: "",
    });
    savePostTemplate(db, { ...captured, name: "Opt-in" });
    drafts.saveSharedDraft(id, {
      caption: "Unused caption",
      title: "Different effective text",
    });
    expect(consent()).toBe(false);
    drafts.applyTemplate(id, "Opt-in");
    expect(consent()).toBeUndefined();

    const pending = { ...preferences, comments: false };
    db.update(posts)
      .set({ tiktokPreferences: pending })
      .where(eq(posts.platform, "tiktok"))
      .run();
    savePostTemplate(db, {
      name: "Keep",
      caption: "New shared caption",
      title: "New title",
      drafts: {},
    });
    drafts.applyTemplate(id, "Keep");
    expect(tiktok()).toMatchObject({
      caption: "",
      captionOverride: true,
      tiktokPreferences: null,
    });
    expect(consent()).toBeUndefined();
    savePostTemplate(db, {
      name: "Not opted in",
      caption: "Caption",
      title: "New title",
      drafts: { tiktok: { title: "", caption: null, preferences } },
    });
    drafts.applyTemplate(id, "Not opted in");
    expect(tiktok()).toMatchObject({
      title: "",
      titleOverride: true,
      caption: "Caption",
      captionOverride: false,
      tiktokPreferences: null,
    });
    expect(consent()).toBeUndefined();
  } finally {
    db.$client.close();
  }
});

test("TikTok disclosure invalidates consent and domain scheduling and auto-fill reject invalid combinations", () => {
  const { db, id, drafts } = fixture();
  try {
    const render = db
      .select()
      .from(renders)
      .where(eq(renders.clipId, id))
      .get()!;
    db.update(renders)
      .set({ status: "ready", size: 1234 })
      .where(eq(renders.id, render.id))
      .run();
    db.update(clips).set({ approvedVersion: 1 }).where(eq(clips.id, id)).run();
    drafts.caption(id, "tiktok", {
      caption: "Reviewed",
      options: { privacy: "PUBLIC_TO_EVERYONE", consent: true },
    });
    drafts.caption(id, "tiktok", {
      caption: "Reviewed",
      options: { discloseCommercial: true, brandOrganic: true, consent: true },
      consentProof: tiktokConsentProof("Reviewed"),
    });
    expect(JSON.parse(getPost(db, id, "tiktok").options).consent).toBe(false);
    expect(() => drafts.schedule([id], ["tiktok"])).toThrow(
      "explicitly consent",
    );
    drafts.caption(id, "tiktok", {
      caption: "Reviewed",
      options: { consent: true },
    });
    expect(JSON.parse(getPost(db, id, "tiktok").options).consent).toBe(true);
    drafts.caption(id, "tiktok", {
      options: { brandOrganic: false, brandContent: true },
    });
    expect(JSON.parse(getPost(db, id, "tiktok").options).consent).toBe(false);
    for (const options of [
      { privacy: "PUBLIC_TO_EVERYONE", discloseCommercial: true },
      { privacy: "SELF_ONLY", discloseCommercial: true, brandContent: true },
      { privacy: "PUBLIC_TO_EVERYONE", brandOrganic: true },
    ]) {
      db.update(posts)
        .set({ options: JSON.stringify({ ...options, consent: true }) })
        .where(eq(posts.platform, "tiktok"))
        .run();
      expect(() => drafts.schedule([id], ["tiktok"])).toThrow();
      expect(() =>
        drafts.schedule([id], ["tiktok"], undefined, {
          draftVersion: getPost(db, id, "tiktok").updatedAt,
          renderVersion: 1,
        }),
      ).toThrow();
      expect(() => drafts.auto("2099-01-01", "12:00", ["tiktok"])).toThrow();
      expect(getPost(db, id, "tiktok").status).toBe("draft");
    }
    db.update(posts)
      .set({ options: JSON.stringify({ privacy: "SELF_ONLY", consent: true }) })
      .where(eq(posts.platform, "tiktok"))
      .run();
    expect(drafts.auto("2099-01-01", "12:00", ["tiktok"]).count).toBe(1);
    expect(JSON.parse(getPost(db, id, "tiktok").options)).toEqual({
      privacy: "SELF_ONLY",
      consent: true,
    });
  } finally {
    db.$client.close();
  }
});

test("legacy stored TikTok templates load and apply text without any settings or consent", () => {
  const { db, id, drafts } = fixture();
  try {
    drafts.caption(id, "tiktok", {
      caption: "Before",
      options: { privacy: "SELF_ONLY", consent: true },
    });
    savePostTemplate(db, {
      name: "Legacy",
      caption: "Shared",
      title: "Fallback",
      drafts: {
        tiktok: {
          caption: "Custom",
          preferences,
          consent: true,
          discloseCommercial: true,
          brandOrganic: true,
          brandContent: true,
        },
      },
    });
    const stored = getPostTemplate(db, "Legacy");
    savePostTemplate(db, {
      ...stored,
      drafts: stored.drafts!,
      name: "Legacy saved",
    });
    drafts.applyTemplate(id, "Legacy saved");
    expect(getPost(db, id, "tiktok")).toMatchObject({
      caption: "Custom",
      options: "{}",
      tiktokPreferences: null,
    });
  } finally {
    db.$client.close();
  }
});
