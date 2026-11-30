import { instagram } from "./instagram";
import { tiktok } from "./tiktok";
import type { Adapter, Platform } from "./types";
import { youtube } from "./youtube";

export function createAdapters(
  request: typeof fetch = fetch,
): Record<Platform, Adapter> {
  return {
    youtube: youtube(request),
    tiktok: tiktok(request),
    instagram: instagram(request),
  };
}
