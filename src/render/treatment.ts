import { z } from "zod";
import { units } from "./format-geometry";

export const legacyPresets = ["crop", "blur_fit"] as const;
export const presets = [...legacyPresets, "format"] as const;
const coordinate = z.int().min(0).max(units);
const span = coordinate.min(1);
const sourceRect = z
  .object({ x: coordinate, y: coordinate, width: span, height: span })
  .refine(
    ({ x, y, width, height }) => x + width <= units && y + height <= units,
    "The source crop must fit inside the frame.",
  );
export const videoLayout = z.object({
  gameplay: z.object({ crop: sourceRect, y: coordinate }),
  overlay: z
    .object({ crop: sourceRect, x: coordinate, y: coordinate, width: span })
    .nullable(),
});
const audio = { normalizeAudio: z.boolean().optional() };
export const legacyTreatment = z.object({
  preset: z.enum(legacyPresets),
  cropX: z.number().min(0).max(1).default(0.5),
  ...audio,
});
export const formatTreatment = z.object({
  preset: z.literal("format"),
  layout: videoLayout,
  ...audio,
});
export type Treatment = z.output<
  typeof legacyTreatment | typeof formatTreatment
>;
const even = z.int().min(0).multipleOf(2);
const size = z.object({ width: even.min(2), height: even.min(2) });
const rect = size.extend({ x: even, y: even });
const layer = z.object({ crop: rect, output: rect });
export const renderTreatment = z.discriminatedUnion("preset", [
  legacyTreatment,
  z.object({
    preset: z.literal("format"),
    geometry: z.object({
      source: size,
      gameplay: layer,
      overlay: layer.nullable(),
    }),
    ...audio,
  }),
]);
export type RenderTreatment = z.output<typeof renderTreatment>;
