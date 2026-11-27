import { blendRect, clamp, clampRect, grayscaleInto, intersectionOverUnion } from "./math";
import type { NormalizedRect } from "./types";

export type RegionDetection = {
  roi: NormalizedRect | null;
  confidence: number;
  progress: number;
  motionCoverage: number;
};

const COMMON_VIDEO_RATIOS = [16 / 9, 4 / 3, 21 / 9, 3 / 2, 1, 9 / 16];
const HEAT_DECAY = 0.91;
const HEAT_GAIN = 1 - HEAT_DECAY;
const ACTIVE_HEAT = 0.035;
const MIN_TOTAL_ENERGY_PER_PIXEL = 0.012;
const STABLE_IOU = 0.78;

/**
 * Finds the on-screen video player by accumulating a motion heat map and
 * fitting a stable rectangle (snapped to common video aspect ratios) around
 * the sustained activity.
 */
export class RegionDetector {
  private readonly gray: Uint8Array;
  private readonly previous: Uint8Array;
  private readonly heat: Float32Array;
  private readonly columnEnergy: Float32Array;
  private readonly rowEnergy: Float32Array;
  private hasPrevious = false;
  private frameCount = 0;
  private stableFrames = 0;
  private candidate: NormalizedRect | null = null;

  constructor(
    private readonly width: number,
    private readonly height: number,
  ) {
    this.gray = new Uint8Array(width * height);
    this.previous = new Uint8Array(width * height);
    this.heat = new Float32Array(width * height);
    this.columnEnergy = new Float32Array(width);
    this.rowEnergy = new Float32Array(height);
  }

  reset() {
    this.hasPrevious = false;
    this.heat.fill(0);
    this.frameCount = 0;
    this.stableFrames = 0;
    this.candidate = null;
  }

  process(rgba: Uint8ClampedArray): RegionDetection {
    grayscaleInto(rgba, this.gray);
    if (!this.hasPrevious) {
      this.previous.set(this.gray);
      this.hasPrevious = true;
      return { roi: null, confidence: 0, progress: 0.04, motionCoverage: 0 };
    }

    this.frameCount += 1;
    let totalEnergy = 0;
    let activePixels = 0;
    for (let index = 0; index < this.gray.length; index += 1) {
      const difference = Math.abs(this.gray[index] - this.previous[index]);
      const motion = clamp((difference - 6) / 42, 0, 1);
      const nextHeat = this.heat[index] * HEAT_DECAY + motion * HEAT_GAIN;
      this.heat[index] = nextHeat;
      totalEnergy += nextHeat;
      if (nextHeat >= ACTIVE_HEAT) activePixels += 1;
    }
    this.previous.set(this.gray);

    const pixelCount = this.width * this.height;
    const motionCoverage = activePixels / pixelCount;
    const nextCandidate = totalEnergy >= pixelCount * MIN_TOTAL_ENERGY_PER_PIXEL
      ? this.fitCandidate(totalEnergy)
      : null;

    if (nextCandidate) {
      if (!this.candidate) {
        this.candidate = nextCandidate;
        this.stableFrames = 1;
      } else {
        const similarity = intersectionOverUnion(this.candidate, nextCandidate);
        this.stableFrames = similarity >= STABLE_IOU
          ? Math.min(8, this.stableFrames + 1)
          : Math.max(0, this.stableFrames - 2);
        this.candidate = blendRect(this.candidate, nextCandidate, 0.28);
      }
    } else {
      this.stableFrames = Math.max(0, this.stableFrames - 1);
    }

    const area = this.candidate ? this.candidate.width * this.candidate.height : 0;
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
      Math.max((this.frameCount / 18) * 0.48, confidence * 0.92),
      0.04,
      0.96,
    );
    const isStable =
      this.frameCount >= 8 &&
      this.stableFrames >= 4 &&
      area >= 0.11 &&
      confidence >= 0.58;

    return {
      roi: isStable && this.candidate ? clampRect(this.candidate) : null,
      confidence,
      progress,
      motionCoverage,
    };
  }

  /** Bounding box holding 95% of the heat energy, snapped to a video ratio. */
  private fitCandidate(totalEnergy: number): NormalizedRect | null {
    this.columnEnergy.fill(0);
    this.rowEnergy.fill(0);
    for (let y = 0; y < this.height; y += 1) {
      let rowTotal = 0;
      const offset = y * this.width;
      for (let x = 0; x < this.width; x += 1) {
        const energy = this.heat[offset + x];
        this.columnEnergy[x] += energy;
        rowTotal += energy;
      }
      this.rowEnergy[y] = rowTotal;
    }

    const left = weightedQuantile(this.columnEnergy, totalEnergy, 0.025);
    const right = weightedQuantile(this.columnEnergy, totalEnergy, 0.975);
    const top = weightedQuantile(this.rowEnergy, totalEnergy, 0.025);
    const bottom = weightedQuantile(this.rowEnergy, totalEnergy, 0.975);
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
    return snapToVideoRatio(raw);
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

function snapToVideoRatio(rect: NormalizedRect): NormalizedRect {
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
