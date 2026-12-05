/** @jsxImportSource hono/jsx */
import { verticalSize } from "../render/format-geometry";

type Insets = readonly [
  top: number,
  right: number,
  bottom: number,
  left: number,
];

const platformAreas = [
  // Meta Reels ad guidance (14% top, 35% bottom, 6% sides), with extra room for the right action rail.
  // https://www.facebook.com/business/ads-guide/update/video/instagram-reels/outcome-engagement
  ["Reels", [269, 192, 672, 65]],
  // TikTok's standard LTR in-feed template, with the widest part of the right rail reserved throughout.
  // https://ads.tiktok.com/help/article/tiktok-auction-in-feed-ads
  ["TikTok", [240, 300, 660, 120]],
  // Google Ads' universal vertical template. The Shorts editor has its own visual guides.
  // https://support.google.com/google-ads/answer/13547298
  ["Shorts", [288, 192, 672, 48]],
] as const satisfies readonly (readonly [string, Insets])[];

const commonArea = platformAreas.reduce<Insets>(
  ([top, right, bottom, left], [, [t, r, b, l]]) => [
    Math.max(top, t),
    Math.max(right, r),
    Math.max(bottom, b),
    Math.max(left, l),
  ],
  [0, 0, 0, 0],
);

export function SafeAreaPicker() {
  const { width, height } = verticalSize;
  const areas = [["All platforms", commonArea], ...platformAreas] as const;
  return (
    <div class="safe-area-controls" data-safe-area-controls="" hidden>
      <label>
        Safe area
        <select data-safe-area-select="" aria-describedby="safe-area-note">
          <option>Off</option>
          {areas.map(([label, [top, right, bottom, left]]) => (
            <option
              key={label}
              data-inset={`${(top / height) * 100}% ${(right / width) * 100}% ${(bottom / height) * 100}% ${(left / width) * 100}%`}
            >
              {label}
            </option>
          ))}
        </select>
      </label>
      <small class="muted" id="safe-area-note" data-safe-area-note="" hidden>
        Varies by device and caption length.
      </small>
    </div>
  );
}
