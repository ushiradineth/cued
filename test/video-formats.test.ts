import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { clips } from "../src/db/schema";
import { addClip, currentRender, getClip } from "../src/domain/clips";
import {
  displayedFormat,
  listVideoFormats,
  selectedFormat,
} from "../src/domain/formats";
import { getPost } from "../src/domain/posts";
import { MediaStore } from "../src/media/store";
import {
  formatGeometry,
  type VideoLayout,
} from "../src/render/format-geometry";
import { capture, renderArgs } from "../src/render/video";
import { createApp } from "../src/web/app";

const layout = {
  gameplay: { crop: { x: 2188, y: 0, width: 5625, height: 10000 }, y: 6000 },
  overlay: {
    crop: { x: 7583, y: 796, width: 2365, height: 1648 },
    x: 5000,
    y: 1000,
    width: 7037,
  },
};

test("a fresh format library has no choices but a clip keeps its historical format reference", () => {
  const db = openDb(":memory:");
  try {
    const source = { id: "overwatch", name: "Overwatch 2 · centered feed" };
    expect(listVideoFormats(db)).toEqual([]);
    expect(displayedFormat(listVideoFormats(db), source, layout)).toEqual(
      source,
    );
    expect(selectedFormat(db, source.id, source)).toEqual(source);
    expect(() => selectedFormat(db, source.id, null)).toThrow(
      "That video format is no longer available.",
    );
  } finally {
    db.$client.close();
  }
});

test("video formats are reusable copies and only a capable worker claims a custom render", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shuclips-format-"));
  const db = openDb(":memory:");
  const config = loadConfig({
    SHUCLIPS_DATA: dir,
    SHUCLIPS_API_TOKEN: "a".repeat(32),
    SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
    SHUCLIPS_TOKEN_KEY: "11".repeat(32),
  });
  const media = new MediaStore(dir, 0);
  const { app } = createApp(db, config, media);
  const ingest = (normalizeAudio = false) => {
    const id = crypto.randomUUID();
    const now = Date.now();
    addClip(
      db,
      {
        id,
        sha256: id,
        originalName: "game.mp4",
        duration: 8,
        width: 1920,
        height: 1080,
        fps: 60,
        createdAt: now,
        normalizeAudio,
      },
      now,
    );
    return id;
  };
  const id = ingest();
  const api = (url: string, data: object, token = config.apiToken) =>
    app.request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
    });
  const lib = (clipId: string, data: object) =>
    api(`/ui/formats/${clipId}`, data);
  const page = async (url: string) => {
    const response = await app.request(url, {
      headers: { Authorization: `Bearer ${config.apiToken}` },
    });
    expect(response.status).toBe(200);
    return response.text();
  };
  const apply = (clipId: string, chosen: unknown, formatId?: string) =>
    app.request(`/ui/clips/${clipId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiToken}` },
      body: new URLSearchParams({
        action: "treat",
        preset: "format",
        layout: JSON.stringify(chosen),
        ...(formatId === undefined ? {} : { formatId }),
      }),
    });
  try {
    expect(await page("/formats")).toContain("Upload clips in Queue");
    // These pages check the source path but don't open the video.
    await writeFile(media.original(id), "");
    expect(await page(`/clips/${id}`)).toContain("Create a format");
    expect(await page(`/formats?clip=${id}`)).toContain("No saved formats yet");
    const created = await lib(id, { action: "save", name: "Clutch", layout });
    expect(created.status).toBe(201);
    const { format } = z
      .object({ format: z.object({ id: z.uuid(), layout: z.unknown() }) })
      .parse(await created.json());
    expect(format.layout).toEqual(layout);
    expect(getClip(db, id).version).toBe(1);
    expect(
      (await lib(id, { action: "save", name: "Clutch", layout })).status,
    ).toBe(409);
    expect(
      (
        await apply(id, {
          ...layout,
          gameplay: {
            ...layout.gameplay,
            crop: { x: 0, y: 0, width: 1000, height: 10000 },
          },
        })
      ).status,
    ).toBe(400);
    expect((await apply(id, format.layout)).status).toBe(303);
    const v2 = getClip(db, id);
    expect(v2).toMatchObject({
      preset: "format",
      version: 2,
      normalizeAudio: false,
      layout,
    });
    expect(getPost(db, id, "youtube")).toMatchObject({
      caption: "",
      title: "",
      status: "draft",
    });
    expect(
      displayedFormat(listVideoFormats(db), v2.formatSource, v2.layout)?.name,
    ).toBe("Clutch");
    expect((await apply(id, format.layout, "")).status).toBe(303);
    const detached = getClip(db, id);
    expect(detached.version).toBe(2);
    expect(
      displayedFormat(
        listVideoFormats(db),
        detached.formatSource,
        detached.layout,
      ),
    ).toBeNull();
    // A clip saved before provenance existed can be linked without triggering another render.
    expect((await apply(id, format.layout, format.id)).status).toBe(303);
    expect(getClip(db, id)).toMatchObject({
      version: 2,
      formatSource: { id: format.id, name: "Clutch" },
    });

    const next = { ...layout, overlay: null };
    expect(
      (
        await lib(id, {
          action: "update",
          id: format.id,
          name: "Updated clutch",
          layout: next,
        })
      ).status,
    ).toBe(200);
    const other = ingest(true);
    expect((await apply(other, next, format.id)).status).toBe(303);
    expect(getClip(db, other)).toMatchObject({
      preset: "format",
      version: 2,
      normalizeAudio: true,
      layout: next,
      formatSource: { id: format.id, name: "Updated clutch" },
    });
    expect((await lib(other, { action: "delete", id: format.id })).status).toBe(
      200,
    );
    expect(currentRender(db, v2)?.layout).toEqual(layout);
    expect(currentRender(db, getClip(db, other))?.layout).toEqual(next);
    expect(getClip(db, id).formatSource).toEqual({
      id: format.id,
      name: "Clutch",
    });
    expect(getClip(db, other).formatSource).toEqual({
      id: format.id,
      name: "Updated clutch",
    });
    expect((await apply(other, next, format.id)).status).toBe(303);
    expect(getClip(db, other).version).toBe(2);

    const historical = { id: "overwatch", name: "Overwatch 2 · centered feed" };
    db.update(clips)
      .set({ formatSource: historical })
      .where(eq(clips.id, id))
      .run();
    expect(await page(`/clips/${id}`)).toContain(
      `${historical.name} (clip snapshot)`,
    );
    expect((await apply(other, next, historical.id)).status).toBe(409);
    expect((await apply(id, layout, historical.id)).status).toBe(303);
    expect(getClip(db, id)).toMatchObject({
      version: 2,
      formatSource: historical,
      layout,
    });
    expect(currentRender(db, getClip(db, id))?.layout).toEqual(layout);

    const plain = ingest();
    const claim = async (
      name: string,
      videoFormats?: boolean,
      audioNormalization?: boolean,
    ) => {
      const res = await api(
        "/worker/claim",
        { name, videoFormats, audioNormalization },
        config.workerToken,
      );
      expect(res.status).toBe(200);
      return (await res.json()).job;
    };
    expect(await claim("old")).toMatchObject({
      clipId: plain,
      treatment: { preset: "blur_fit" },
    });
    expect(await claim("audio-only", undefined, true)).toBeNull();
    expect(await claim("layouts-only", true)).toMatchObject({
      clipId: id,
      treatment: {
        preset: "format",
        normalizeAudio: false,
        geometry: {
          gameplay: { output: { x: 0, width: 1080 } },
          overlay: { output: { x: 160, width: 760 } },
        },
      },
    });
    expect(await claim("both", true, true)).toMatchObject({
      clipId: other,
      treatment: {
        preset: "format",
        normalizeAudio: true,
        geometry: { overlay: null },
      },
    });

    const originalName = "x".repeat(64);
    const row = z.object({
      id: z.uuid(),
      name: z.string(),
      layout: z.unknown(),
    });
    const parseFormat = async (response: Response) =>
      z.object({ format: row }).parse(await response.json()).format;
    const original = await parseFormat(
      await lib(id, { action: "save", name: originalName, layout }),
    );
    const duplicate = { action: "duplicate", id: original.id };
    const firstResponse = await lib(id, {
      ...duplicate,
      name: "Unsaved edits",
      layout: next,
    });
    expect(firstResponse.ok).toBe(true);
    const first = await parseFormat(firstResponse);
    const second = await parseFormat(await lib(id, duplicate));
    expect(new Set([original.id, first.id, second.id]).size).toBe(3);
    expect(first).toMatchObject({
      name: `${"x".repeat(59)} copy`,
      layout,
    });
    expect(second).toMatchObject({
      name: `${"x".repeat(57)} copy 2`,
      layout,
    });
    expect(listVideoFormats(db)).toEqual(
      expect.arrayContaining([original, first, second]),
    );
    expect((await lib(id, { ...duplicate, id: format.id })).status).toBe(404);
  } finally {
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the custom export covers both sides and draws the centered overlay from the same frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shuclips-format-media-"));
  try {
    const input = join(dir, "source.mp4"),
      output = join(dir, "output.mp4");
    await capture([
      "ffmpeg",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:size=320x180:rate=2",
      "-vf",
      "drawbox=x=80:y=0:w=16:h=180:color=red:t=fill,drawbox=x=224:y=0:w=16:h=180:color=red:t=fill,drawbox=x=240:y=0:w=80:h=46:color=lime:t=fill",
      "-t",
      "1",
      "-c:v",
      "libx264",
      input,
    ]);
    const custom: VideoLayout = {
      gameplay: {
        crop: { x: 2500, y: 0, width: 5000, height: 10000 },
        y: 7500,
      },
      overlay: {
        crop: { x: 7500, y: 0, width: 2500, height: 2500 },
        x: 5000,
        y: 0,
        width: 7037,
      },
    };
    const geometry = formatGeometry(custom, { width: 320, height: 180 });
    await capture(
      renderArgs(
        input,
        output,
        { preset: "format", geometry, normalizeAudio: true },
        "libx264",
      ),
    );
    const decoded = Bun.spawn(
      [
        "ffmpeg",
        "-v",
        "error",
        "-i",
        output,
        "-frames:v",
        "1",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        "-",
      ],
      { stdout: "pipe", stderr: "inherit" },
    );
    const rgb = new Uint8Array(
      await new Response(decoded.stdout).arrayBuffer(),
    );
    expect(await decoded.exited).toBe(0);
    expect(rgb.length).toBe(1080 * 1920 * 3);
    const channel = (x: number, y: number, c: number) =>
      rgb[(y * 1080 + x) * 3 + c];
    // The blue padding would be visible at these edges if the action were inset.
    for (const x of [0, 1079]) {
      expect(channel(x, 1000, 0)).toBeGreaterThan(200);
      expect(channel(x, 1000, 2)).toBeLessThan(40);
    }
    for (const x of [164, 540, 915])
      expect(channel(x, 200, 1)).toBeGreaterThan(200);
    for (const x of [152, 928]) expect(channel(x, 200, 1)).toBeLessThan(40);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
