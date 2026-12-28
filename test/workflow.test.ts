import { expect, test } from "bun:test";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { currentRender, getClip } from "../src/domain/clips";
import { getPost } from "../src/domain/posts";
import { localDateTime } from "../src/domain/time";
import { AccountVault } from "../src/jobs/accounts";
import { Publisher } from "../src/jobs/publisher";
import { setSetting } from "../src/jobs/settings";
import { signedPath } from "../src/media/links";
import { CHUNK_SIZE, MediaStore, sha256 } from "../src/media/store";
import { PlatformError, type Adapter } from "../src/platforms/types";
import { capture, probe } from "../src/render/video";
import { createApp, createPublicMedia } from "../src/web/app";

test("real CLI, HTTP and ffmpeg: ingest, review, re-render and dispatch pinned exports only when due", async () => {
  const dir = await mkdtemp(join(tmpdir(), "clips-test-"));
  const config = loadConfig({
    CUED_DATA: dir,
    CUED_MIN_FREE_MB: "0",
    CUED_API_TOKEN: "a".repeat(32),
    CUED_WORKER_TOKEN: "w".repeat(32),
    CUED_TOKEN_KEY: "11".repeat(32),
    CUED_LINK_KEY: "22".repeat(32),
    CUED_PUBLIC_ORIGIN: "https://media.example.invalid",
    CUED_YOUTUBE_CLIENT_ID: "fake-youtube",
    CUED_YOUTUBE_CLIENT_SECRET: "fake-youtube",
    CUED_INSTAGRAM_CLIENT_ID: "fake-instagram",
    CUED_INSTAGRAM_CLIENT_SECRET: "fake-instagram",
    CUED_INSTAGRAM_CONFIG_ID: "12345",
    CUED_TIKTOK_CLIENT_ID: "fake-tiktok",
    CUED_TIKTOK_CLIENT_SECRET: "fake-tiktok",
  });
  const db = openDb(config.database);
  const media = new MediaStore(config.media, config.minFree);
  const vault = new AccountVault(db, config);
  const { app } = createApp(db, config, media, vault);
  const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  const api = (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${config.apiToken}`);
    return fetch(new URL(path, http.url), { ...init, headers });
  };
  const action = async (body: object, expectStatus = 200) => {
    const response = await api("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status !== expectStatus)
      throw new Error(`Action ${response.status}: ${await response.text()}`);
    return await response.json();
  };
  let renderer: ReturnType<typeof Bun.spawn> | undefined;
  try {
    for (const [url, status] of [
      ["/", 303],
      ["/healthz", 200],
    ] as const)
      expect(
        (await fetch(new URL(url, http.url), { redirect: "manual" })).status,
      ).toBe(status);
    const crossSite = await fetch(new URL("/ui/system", http.url), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiToken}`,
        Origin: "https://elsewhere.invalid",
      },
      body: new URLSearchParams({ action: "links_on" }),
    });
    expect(crossSite.status).toBe(403);
    const queueHtml = await (await api("/")).text();
    expect(queueHtml).toContain("<title>cued</title>");
    expect(queueHtml).toContain('href="/" aria-label="cued home"');
    const signIn = await fetch(new URL("/signin", http.url));
    const stylesheetPath = (await signIn.text()).match(
      /rel="stylesheet" href="([^"]+)"/,
    )?.[1];
    expect(stylesheetPath).toBe("/static/app.css");
    const stylesheet = await fetch(new URL("/static/app.css", http.url));
    expect(stylesheet.ok).toBe(true);
    expect(stylesheet.headers.get("Content-Type")).toStartWith("text/css");
    expect((await stylesheet.text()).length).toBeGreaterThan(1000);
    expect(await (await api("/static/htmx.js")).text()).toContain("htmx");
    const clipFile = join(dir, "test-gameplay.mp4");
    await capture([
      "ffmpeg",
      "-hide_banner",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=384x216:rate=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      "3.1",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      clipFile,
    ]);
    // A free MP4 box forces multiple HTTP chunks without making the render longer.
    const padding = Buffer.alloc(CHUNK_SIZE * 2);
    padding.writeUInt32BE(padding.length, 0);
    padding.write("free", 4, "ascii");
    await appendFile(clipFile, padding);
    const digest = await sha256(clipFile);
    const input = Bun.file(clipFile);
    const started = await api("/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "test-gameplay.mp4",
        size: input.size,
        fingerprint: digest,
      }),
    });
    expect(started.status).toBe(201);
    const { id: uploadId } = z
      .object({ id: z.uuid() })
      .parse(await started.json());
    const partialSize = CHUNK_SIZE / 2;
    const partialUpload = await api(`/uploads/${uploadId}`, {
      method: "PUT",
      headers: { "Upload-Offset": "0" },
      body: await input.slice(0, partialSize).arrayBuffer(),
    });
    expect(await partialUpload.json()).toEqual({ offset: partialSize });

    const binary = Bun.env.CUED_TEST_BINARY;
    const run = (command: "ctl" | "worker", args: string[] = []) =>
      Bun.spawn(
        binary
          ? [binary, command, ...args]
          : [process.execPath, `src/bin/${command}.ts`, ...args],
        {
          env: {
            ...process.env,
            CUED_URL: http.url.origin,
            CUED_API_TOKEN: config.apiToken,
            CUED_WORKER_TOKEN: config.workerToken,
            CUED_WORKER_TMP: dir,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
    const added = run("ctl", ["add", clipFile]);
    if ((await added.exited) !== 0)
      throw new Error(await new Response(added.stderr).text());
    const clips = z
      .array(z.object({ id: z.uuid() }))
      .parse(await (await api("/api/clips")).json());
    expect(clips).toHaveLength(1);
    const id = clips[0].id;
    expect(id).toBe(uploadId);
    expect(getClip(db, id).sha256).toBe(digest);
    expect((await api(`/clips/${id}`)).status).toBe(200);
    const calendar = await api("/calendar");
    expect(calendar.status).toBe(200);
    expect(await calendar.text()).toContain("<title>Calendar · cued</title>");
    expect((await api("/system")).status).toBe(200);
    const retryUpload = run("ctl", ["add", clipFile]);
    expect(await retryUpload.exited).not.toBe(0);
    expect(await new Response(retryUpload.stderr).text()).toContain(
      "Duplicate",
    );

    // Drive the same render worker binary and HTTP lease protocol used on the Mac.
    renderer = run("worker");
    const ready = async (version: number) => {
      for (let i = 0; i < 150; i++) {
        const r = currentRender(db, getClip(db, id));
        if (r?.status === "failed")
          throw new Error(r.failure ?? "Render failed.");
        if (r?.status === "ready" && r.version === version) return r;
        await Bun.sleep(150);
      }
      throw new Error("Timed out waiting for the worker.");
    };
    const first = await ready(1);
    const exportInfo = await probe(media.exportPath(id, 1));
    expect(exportInfo).toMatchObject({
      width: 1080,
      height: 1920,
      codec: "h264",
      hasAudio: true,
      fps: 30,
    });
    expect(
      Math.abs(exportInfo.duration - (await probe(clipFile)).duration),
    ).toBeLessThan(0.08);

    for (const p of ["youtube", "tiktok"] as const) {
      vault.store(p, {
        id: p,
        accessToken: "fixture",
        expiresAt: Date.now() + 10 * 86_400_000,
        scopes: [],
      });
    }
    vault.store("instagram", {
      id: "instagram",
      accessToken: "fixture",
      expiresAt: null,
      scopes: ["instagram_basic", "instagram_content_publish"],
      instagram: {
        appId: "fake-instagram",
        configId: "12345",
        businessId: "67890",
      },
    });
    await action({ action: "approve", ids: [id] });
    await action({
      action: "caption",
      id,
      platform: "youtube",
      title: "Layout test",
      options: { privacy: "public", madeForKids: false },
    });
    const disclosed = run("ctl", [
      "caption",
      id,
      "--platform",
      "tiktok",
      "--caption",
      "Layout test",
      "--privacy",
      "PUBLIC_TO_EVERYONE",
      "--disclose-commercial",
      "--brand-organic",
      "--brand-content",
    ]);
    expect(await disclosed.exited).toBe(0);
    expect(JSON.parse(getPost(db, id, "tiktok").options)).toMatchObject({
      discloseCommercial: true,
      brandOrganic: true,
      brandContent: true,
      consent: false,
    });
    const undisclosed = run("ctl", [
      "caption",
      id,
      "--platform",
      "tiktok",
      "--no-disclose-commercial",
      "--no-brand-organic",
      "--no-brand-content",
    ]);
    expect(await undisclosed.exited).toBe(0);
    expect(JSON.parse(getPost(db, id, "tiktok").options)).toMatchObject({
      discloseCommercial: false,
      brandOrganic: false,
      brandContent: false,
    });
    await action({
      action: "caption",
      id,
      platform: "tiktok",
      caption: "Layout test",
      options: { privacy: "PUBLIC_TO_EVERYONE", consent: true },
    });
    const future = localDateTime(Date.now() + 86_400_000, config.timeZone);
    const targets = ["youtube", "tiktok", "instagram"];
    await action(
      { action: "schedule", ids: [id], platforms: targets, when: future },
      409,
    ); // signed listener still disabled
    expect(getPost(db, id, "youtube").status).toBe("draft"); // multi-platform schedule is atomic
    await action({ action: "links_on" });
    await action({
      action: "schedule",
      ids: [id],
      platforms: targets,
      when: future,
    });
    await action({ action: "treat", ids: [id], preset: "crop", cropX: 1 });
    await ready(2);
    expect((await probe(media.exportPath(id, 2))).width).toBe(1080);
    expect(getPost(db, id, "youtube").renderId).toBe(first.id);
    await action(
      {
        action: "caption",
        id,
        platform: "youtube",
        title: "Should not change",
      },
      409,
    );

    const publicMedia = createPublicMedia(db, config, media);
    const address = new URL(
      signedPath(config.mediaKey!, first.id, Date.now()),
      config.publicOrigin!,
    );
    const partial = publicMedia(
      new Request(address, { headers: { Range: "bytes=0-11" } }),
    );
    expect(partial.status).toBe(206);
    expect((await partial.arrayBuffer()).byteLength).toBe(12);
    expect(
      publicMedia(new Request(address, { method: "HEAD" })).headers.get(
        "Content-Length",
      ),
    ).toBe(String(first.size));
    expect(publicMedia(new Request(address, { method: "POST" })).status).toBe(
      404,
    );
    expect(
      publicMedia(
        new Request(
          new URL(`/clips/${id}/media/original`, config.publicOrigin!),
        ),
      ).status,
    ).toBe(404);
    expect(
      publicMedia(new Request(new URL("/system", config.publicOrigin!))).status,
    ).toBe(404);

    const planned = getPost(db, id, "youtube").scheduledAt!;
    let now = planned - 1;
    const sends: string[] = [];
    const good: Adapter = {
      async send(d) {
        expect(d.path).toBe(media.exportPath(id, 1));
        expect(d.ref).toBeNull();
        sends.push(d.account.id);
        d.saveRef(`saved:${d.account.id}`);
        return { state: "processing" };
      },
      async check(d) {
        expect(d.ref).toBe(`saved:${d.account.id}`);
        return { state: "published" };
      },
    };
    const deps = {
      db,
      config,
      media,
      vault,
      clock: () => now,
      adapters: {
        youtube: good,
        tiktok: good,
        instagram: {
          ...good,
          async send(d: Parameters<Adapter["send"]>[0]) {
            sends.push(d.account.id);
            expect(
              createPublicMedia(
                db,
                config,
                media,
                () => now,
              )(new Request(d.mediaUrl(), { method: "HEAD" })).status,
            ).toBe(200);
            d.saveRef("pending:instagram:publish:fixture");
            throw new PlatformError(
              "Final request did not confirm.",
              "needs_check",
            );
          },
        },
      },
    };
    setSetting(db, "paused", "on");
    const publisher = new Publisher(deps);
    expect(await publisher.one()).toBe(false);
    now = planned;
    for (let i = 0; i < 3; i++) expect(await publisher.one()).toBe(true);
    expect(sends.sort()).toEqual([...targets].sort());
    expect(getPost(db, id, "instagram").status).toBe("needs_check");
    now += 15_001;
    const restarted = new Publisher(deps);
    expect(await restarted.one()).toBe(true);
    expect(await restarted.one()).toBe(true);
    expect(await restarted.one()).toBe(false);
    expect(getPost(db, id, "youtube").status).toBe("published");
    expect(getPost(db, id, "tiktok").status).toBe("published");
    expect(sends).toHaveLength(3);
    await action({ action: "retry", id, platform: "instagram" }, 409);
    await action({
      action: "resolve",
      id,
      platform: "instagram",
      url: "https://www.instagram.com/reel/fixture/",
    });
    expect(getPost(db, id, "instagram").status).toBe("published");
  } finally {
    if (renderer) {
      renderer.kill("SIGTERM");
      await renderer.exited;
    }
    await http.stop(true);
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
