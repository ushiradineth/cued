import { mkdir } from "node:fs/promises";
import { z } from "zod";
import type { MediaStore } from "../media/store";
import type { Rect } from "./format-geometry";
import type { RenderTreatment } from "./treatment";

export type Encoder = "h264_videotoolbox" | "libx264";

// Target -16 LUFS for social playback with -1.5 dBTP headroom before AAC.
// loudnorm can emit non-finite samples on silence, which AAC rejects.
const audioNormalizationFilter =
  "loudnorm=I=-16:TP=-1.5:LRA=11,aeval='if(isnan(val(ch))+isinf(val(ch)),0,val(ch))':c=same";

export async function capture(argv: string[], timeoutMs = 60_000) {
  const proc = Bun.spawn(argv, {
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0)
    throw new Error(
      stderr.trim().split("\n").slice(-4).join("\n") ||
        `${argv[0]} exited ${code}`,
    );
  return stdout;
}

const probeResult = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string(),
      codec_name: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      avg_frame_rate: z.string().optional(),
      sample_aspect_ratio: z.string().optional(),
      side_data_list: z
        .array(z.object({ rotation: z.number().optional() }))
        .optional(),
      disposition: z.object({ attached_pic: z.number().optional() }).optional(),
    }),
  ),
  format: z.object({
    duration: z.coerce.number().positive().finite(),
    format_name: z.string(),
  }),
});

export async function probe(path: string) {
  const result = probeResult.parse(
    JSON.parse(
      await capture(
        [
          "ffprobe",
          "-v",
          "error",
          "-show_format",
          "-show_streams",
          "-of",
          "json",
          path,
        ],
        15_000,
      ),
    ),
  );
  const video = result.streams.find(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  if (!video?.width || !video.height) throw new Error("No video stream found.");
  const [rate, scale] = (video.avg_frame_rate ?? "0/1").split("/").map(Number);
  const fps = rate / scale;
  if (!Number.isFinite(fps) || fps <= 0)
    throw new Error("Video frame rate could not be read.");
  const rotation =
    video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
  const swapped = Math.abs(rotation % 180) === 90;
  const [sarWidth = 1, sarHeight = 1] = (video.sample_aspect_ratio ?? "1:1")
    .split(":")
    .map(Number);
  const sar = sarWidth > 0 && sarHeight > 0 ? sarWidth / sarHeight : 1;
  return {
    duration: result.format.duration,
    width: Math.max(
      2,
      Math.round(swapped ? video.height / sar : video.width * sar),
    ),
    height: swapped ? video.width : video.height,
    fps,
    codec: video.codec_name,
    hasAudio: result.streams.some((s) => s.codec_type === "audio"),
    format: result.format.format_name,
  };
}

export async function detectEncoder(): Promise<Encoder> {
  const supported = await capture(
    ["ffmpeg", "-hide_banner", "-encoders"],
    10_000,
  );
  if (supported.includes(" h264_videotoolbox ")) return "h264_videotoolbox";
  if (supported.includes(" libx264 ")) return "libx264";
  throw new Error("ffmpeg needs h264_videotoolbox or libx264.");
}

function videoFilter(treatment: RenderTreatment) {
  const square = "scale=trunc(iw*sar/2)*2:ih,setsar=1";
  const bg =
    "scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=12:2,eq=brightness=-0.13,scale=1080:1920,setsar=1";
  if (treatment.preset === "format") {
    const { source, gameplay, overlay } = treatment.geometry;
    const layer = (crop: Rect, output: Rect) =>
      `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=${output.width}:${output.height},setsar=1`;
    const fitted = `scale=${source.width}:${source.height},setsar=1,split=${overlay ? "3[bg][fg][hud]" : "2[bg][fg]"};[bg]${bg}[back];[fg]${layer(gameplay.crop, gameplay.output)}[front];[back][front]overlay=${gameplay.output.x}:${gameplay.output.y}`;
    return overlay
      ? `${fitted}[game];[hud]${layer(overlay.crop, overlay.output)}[feed];[game][feed]overlay=${overlay.output.x}:${overlay.output.y}`
      : fitted;
  }
  if (treatment.preset === "crop") {
    const x = Math.max(0, Math.min(1, treatment.cropX));
    return `${square},crop='trunc(min(iw,ih*9/16)/2)*2':'trunc(min(ih,iw*16/9)/2)*2':'(iw-ow)*${x}':'(ih-oh)/2',scale=1080:1920,setsar=1`;
  }
  return `${square},split[bg][fg];[bg]${bg}[back];[fg]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[front];[back][front]overlay=(W-w)/2:(H-h)/2`;
}

export function renderArgs(
  input: string,
  output: string,
  treatment: RenderTreatment,
  encoder: Encoder,
) {
  return [
    "ffmpeg",
    "-hide_banner",
    "-v",
    "error",
    "-nostdin",
    "-y",
    "-i",
    input,
    "-filter_complex",
    `[0:V:0]${videoFilter(treatment)}[vertical]`,
    "-map",
    "[vertical]",
    "-map",
    "0:a:0?",
    "-map_metadata",
    "-1",
    "-c:v",
    encoder,
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-fpsmax",
    "60",
    ...(encoder === "libx264"
      ? ["-preset", "fast", "-crf", "19", "-maxrate", "16M", "-bufsize", "24M"]
      : ["-b:v", "12M", "-maxrate", "16M", "-bufsize", "24M"]),
    // An output audio filter only runs if the optional audio map matched.
    ...(treatment.normalizeAudio ? ["-af", audioNormalizationFilter] : []),
    "-c:a",
    "aac",
    "-ar",
    "48000",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    output,
  ];
}

export async function makeThumbnails(
  media: MediaStore,
  clip: { id: string; duration: number },
) {
  await mkdir(media.thumbs(clip.id), { recursive: true });
  for (let frame = 0; frame < 5; frame++) {
    await capture(
      [
        "ffmpeg",
        "-hide_banner",
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-ss",
        String((clip.duration * (frame + 1)) / 6),
        "-i",
        media.original(clip.id),
        "-map",
        "0:V:0",
        "-frames:v",
        "1",
        "-vf",
        "scale=480:-2",
        media.thumb(clip.id, frame),
      ],
      25_000,
    );
  }
}
