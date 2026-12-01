import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capture, renderArgs } from "../src/render/video";

async function fixture(path: string, audio?: string) {
  await capture([
    "ffmpeg",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=size=160x90:rate=5",
    ...(audio ? ["-f", "lavfi", "-i", audio] : []),
    "-t",
    "2",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    path,
  ]);
}

function render(input: string, output: string, normalizeAudio: boolean) {
  const treatment = { preset: "crop", cropX: 0.5, normalizeAudio } as const;
  return capture(renderArgs(input, output, treatment, "libx264"));
}

async function integratedLoudness(path: string) {
  const measurements = await capture([
    "ffmpeg",
    "-v",
    "error",
    "-i",
    path,
    "-map",
    "0:a:0",
    "-af",
    "ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=-",
    "-f",
    "null",
    "-",
  ]);
  const integrated = [...measurements.matchAll(/lavfi\.r128\.I=([\d.-]+)/g)];
  return Number(integrated.at(-1)?.[1]);
}

test("normalization raises a quiet track toward -16 LUFS only when enabled", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shuclips-audio-"));
  try {
    const input = join(dir, "original.mp4");
    const off = join(dir, "off.mp4");
    const on = join(dir, "on.mp4");
    await fixture(input, "sine=frequency=1000:sample_rate=48000,volume=0.1");
    await render(input, off, false);
    await render(input, on, true);

    const source = await integratedLoudness(input);
    expect(source).toBeLessThan(-35);
    expect(Math.abs((await integratedLoudness(off)) - source)).toBeLessThan(1);
    expect(Math.abs((await integratedLoudness(on)) + 16)).toBeLessThan(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("normalization keeps silent audio quiet and does not add an audio stream", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shuclips-audio-"));
  try {
    const silent = join(dir, "silent.mp4");
    const silentOutput = join(dir, "silent-out.mp4");
    await fixture(silent, "anullsrc=r=48000:cl=mono");
    await render(silent, silentOutput, true);
    expect(await integratedLoudness(silentOutput)).toBeLessThan(-69);

    const video = join(dir, "video.mp4");
    const videoOutput = join(dir, "video-out.mp4");
    await fixture(video);
    await render(video, videoOutput, true);
    const streams = await capture([
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type",
      "-of",
      "csv=p=0",
      videoOutput,
    ]);
    expect(streams.trim()).toBe("video");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
