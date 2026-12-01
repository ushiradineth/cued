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
  units,
  type Rect,
  type Size,
  type VideoLayout,
} from "../render/format-geometry";
import { videoLayout } from "../render/treatment";
import { Problem, requireValue } from "./errors";

const formatFields = {
  name: z.string().trim().min(1).max(64),
  layout: videoLayout,
};
export const formatAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), ...formatFields }),
  z.object({ action: z.literal("update"), id: z.uuid(), ...formatFields }),
  z.object({ action: z.literal("delete"), id: z.uuid() }),
]);

// The three reference layouts use the supplied 1920×1080 recordings.
const portion = (value: number, extent: number) =>
  Math.round((value / extent) * units);
function sourceCrop([x, y, width, height]: [
  number,
  number,
  number,
  number,
]): Rect {
  return {
    x: portion(x, 1920),
    y: portion(y, 1080),
    width: portion(width, 1920),
    height: portion(height, 1080),
  };
}
const starterFormats = [
  {
    id: "overwatch",
    name: "Overwatch 2 · centered feed",
    layout: {
      gameplay: {
        crop: sourceCrop([400, 0, 1120, 1080]),
        y: portion(506, 878),
      },
      overlay: {
        crop: sourceCrop([1424, 74, 480, 206]),
        x: 5000,
        y: portion(164, 1594),
        width: portion(760, 1080),
      },
    },
  },
  {
    id: "league",
    name: "League · wider fight",
    layout: {
      gameplay: {
        crop: sourceCrop([230, 0, 1460, 1080]),
        y: portion(506, 1122),
      },
      overlay: null,
    },
  },
  {
    id: "valorant",
    name: "Valorant · centered feed",
    layout: {
      gameplay: {
        crop: sourceCrop([420, 0, 1080, 1080]),
        y: portion(506, 840),
      },
      overlay: {
        crop: sourceCrop([1456, 86, 454, 178]),
        x: 5000,
        y: portion(164, 1622),
        width: portion(760, 1080),
      },
    },
  },
] satisfies { id: string; name: string; layout: VideoLayout }[];

export function listVideoFormats(db: Pick<Db, "select">) {
  return [
    ...starterFormats.map((format) => ({ ...format, editable: false })),
    ...db
      .select()
      .from(videoFormats)
      .orderBy(asc(videoFormats.name))
      .all()
      .map((format) => ({ ...format, editable: true })),
  ];
}
export function displayedFormat(
  choices: ReturnType<typeof listVideoFormats>,
  source: FormatSource | null,
  layout: VideoLayout | null,
): FormatReference | null {
  if (source)
    return source.id === null
      ? null
      : (choices.find(({ id }) => id === source.id) ?? source);
  if (!layout) return null;
  const matching = choices.filter(
    (choice) =>
      choice.editable &&
      JSON.stringify(choice.layout) === JSON.stringify(layout),
  );
  return matching.length === 1 ? matching[0] : null;
}

export function selectedFormat(
  db: Pick<Db, "select">,
  id: string,
  previous: FormatSource | null,
): FormatSource {
  if (!id) return { id: null };
  const source =
    listVideoFormats(db).find((format) => format.id === id) ??
    (previous?.id === id ? previous : null);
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
  const { name, layout } = action;
  geometryFor(layout, size);
  return db.transaction(
    (tx) => {
      const existing = tx
        .select({ id: videoFormats.id })
        .from(videoFormats)
        .where(eq(videoFormats.name, name))
        .get();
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
      return {
        format: {
          ...requireValue(row, "Video format not found."),
          editable: true,
        },
      };
    },
    { behavior: "immediate" },
  );
}
