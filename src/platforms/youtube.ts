import { z } from "zod";
import {
  bearer,
  id,
  processing,
  read,
  rejected,
  remote,
  requireOk,
  uncertain,
} from "./http";
import {
  PlatformError,
  type Adapter,
  type Delivery,
  type Outcome,
} from "./types";

const uploadPath = "/upload/youtube/v3/videos";
const chunkSize = 8 * 1024 * 1024;
const videoId = z.object({ id });
const videos = z.object({
  items: z.array(
    z.object({
      id,
      status: z.object({ privacyStatus: z.string(), uploadStatus: z.string() }),
      processingDetails: z.object({ processingStatus: z.string() }).optional(),
    }),
  ),
});

function sessionUrl(value: string | null): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      ["https://www.googleapis.com", "https://youtube.googleapis.com"].includes(
        url.origin,
      ) &&
      url.pathname === uploadPath &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.searchParams.get("upload_id")
    )
      return url;
  } catch {
    // Only send OAuth credentials to Google's upload endpoints.
  }
}

function acknowledged(response: Response, size: number): number {
  const range = response.headers.get("Range");
  if (range === null) return 0;
  const match = /^bytes=0-(\d+)$/i.exec(range);
  const offset = match ? Number(match[1]) + 1 : NaN;
  if (!Number.isSafeInteger(offset) || offset >= size || offset <= 0) {
    throw new PlatformError(
      "YouTube returned an invalid resumable upload offset.",
      "needs_check",
    );
  }
  return offset;
}

async function sourceFile(d: Delivery): Promise<Blob> {
  const file = Bun.file(d.path);
  if (!(await file.exists().catch(() => false)) || file.size !== d.size) {
    throw new PlatformError(
      "The YouTube upload file is missing or its size changed.",
    );
  }
  return file;
}

export function youtube(request: typeof fetch): Adapter {
  async function verify(d: Delivery, video: string): Promise<Outcome> {
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.search = new URLSearchParams({
      id: video,
      part: "status,processingDetails",
    }).toString();
    const stage = "YouTube video verification";
    const response = await remote(
      request,
      url,
      { headers: bearer(d.account.accessToken) },
      stage,
    );
    requireOk(response, stage);
    const item = (await read(response, videos, stage)).items.find(
      (entry) => entry.id === video,
    );
    if (!item)
      return processing(
        15_000,
        "YouTube has not returned the uploaded video yet.",
      );
    const state = item.processingDetails?.processingStatus;
    if (
      ["failed", "terminated"].includes(state ?? "") ||
      ["deleted", "failed", "rejected"].includes(item.status.uploadStatus)
    ) {
      throw new PlatformError(
        "YouTube rejected the video or could not process it.",
      );
    }
    if (
      item.status.uploadStatus !== "processed" ||
      (state !== undefined && state !== "succeeded")
    )
      return processing(15_000);
    if (item.status.privacyStatus !== (d.options.privacy ?? "public")) {
      return {
        state: "manual",
        note: "YouTube did not apply the requested visibility. Check the video in YouTube Studio.",
      };
    }
    return {
      state: "published",
      url: `https://www.youtube.com/watch?v=${video}`,
    };
  }

  async function upload(
    d: Delivery,
    session: URL,
    freshFile?: Blob,
  ): Promise<Outcome> {
    const stage = "YouTube resumable upload";
    const headers = bearer(d.account.accessToken);
    async function complete(response: Response): Promise<Outcome> {
      const result = await read(response, videoId, stage);
      d.saveRef(`video:${result.id}`);
      return processing(15_000);
    }
    let offset = 0;
    if (!freshFile) {
      const probe = await remote(
        request,
        session,
        {
          method: "PUT",
          headers: {
            ...headers,
            "Content-Length": "0",
            "Content-Range": `bytes */${d.size}`,
          },
        },
        stage,
      );
      if (probe.ok) return complete(probe);
      if ([404, 410].includes(probe.status))
        return uncertain(
          "YouTube upload session expired; verify in YouTube Studio before retrying.",
        );
      if (probe.status !== 308) requireOk(probe, stage);
      offset = acknowledged(probe, d.size);
    }
    const file = freshFile ?? (await sourceFile(d));
    for (let chunks = 0; chunks < 4; chunks++) {
      const end = Math.min(offset + chunkSize, d.size);
      const response = await remote(
        request,
        session,
        {
          method: "PUT",
          headers: {
            ...headers,
            "Content-Type": "video/mp4",
            "Content-Length": String(end - offset),
            "Content-Range": `bytes ${offset}-${end - 1}/${d.size}`,
          },
          body: file.slice(offset, end),
        },
        stage,
      );
      if (response.ok) return complete(response);
      if ([404, 410].includes(response.status))
        return uncertain(
          "YouTube upload session expired; verify in YouTube Studio before retrying.",
        );
      if (response.status !== 308) requireOk(response, stage);
      const next = acknowledged(response, d.size);
      if (next > end)
        return uncertain(
          "YouTube reported an unexpected resumable upload offset.",
        );
      if (next <= offset) return processing(5_000);
      offset = next;
    }
    return processing(1_000);
  }

  async function run(d: Delivery, start: boolean): Promise<Outcome> {
    const ref = d.ref ?? "";
    if (ref.startsWith("video:")) {
      const video = id.safeParse(ref.slice(6));
      return video.success
        ? verify(d, video.data)
        : uncertain("Invalid YouTube video reference.");
    }
    const savedSession = ref.startsWith("session:")
      ? sessionUrl(ref.slice(8))
      : undefined;
    if (!savedSession && (ref || !start))
      return uncertain("No recoverable YouTube upload session.");
    if (!Number.isSafeInteger(d.size) || d.size <= 0)
      throw new PlatformError("Invalid YouTube upload size.");
    if (savedSession) return upload(d, savedSession);

    const file = await sourceFile(d);
    const privacy = d.options.privacy ?? "public";
    if (!["public", "unlisted", "private"].includes(privacy))
      throw new PlatformError("Invalid YouTube visibility.");
    const url = new URL(uploadPath, "https://www.googleapis.com");
    url.search = new URLSearchParams({
      uploadType: "resumable",
      part: "snippet,status",
    }).toString();
    const stage = "YouTube upload initialization";
    d.saveRef("pending:youtube:init");
    const response = await remote(
      request,
      url,
      {
        method: "POST",
        headers: {
          ...bearer(d.account.accessToken),
          "Content-Type": "application/json",
          "X-Upload-Content-Type": "video/mp4",
          "X-Upload-Content-Length": String(d.size),
        },
        body: JSON.stringify({
          snippet: { title: d.title, description: d.caption },
          status: {
            privacyStatus: privacy,
            selfDeclaredMadeForKids: d.options.madeForKids ?? false,
          },
        }),
      },
      stage,
      true,
    );
    if (rejected(response)) d.saveRef("");
    requireOk(response, stage, true);
    const session = sessionUrl(response.headers.get("Location"));
    if (!session)
      return uncertain(
        "YouTube did not return a usable resumable upload session.",
      );
    d.saveRef(`session:${session.href}`);
    return upload(d, session, file);
  }

  return { send: (d) => run(d, true), check: (d) => run(d, false) };
}
