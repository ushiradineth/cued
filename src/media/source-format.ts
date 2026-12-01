export const sourceFormats = [
  { extension: ".mp4", mime: "video/mp4", demuxer: "mp4" },
  { extension: ".mov", mime: "video/quicktime", demuxer: "mov" },
  { extension: ".mkv", mime: "video/x-matroska", demuxer: "matroska" },
] as const;

export function sourceFormat(name: string) {
  const lower = name.toLowerCase();
  return (
    sourceFormats.find(({ extension }) => lower.endsWith(extension)) ??
    sourceFormats[0]
  );
}
