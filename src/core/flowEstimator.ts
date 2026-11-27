import { clamp, grayscaleInto } from "./math";
import type { FlowSample } from "./types";

const CUT_ACTIVITY = 0.45;
const CUT_CONFIDENCE = 0.25;

/**
 * Estimates the dominant translation of a region between consecutive frames.
 *
 * Instead of matching 2-D pixel blocks, the frame is collapsed into row and
 * column brightness profiles; each axis shift is then found by correlating the
 * 1-D profiles and refined with parabolic interpolation. This yields smooth
 * sub-pixel velocities at a fraction of the cost of block matching, which is
 * exactly what a rhythm tracker needs as input.
 */
export class FlowEstimator {
  private readonly grayA: Uint8Array;
  private readonly grayB: Uint8Array;
  private readonly rowA: Float32Array;
  private readonly rowB: Float32Array;
  private readonly colA: Float32Array;
  private readonly colB: Float32Array;
  private useA = true;
  private hasPrevious = false;

  constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly searchRadius = 10,
  ) {
    this.grayA = new Uint8Array(width * height);
    this.grayB = new Uint8Array(width * height);
    this.rowA = new Float32Array(height);
    this.rowB = new Float32Array(height);
    this.colA = new Float32Array(width);
    this.colB = new Float32Array(width);
  }

  reset() {
    this.hasPrevious = false;
  }

  process(rgba: Uint8ClampedArray): FlowSample {
    const gray = this.useA ? this.grayA : this.grayB;
    const previousGray = this.useA ? this.grayB : this.grayA;
    const row = this.useA ? this.rowA : this.rowB;
    const previousRow = this.useA ? this.rowB : this.rowA;
    const col = this.useA ? this.colA : this.colB;
    const previousCol = this.useA ? this.colB : this.colA;
    this.useA = !this.useA;

    grayscaleInto(rgba, gray);
    buildProfiles(gray, this.width, this.height, row, col);

    if (!this.hasPrevious) {
      this.hasPrevious = true;
      return { dx: 0, dy: 0, confidence: 0, activity: 0, residual: 0, cut: false };
    }

    let differenceTotal = 0;
    for (let index = 0; index < gray.length; index += 1) {
      differenceTotal += Math.abs(gray[index] - previousGray[index]);
    }
    const activity = clamp(differenceTotal / gray.length / 32, 0, 1);

    const horizontal = estimateShift(col, previousCol, Math.min(this.searchRadius, this.width >> 2));
    const vertical = estimateShift(row, previousRow, Math.min(this.searchRadius, this.height >> 2));
    const confidence = clamp(Math.max(horizontal.confidence, vertical.confidence), 0, 1);
    const residual = clamp((horizontal.matchError + vertical.matchError) / 2 / 20, 0, 1);
    const cut = activity > CUT_ACTIVITY && confidence < CUT_CONFIDENCE;

    if (cut) {
      // A hard cut breaks temporal continuity: report no motion so the
      // tracker does not treat the content change as a giant stroke.
      return { dx: 0, dy: 0, confidence: 0, activity, residual: 1, cut: true };
    }

    // estimateShift finds the lag mapping current onto previous; content that
    // moved by +s matches at lag -s, so negate to report motion direction.
    return {
      dx: -horizontal.shift,
      dy: -vertical.shift,
      confidence,
      activity,
      residual,
      cut: false,
    };
  }
}

function buildProfiles(
  gray: Uint8Array,
  width: number,
  height: number,
  row: Float32Array,
  col: Float32Array,
) {
  col.fill(0);
  for (let y = 0; y < height; y += 1) {
    let rowTotal = 0;
    const offset = y * width;
    for (let x = 0; x < width; x += 1) {
      const value = gray[offset + x];
      rowTotal += value;
      col[x] += value;
    }
    row[y] = rowTotal / width;
  }
  for (let x = 0; x < width; x += 1) col[x] /= height;

  smoothAndCenter(row);
  smoothAndCenter(col);
}

/** In-place 1-2-1 smoothing followed by mean removal (flicker robustness). */
function smoothAndCenter(profile: Float32Array) {
  let previous = profile[0];
  let total = 0;
  for (let index = 0; index < profile.length; index += 1) {
    const current = profile[index];
    const next = index + 1 < profile.length ? profile[index + 1] : current;
    const smoothed = (previous + current * 2 + next) / 4;
    previous = current;
    profile[index] = smoothed;
    total += smoothed;
  }
  const mean = total / profile.length;
  for (let index = 0; index < profile.length; index += 1) profile[index] -= mean;
}

type ShiftEstimate = {
  shift: number;
  confidence: number;
  matchError: number;
};

function estimateShift(
  current: Float32Array,
  previous: Float32Array,
  radius: number,
): ShiftEstimate {
  const lagCount = radius * 2 + 1;
  const errors = new Float32Array(lagCount);
  let best = 0;
  let bestError = Number.POSITIVE_INFINITY;
  let errorTotal = 0;

  // Visit lags ordered by |lag| so ties resolve toward the smaller shift.
  for (let step = 0; step <= radius; step += 1) {
    for (const lag of step === 0 ? [0] : [-step, step]) {
      const error = profileError(current, previous, lag);
      errors[lag + radius] = error;
      errorTotal += error;
      if (error < bestError) {
        bestError = error;
        best = lag;
      }
    }
  }

  const meanError = errorTotal / lagCount;
  const confidence = meanError > 0.001 ? clamp((meanError - bestError) / meanError, 0, 1) : 0;

  let shift = best;
  const left = errors[best - 1 + radius];
  const right = errors[best + 1 + radius];
  if (Math.abs(best) < radius && Number.isFinite(left) && Number.isFinite(right)) {
    const curvature = left - 2 * bestError + right;
    if (curvature > 1e-4) {
      shift += clamp((0.5 * (left - right)) / curvature, -0.5, 0.5);
    }
  }

  return { shift, confidence, matchError: bestError };
}

/** Mean absolute difference between `current[i]` and `previous[i + lag]`. */
function profileError(current: Float32Array, previous: Float32Array, lag: number) {
  const start = Math.max(0, -lag);
  const end = Math.min(current.length, previous.length - lag);
  let total = 0;
  let count = 0;
  for (let index = start; index < end; index += 1) {
    total += Math.abs(current[index] - previous[index + lag]);
    count += 1;
  }
  return count > 0 ? total / count : Number.POSITIVE_INFINITY;
}
