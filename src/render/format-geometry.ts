export const units = 10_000;
export const verticalSize = { width: 1080, height: 1920 };

export type Size = { width: number; height: number };
export type Rect = Size & { x: number; y: number };
export type VideoLayout = {
  gameplay: { crop: Rect; y: number };
  overlay: { crop: Rect; x: number; y: number; width: number } | null;
};

const evenFloor = (number: number) => 2 * Math.floor(number / 2);
const evenRound = (number: number) => 2 * Math.round(number / 2);
const fit = (part: number, available: number) =>
  evenRound((part / units) * available);

function pixelCrop(rect: Rect, source: Size): Rect {
  const x = Math.min(source.width - 2, fit(rect.x, source.width));
  const y = Math.min(source.height - 2, fit(rect.y, source.height));
  return {
    x,
    y,
    width: Math.max(2, fit(rect.x + rect.width, source.width) - x),
    height: Math.max(2, fit(rect.y + rect.height, source.height) - y),
  };
}

export function formatGeometry(layout: VideoLayout, size: Size) {
  const source = {
    width: evenFloor(size.width),
    height: evenFloor(size.height),
  };
  if (source.width < 2 || source.height < 2)
    throw new Error("This source is too small for a custom format.");
  const { width, height } = verticalSize;
  const crop = pixelCrop(layout.gameplay.crop, source);
  const gameplayHeight = Math.max(
    2,
    evenRound((width * crop.height) / crop.width),
  );
  if (gameplayHeight > height)
    throw new Error(
      "Widen the gameplay crop or reduce its height to fit the vertical frame.",
    );
  const gameplay = {
    crop,
    output: {
      x: 0,
      y: fit(layout.gameplay.y, height - gameplayHeight),
      width,
      height: gameplayHeight,
    },
  };
  const layer = layout.overlay;
  if (!layer) return { source, gameplay, overlay: null };
  const overlayCrop = pixelCrop(layer.crop, source);
  const overlayWidth = Math.max(
    2,
    Math.min(
      fit(layer.width, width),
      evenFloor((height * overlayCrop.width) / overlayCrop.height),
    ),
  );
  const overlayHeight = Math.max(
    2,
    evenRound((overlayWidth * overlayCrop.height) / overlayCrop.width),
  );
  if (overlayHeight > height)
    throw new Error("Widen the kill-feed crop to fit the vertical frame.");
  return {
    source,
    gameplay,
    overlay: {
      crop: overlayCrop,
      output: {
        x: fit(layer.x, width - overlayWidth),
        y: fit(layer.y, height - overlayHeight),
        width: overlayWidth,
        height: overlayHeight,
      },
    },
  };
}
