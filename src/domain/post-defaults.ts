import type { Options, Platform } from "../platforms/types";

export const defaultPostOptions = {
  youtube: { privacy: "public", madeForKids: false },
  instagram: { shareToFeed: true },
  tiktok: {},
} satisfies Record<Platform, Options>;
