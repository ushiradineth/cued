import { createHmac, timingSafeEqual } from "node:crypto";

export const LINK_TTL_SECONDS = 2 * 60 * 60;
const pattern =
  /^\/m\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\/(\d{1,12})\/([\w-]{43})\.mp4$/;

function signature(key: Uint8Array, renderId: string, expiry: number) {
  return createHmac("sha256", key)
    .update(`export/${renderId}/${expiry}`)
    .digest("base64url");
}

export function signedPath(key: Uint8Array, renderId: string, now: number) {
  const expiry = Math.floor(now / 1000) + LINK_TTL_SECONDS;
  return `/m/${renderId}/${expiry}/${signature(key, renderId, expiry)}.mp4`;
}

export function verifyLink(key: Uint8Array, path: string, now: number) {
  const match = pattern.exec(path);
  if (!match) return null;
  const [, id, until, tag] = match;
  const expiry = Number(until);
  const seconds = Math.floor(now / 1000);
  if (
    String(expiry) !== until ||
    expiry <= seconds ||
    expiry > seconds + LINK_TTL_SECONDS
  )
    return null;
  return timingSafeEqual(
    Buffer.from(tag),
    Buffer.from(signature(key, id, expiry)),
  )
    ? id
    : null;
}
