import { clamp } from "./motionAnalyzer";

export type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type VideoRegionDetection = {
  roi: NormalizedRect | null;
  confidence: number;
  progress: number;
  motionCoverage: number;
};

const COMMON_VIDEO_RATIOS = [16 / 9, 4 / 3, 21 / 9, 3 / 2, 1, 9 / 16];

export class VideoRegionDetector {
  private previous: Uint8Array | null = null;
  private heat: Float32Array;
  private frameCount = 0;
  private stableFrames = 0;
  private filteredCandidate: NormalizedRect | null = null;

  constructor(
    private readonly width: number,
    private readonly height: number,
  ) {
    this.heat = new Float32Array(width * height);
  }

  reset() {
    this.previous = null;
    this.heat.fill(0);
    this.frameCount = 0;
    this.stableFrames = 0;
    this.filteredCandidate = null;
  }

  process(rgba: Uint8ClampedArray): VideoRegionDetection {
    const gray = toGrayscale(rgba, this.width, this.height);
    if (!this.previous) {
      this.previous = gray;
      return { roi: null, confidence: 0, progress: 0.04, motionCoverage: 0 };
    }

    this.frameCount += 1;
    let totalEnergy = 0;
    let activePixels = 0;
    const activeThreshold = 0.035;

    for (let index = 0; index < gray.length; index += 1) {
      const difference = Math.abs(gray[index] - this.previous[index]);
      const motion = clamp((difference - 6) / 42, 0, 1);
      const nextHeat = this.heat[index] * 0.91 + motion * 0.09;
      this.heat[index] = nextHeat;
      totalEnergy += nextHeat;
      if (nextHeat >= activeThreshold) activePixels += 1;
    }
    this.previous = gray;

    const pixelCount = this.width * this.height;
    const motionCoverage = activePixels / pixelCount;
    const candidate = totalEnergy >= pixelCount * 0.012
      ? this.findCandidate(totalEnergy)
      : null;

    if (candidate) {
      if (!this.filteredCandidate) {
        this.filteredCandidate = candidate;
        this.stableFrames = 1;
      } else {
        const similarity = intersectionOverUnion(this.filteredCandidate, candidate);
        this.stableFrames = similarity >= 0.78
          ? Math.min(8, this.stableFrames + 1)
          : Math.max(0, this.stableFrames - 2);
        this.filteredCandidate = blendRect(this.filteredCandidate, candidate, 0.28);
      }
    } else {
      this.stableFrames = Math.max(0, this.stableFrames - 1);
    }

    const area = this.filteredCandidate
      ? this.filteredCandidate.width * this.filteredCandidate.height
      : 0;
    const energyScore = clamp(totalEnergy / (pixelCount * 0.085), 0, 1);
    const areaScore = clamp((area - 0.08) / 0.3, 0, 1);
    const spreadScore = area > 0
      ? clamp(motionCoverage / Math.max(area * 0.38, 0.01), 0, 1)
      : 0;
    const stabilityScore = clamp(this.stableFrames / 5, 0, 1);
    const confidence = clamp(
      energyScore * 0.3 + areaScore * 0.22 + spreadScore * 0.16 + stabilityScore * 0.32,
      0,
      1,
    );
    const progress = clamp(
      Math.max(this.frameCount / 18 * 0.48, confidence * 0.92),
      0.04,
      0.96,
    );
    const isStable =
      this.frameCount >= 8 &&
      this.stableFrames >= 4 &&
      area >= 0.11 &&
      confidence >= 0.58;

    return {
      roi: isStable && this.filteredCandidate
        ? clampRect(this.filteredCandidate)
        : null,
      confidence,
      progress,
      motionCoverage,
    };
  }

  private findCandidate(totalEnergy: number) {
    const columnEnergy = new Float32Array(this.width);
    const rowEnergy = new Float32Array(this.height);

    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        const energy = this.heat[y * this.width + x];
        columnEnergy[x] += energy;
        rowEnergy[y] += energy;
      }
    }

    const left = weightedQuantile(columnEnergy, totalEnergy, 0.025);
    const right = weightedQuantile(columnEnergy, totalEnergy, 0.975);
    const top = weightedQuantile(rowEnergy, totalEnergy, 0.025);
    const bottom = weightedQuantile(rowEnergy, totalEnergy, 0.975);
    const paddingX = Math.max(1, Math.round(this.width * 0.01));
    const paddingY = Math.max(1, Math.round(this.height * 0.012));
    const raw = clampRect({
      x: (left - paddingX) / this.width,
      y: (top - paddingY) / this.height,
      width: (right - left + 1 + paddingX * 2) / this.width,
      height: (bottom - top + 1 + paddingY * 2) / this.height,
    });

    if (raw.width < 0.16 || raw.height < 0.13 || raw.width * raw.height < 0.045) {
      return null;
    }
    return fitCommonVideoRatio(raw);
  }
}

function weightedQuantile(values: Float32Array, total: number, quantile: number) {
  const target = total * quantile;
  let accumulated = 0;
  for (let index = 0; index < values.length; index += 1) {
    accumulated += values[index];
    if (accumulated >= target) return index;
  }
  return values.length - 1;
}

function fitCommonVideoRatio(rect: NormalizedRect) {
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const currentRatio = rect.width / Math.max(rect.height, 0.001);
  let targetRatio = COMMON_VIDEO_RATIOS[0];
  let smallestDistance = Number.POSITIVE_INFINITY;

  for (const ratio of COMMON_VIDEO_RATIOS) {
    const distance = Math.abs(Math.log(currentRatio / ratio));
    if (distance < smallestDistance) {
      smallestDistance = distance;
      targetRatio = ratio;
    }
  }

  let width = rect.width;
  let height = rect.height;
  if (currentRatio < targetRatio) width = height * targetRatio;
  else height = width / targetRatio;

  width = Math.min(width, 1);
  height = Math.min(height, 1);
  return clampRect({
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
  });
}

function blendRect(current: NormalizedRect, next: NormalizedRect, amount: number) {
  return {
    x: current.x + (next.x - current.x) * amount,
    y: current.y + (next.y - current.y) * amount,
    width: current.width + (next.width - current.width) * amount,
    height: current.height + (next.height - current.height) * amount,
  };
}

function intersectionOverUnion(a: NormalizedRect, b: NormalizedRect) {
  const intersectionWidth = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  const intersectionHeight = Math.max(
    0,
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  );
  const intersection = intersectionWidth * intersectionHeight;
  const union = a.width * a.height + b.width * b.height - intersection;
  return union > 0 ? intersection / union : 0;
}

function clampRect(rect: NormalizedRect): NormalizedRect {
  const width = clamp(rect.width, 0.05, 1);
  const height = clamp(rect.height, 0.05, 1);
  return {
    x: clamp(rect.x, 0, 1 - width),
    y: clamp(rect.y, 0, 1 - height),
    width,
    height,
  };
}

function toGrayscale(rgba: Uint8ClampedArray, width: number, height: number) {
  const gray = new Uint8Array(width * height);
  for (let pixel = 0, rgbaIndex = 0; pixel < gray.length; pixel += 1, rgbaIndex += 4) {
    gray[pixel] =
      rgba[rgbaIndex] * 0.299 +
      rgba[rgbaIndex + 1] * 0.587 +
      rgba[rgbaIndex + 2] * 0.114;
  }
  return gray;
}
