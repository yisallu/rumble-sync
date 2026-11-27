export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function lerp(from: number, to: number, amount: number) {
  return from + (to - from) * amount;
}

/**
 * Frame-rate independent exponential smoothing coefficient.
 * `halfLifeMs` is the time it takes to close half the remaining distance.
 */
export function smoothingAlpha(deltaMs: number, halfLifeMs: number) {
  if (halfLifeMs <= 0) return 1;
  return 1 - Math.pow(0.5, deltaMs / halfLifeMs);
}

/** Rec.601 luma extraction into a reusable Uint8Array. */
export function grayscaleInto(
  rgba: Uint8ClampedArray,
  target: Uint8Array,
) {
  for (let pixel = 0, rgbaIndex = 0; pixel < target.length; pixel += 1, rgbaIndex += 4) {
    target[pixel] =
      (rgba[rgbaIndex] * 77 + rgba[rgbaIndex + 1] * 150 + rgba[rgbaIndex + 2] * 29) >> 8;
  }
  return target;
}

export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function intersectionOverUnion(a: Rect, b: Rect) {
  const overlapWidth = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  const overlapHeight = Math.max(
    0,
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  );
  const overlap = overlapWidth * overlapHeight;
  const union = a.width * a.height + b.width * b.height - overlap;
  return union > 0 ? overlap / union : 0;
}

export function blendRect(current: Rect, next: Rect, amount: number): Rect {
  return {
    x: lerp(current.x, next.x, amount),
    y: lerp(current.y, next.y, amount),
    width: lerp(current.width, next.width, amount),
    height: lerp(current.height, next.height, amount),
  };
}

/** Keeps a normalized rect inside the unit square with a minimum size. */
export function clampRect(rect: Rect, minSize = 0.05): Rect {
  const width = clamp(rect.width, minSize, 1);
  const height = clamp(rect.height, minSize, 1);
  return {
    x: clamp(rect.x, 0, 1 - width),
    y: clamp(rect.y, 0, 1 - height),
    width,
    height,
  };
}
