export type MotionSample = {
  raw: number;
  dx: number;
  dy: number;
  confidence: number;
  residual: number;
};

export class MotionAnalyzer {
  private previous: Uint8Array | null = null;
  private previousDx = 0;
  private previousDy = 0;

  constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly searchRadius = 4,
    private readonly sampleStep = 2,
  ) {}

  reset() {
    this.previous = null;
    this.previousDx = 0;
    this.previousDy = 0;
  }

  analyze(rgba: Uint8ClampedArray): MotionSample {
    const gray = toGrayscale(rgba, this.width, this.height);
    if (!this.previous) {
      this.previous = gray;
      return { raw: 0, dx: 0, dy: 0, confidence: 0, residual: 0 };
    }

    const zeroScore = this.scoreShift(gray, this.previous, 0, 0);
    let bestScore = zeroScore;
    let bestDx = 0;
    let bestDy = 0;

    for (let dy = -this.searchRadius; dy <= this.searchRadius; dy += 1) {
      for (let dx = -this.searchRadius; dx <= this.searchRadius; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        const score = this.scoreShift(gray, this.previous, dx, dy);
        if (score < bestScore) {
          bestScore = score;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    const confidence = clamp((zeroScore - bestScore) / Math.max(zeroScore, 2), 0, 1);
    const translation = clamp(
      Math.hypot(bestDx, bestDy) / Math.max(this.searchRadius, 1),
      0,
      1,
    );
    const reversal = clamp(
      Math.hypot(bestDx - this.previousDx, bestDy - this.previousDy) /
        Math.max(this.searchRadius * 2, 1),
      0,
      1,
    );
    const residual = clamp(bestScore / 28, 0, 1);

    // Direction reversals carry more weight than smooth camera movement.
    const raw = clamp(
      confidence * (translation * 0.3 + reversal * 0.55) + residual * 0.15,
      0,
      1,
    );

    this.previous = gray;
    this.previousDx = bestDx;
    this.previousDy = bestDy;

    return {
      raw,
      dx: bestDx,
      dy: bestDy,
      confidence,
      residual,
    };
  }

  private scoreShift(
    current: Uint8Array,
    previous: Uint8Array,
    dx: number,
    dy: number,
  ) {
    const margin = this.searchRadius + 1;
    let total = 0;
    let count = 0;

    for (let y = margin; y < this.height - margin; y += this.sampleStep) {
      const previousY = y + dy;
      for (let x = margin; x < this.width - margin; x += this.sampleStep) {
        const previousX = x + dx;
        const currentIndex = y * this.width + x;
        const previousIndex = previousY * this.width + previousX;
        total += Math.abs(current[currentIndex] - previous[previousIndex]);
        count += 1;
      }
    }

    return count === 0 ? 255 : total / count;
  }
}

function toGrayscale(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
) {
  const gray = new Uint8Array(width * height);
  for (let pixel = 0, rgbaIndex = 0; pixel < gray.length; pixel += 1, rgbaIndex += 4) {
    gray[pixel] =
      rgba[rgbaIndex] * 0.299 +
      rgba[rgbaIndex + 1] * 0.587 +
      rgba[rgbaIndex + 2] * 0.114;
  }
  return gray;
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
