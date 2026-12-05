import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import {
  videoFormats,
  type FormatReference,
  type FormatSource,
} from "../db/schema";
import {
  formatGeometry,
  type Size,
  type VideoLayout,
} from "../render/format-geometry";
import { videoLayout } from "../render/treatment";
import { copyName } from "./copy-name";
import { Problem, requireValue } from "./errors";

const formatFields = {
  name: z.string().trim().min(1).max(64),
  layout: videoLayout,
};
export const formatAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), ...formatFields }),
  z.object({ action: z.literal("update"), id: z.uuid(), ...formatFields }),
  z.object({ action: z.literal("delete"), id: z.uuid() }),
  z.object({ action: z.literal("duplicate"), id: z.uuid() }),
]);

export function listVideoFormats(db: Pick<Db, "select">) {
  return db.select().from(videoFormats).orderBy(asc(videoFormats.name)).all();
}
export function displayedFormat(
  choices: ReturnType<typeof listVideoFormats>,
  source: FormatSource | null,
  layout: VideoLayout | null,
): FormatReference | null {
  if (source) return source.id === null ? null : source;
  if (!layout) return null;
  const matching = choices.filter(
    (choice) => JSON.stringify(choice.layout) === JSON.stringify(layout),
  );
  return matching.length === 1 ? matching[0] : null;
}

export function selectedFormat(
  db: Pick<Db, "select">,
  id: string,
  previous: FormatSource | null,
): FormatSource {
  if (!id) return { id: null };
  if (previous?.id === id) return previous;
  const source = db
    .select()
    .from(videoFormats)
    .where(eq(videoFormats.id, id))
    .get();
  if (!source)
    throw new Problem(
      "That video format is no longer available. Pick a format again.",
      409,
    );
  return { id: source.id, name: source.name };
}

export function geometryFor(layout: VideoLayout, size: Size) {
  try {
    return formatGeometry(layout, size);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new Problem(error.message);
  }
}

export function writeVideoFormat(
  db: Db,
  size: Size,
  action: z.infer<typeof formatAction>,
) {
  if (action.action === "delete") {
    const deleted = db
      .delete(videoFormats)
      .where(eq(videoFormats.id, action.id))
      .returning({ id: videoFormats.id })
      .get();
    return { deleted: requireValue(deleted, "Video format not found.").id };
  }
  if (action.action !== "duplicate") geometryFor(action.layout, size);
  return db.transaction(
    (tx) => {
      const named = (name: string) =>
        tx
          .select({ id: videoFormats.id })
          .from(videoFormats)
          .where(eq(videoFormats.name, name))
          .get();
      if (action.action === "duplicate") {
        const source = requireValue(
          tx
            .select()
            .from(videoFormats)
            .where(eq(videoFormats.id, action.id))
            .get(),
          "Video format not found.",
        );
        const name = copyName(source.name, (candidate) => !!named(candidate));
        const format = tx
          .insert(videoFormats)
          .values({ id: crypto.randomUUID(), name, layout: source.layout })
          .returning()
          .get();
        return { format: requireValue(format, "Video format not found.") };
      }
      const { name, layout } = action;
      const existing = named(name);
      if (existing && (action.action !== "update" || existing.id !== action.id))
        throw new Problem("A video format already has this name.", 409);
      const row =
        action.action === "save"
          ? tx
              .insert(videoFormats)
              .values({ id: crypto.randomUUID(), name, layout })
              .returning()
              .get()
          : tx
              .update(videoFormats)
              .set({ name, layout })
              .where(eq(videoFormats.id, action.id))
              .returning()
              .get();
      return { format: requireValue(row, "Video format not found.") };
    },
    { behavior: "immediate" },
  );
}
