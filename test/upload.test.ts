import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { MediaStore, sha256 } from "../src/media/store";
import { capture, probe, renderArgs } from "../src/render/video";
import { createApp } from "../src/web/app";

const uploadSlot = z.object({ id: z.uuid(), offset: z.number() });

test.each([
  ["mp4", "mp4", "video/mp4"],
  ["MOV", "mov", "video/quicktime"],
  ["mkv", "matroska", "video/x-matroska"],
])(
  "%s uploads resume and produce a vertical MP4 export",
  async (extension, format, mime) => {
    const data = await mkdtemp(join(tmpdir(), "shuclips-source-"));
    const config = loadConfig({
      SHUCLIPS_DATA: data,
      SHUCLIPS_MIN_FREE_MB: "0",
      SHUCLIPS_API_TOKEN: "a".repeat(32),
      SHUCLIPS_WORKER_TOKEN: "w".repeat(32),
      SHUCLIPS_TOKEN_KEY: "11".repeat(32),
    });
    const db = openDb(":memory:");
    const media = new MediaStore(config.media, config.minFree);
    const { app } = createApp(db, config, media);
    const request = (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set(
        "Authorization",
        `Bearer ${path.startsWith("/worker/") ? config.workerToken : config.apiToken}`,
      );
      return app.request(path, { ...init, headers });
    };
    const post = (path: string, body: object) =>
      request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    try {
      const source = join(data, `take.${extension}`);
      await capture([
        "ffmpeg",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x180:rate=12",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000",
        "-t",
        "0.6",
        "-c:v",
        "libx264",
        "-threads",
        "1",
        "-c:a",
        "aac",
        "-f",
        format,
        source,
      ]);
      const bytes = Bun.file(source);
      const hash = await sha256(source);
      const metadata = {
        name:
          extension === "mkv"
            ? `${"capture-".repeat(30)}.mkv`
            : `take.${extension}`,
        size: bytes.size,
        fingerprint: hash,
      };
      if (extension === "mkv") {
        const wrong = await post("/uploads", {
          ...metadata,
          name: "mislabeled.mp4",
        });
        const { id: wrongId } = uploadSlot.parse(await wrong.json());
        expect(
          (
            await request(`/uploads/${wrongId}`, {
              method: "PUT",
              headers: { "Upload-Offset": "0" },
              body: await bytes.arrayBuffer(),
            })
          ).status,
        ).toBe(200);
        expect(
          (await post(`/uploads/${wrongId}/finish`, { sha256: hash })).status,
        ).toBe(422);
      }
      const { id } = uploadSlot.parse(
        await (await post("/uploads", metadata)).json(),
      );
      const append = async (offset: number, end: number) =>
        request(`/uploads/${id}`, {
          method: "PUT",
          headers: { "Upload-Offset": String(offset) },
          body: await bytes.slice(offset, end).arrayBuffer(),
        });
      const middle = Math.floor(bytes.size / 2);
      expect((await append(0, middle)).status).toBe(200);
      expect(
        uploadSlot.parse(await (await post("/uploads", metadata)).json()),
      ).toEqual({ id, offset: middle });
      expect((await append(middle, bytes.size)).status).toBe(200);
      const finish = await post(`/uploads/${id}/finish`, { sha256: hash });
      expect(await finish.json()).toEqual({ id });

      const original = await request(`/clips/${id}/media/original`, {
        method: "HEAD",
      });
      expect(original.status).toBe(200);
      expect(original.headers.get("Content-Type")).toBe(mime);
      expect(original.headers.get("Content-Length")).toBe(String(bytes.size));
      const range = await request(`/clips/${id}/media/original`, {
        headers: { Range: "bytes=0-11" },
      });
      expect(range.status).toBe(206);
      expect(Buffer.from(await range.arrayBuffer())).toEqual(
        Buffer.from(await bytes.slice(0, 12).arrayBuffer()),
      );

      const lease = z.object({
        job: z.object({
          id: z.uuid(),
          token: z.uuid(),
          treatment: z.object({
            preset: z.enum(["crop", "blur_fit"]),
            cropX: z.number(),
          }),
        }),
      });
      const { job } = lease.parse(
        await (
          await post("/worker/claim", {
            name: "fixture-mac",
            audioNormalization: true,
          })
        ).json(),
      );
      const route = `/worker/jobs/${job.id}`;
      const headers = { "X-Lease-Token": job.token };
      const leasedSource = await request(`${route}/original`, { headers });
      expect(leasedSource.status).toBe(200);
      // The current Mac worker saves the input under this name, regardless of its container.
      const workerInput = join(data, "original.mp4");
      await Bun.write(workerInput, leasedSource);
      expect(await sha256(workerInput)).toBe(hash);
      const output = join(data, "vertical.mp4");
      await capture(renderArgs(workerInput, output, job.treatment, "libx264"));
      expect(await probe(output)).toMatchObject({
        width: 1080,
        height: 1920,
        codec: "h264",
        hasAudio: true,
      });
      const complete = await request(`${route}/export`, {
        method: "PUT",
        headers: { ...headers, "X-Encoder": "libx264" },
        body: Bun.file(output),
      });
      expect(complete.status).toBe(204);
      const exported = await request(`/clips/${id}/media/export`, {
        method: "HEAD",
      });
      expect(exported.status).toBe(200);
      expect(exported.headers.get("Content-Type")).toBe("video/mp4");
    } finally {
      db.$client.close();
      await rm(data, { recursive: true, force: true });
    }
  },
  30_000,
);
