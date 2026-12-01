import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, statfsSync } from "node:fs";
import { basename, join } from "node:path";
import { Problem } from "../domain/errors";
import { sourceFormat } from "./source-format";

export const MiB = 1024 * 1024;
export const DAY = 86_400_000;
export const CHUNK_SIZE = 8 * MiB;

export class MediaStore {
  constructor(
    readonly root: string,
    readonly minFree: number,
  ) {
    for (const sub of ["originals", "exports", "thumbs", "staging"]) {
      mkdirSync(join(root, sub), { recursive: true, mode: 0o700 });
    }
  }

  original(id: string) {
    // Keep the on-disk key stable for staged uploads, existing clips, and cleanup. The suffix is not the container type.
    return join(this.root, "originals", `${id}.mp4`);
  }
  staging(id: string) {
    return join(this.root, "staging", `${id}.part`);
  }
  exportPath(clipId: string, version: number) {
    return join(this.root, "exports", `${clipId}-v${version}.mp4`);
  }
  thumbs(id: string) {
    return join(this.root, "thumbs", id);
  }
  thumb(id: string, frame: number) {
    return join(this.thumbs(id), `${frame}.jpg`);
  }

  space() {
    const fs = statfsSync(this.root);
    return { free: fs.bavail * fs.bsize, total: fs.blocks * fs.bsize };
  }
  freeBytes() {
    return this.space().free;
  }

  checkSpace(additional = 0) {
    if (this.freeBytes() - additional < this.minFree)
      throw new Problem("Not enough free disk space.", 507);
  }
}

export function cleanName(name: string) {
  const file = basename(name.replaceAll("\\", "/")).replace(
    /[\x00-\x1f\x7f]/g,
    "",
  );
  if (!file) return "clip.mp4";
  const { extension } = sourceFormat(file);
  const suffix = file.toLowerCase().endsWith(extension)
    ? file.slice(-extension.length)
    : "";
  return file.length > 220 ? file.slice(0, 220 - suffix.length) + suffix : file;
}

export async function sha256(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export function serveFile(
  req: Request,
  path: string,
  type: string,
  download?: string,
) {
  if (!existsSync(path)) throw new Problem("Media not found.", 404);
  const file = Bun.file(path);
  const headers = new Headers({
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (download)
    headers.set("Content-Disposition", `attachment; filename="${download}"`);
  const range = req.headers.get("range");
  let start = 0;
  let end = file.size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match && (match[1] || match[2])) {
      start = match[1]
        ? Number(match[1])
        : Math.max(0, file.size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
    }
    if (
      !match ||
      (!match[1] && !match[2]) ||
      !Number.isSafeInteger(start) ||
      start > end
    ) {
      headers.set("Content-Range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
  }
  headers.set("Content-Length", String(end - start + 1));
  const body =
    req.method === "HEAD" ? null : range ? file.slice(start, end + 1) : file;
  return new Response(body, { status: range ? 206 : 200, headers });
}
