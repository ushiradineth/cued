import type { Options, Platform } from "../platforms/types";

export const defaultPostOptions = {
  youtube: { privacy: "public", madeForKids: false },
  instagram: { shareToFeed: true },
  tiktok: {},
} as const satisfies Record<Platform, Options>;
