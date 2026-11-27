import { clamp, smoothingAlpha } from "./math";
import type { FlowSample, StrokeEvent, TrackerFrame } from "./types";

export type TrackerConfig = {
  /** 0..0.3 fraction; motion below this gate is ignored. */
  threshold: number;
  /** 0.5..3 gain when mapping swing amplitude to 0..1 strength. */
  sensitivity: number;
};

const REF_FRAME_MS = 100 / 3;
/** px/frame of axis velocity that maps to full strength at sensitivity 1. */
const REFERENCE_VELOCITY = 3.2;
const MIN_GATE = 0.06;
const GATE_SPAN = 3.0;
const ABSOLUTE_REFRACTORY_MS = 80;
const MIN_PERIOD_MS = 120;
const MAX_PERIOD_MS = 2000;
const LOCK_STROKES = 4;
const LOCK_JITTER = 0.22;
const MAX_PREDICTIONS = 2;

/**
 * Turns per-frame flow samples into discrete "strokes" with a learned rhythm.
 *
 * The tracker projects velocity onto the dominant motion axis (tracked with an
 * exponentially weighted covariance), detects direction reversals with
 * hysteresis, and locks onto the stroke period so pulses stay on beat — even
 * predicting through one or two missed detections.
 */
export class OscillationTracker {
  // Dominant axis estimate (unit vector), biased vertical before evidence.
  private axisX = 0;
  private axisY = 1;
  private covXX = 0.25;
  private covXY = 0;
  private covYY = 1;

  private lastTimeMs = 0;
  private amplitude = 0;
  private noiseFloor = 0;
  private activityLevel = 0;
  private previousActivityLevel = 0;

  private direction = 0;
  private swingPeak = 0;
  private lastStrokeAtMs = Number.NEGATIVE_INFINITY;
  private lastStrokeStrength = 0;
  private periodMs = 0;
  private periodJitter = 1;
  private strokeStreak = 0;
  private predictionStreak = 0;
  private implausibleStreak = 0;

  reset() {
    this.axisX = 0;
    this.axisY = 1;
    this.covXX = 0.25;
    this.covXY = 0;
    this.covYY = 1;
    this.lastTimeMs = 0;
    this.amplitude = 0;
    this.noiseFloor = 0;
    this.activityLevel = 0;
    this.previousActivityLevel = 0;
    this.direction = 0;
    this.swingPeak = 0;
    this.lastStrokeAtMs = Number.NEGATIVE_INFINITY;
    this.lastStrokeStrength = 0;
    this.periodMs = 0;
    this.periodJitter = 1;
    this.strokeStreak = 0;
    this.predictionStreak = 0;
    this.implausibleStreak = 0;
  }

  process(sample: FlowSample, nowMs: number, config: TrackerConfig): TrackerFrame {
    const deltaMs = this.lastTimeMs > 0 ? clamp(nowMs - this.lastTimeMs, 8, 100) : REF_FRAME_MS;
    this.lastTimeMs = nowMs;

    const gate = MIN_GATE + clamp(config.threshold, 0, 0.3) * GATE_SPAN;
    const frameScale = clamp(REF_FRAME_MS / deltaMs, 0.5, 3);
    const reliability = clamp(0.25 + sample.confidence * 1.5, 0, 1);
    const vx = sample.cut ? 0 : sample.dx * frameScale * reliability;
    const vy = sample.cut ? 0 : sample.dy * frameScale * reliability;

    this.updateAxis(vx, vy, gate, deltaMs);
    const signal = vx * this.axisX + vy * this.axisY;
    const magnitude = Math.abs(signal);

    // Fast-attack / slow-release amplitude envelope.
    const envelopeAlpha = magnitude > this.amplitude
      ? smoothingAlpha(deltaMs, 70)
      : smoothingAlpha(deltaMs, 500);
    this.amplitude += (magnitude - this.amplitude) * envelopeAlpha;

    // Adaptive noise floor: rises slowly, falls faster, never above the gate.
    const floorAlpha = magnitude > this.noiseFloor
      ? smoothingAlpha(deltaMs, 4000)
      : smoothingAlpha(deltaMs, 900);
    this.noiseFloor = clamp(
      this.noiseFloor + (magnitude - this.noiseFloor) * floorAlpha,
      0,
      gate,
    );

    this.previousActivityLevel = this.activityLevel;
    this.activityLevel += (sample.activity - this.activityLevel) * smoothingAlpha(deltaMs, 120);

    const effectiveGate = Math.max(gate, this.noiseFloor * 2.2);
    const normalize = (velocity: number) =>
      clamp(
        ((velocity - effectiveGate) * clamp(config.sensitivity, 0.5, 3)) / REFERENCE_VELOCITY,
        0,
        1,
      );

    let stroke: StrokeEvent | null = null;
    if (sample.cut) {
      this.direction = 0;
      this.swingPeak = 0;
    } else {
      stroke = this.detectReversal(signal, magnitude, effectiveGate, nowMs, normalize);
      if (!stroke) {
        stroke = this.detectOnset(nowMs, effectiveGate, config.sensitivity);
      }
      if (!stroke) {
        stroke = this.predictStroke(nowMs, effectiveGate);
      }
    }

    if (stroke) {
      this.registerStroke(stroke, nowMs);
    }
    const locked = this.isLocked(nowMs);
    if (!locked) this.predictionStreak = 0;

    return {
      signal,
      amplitude: this.amplitude,
      intensity: normalize(this.amplitude),
      stroke,
      periodMs: this.periodMs > 0 ? Math.round(this.periodMs) : 0,
      locked,
    };
  }

  private updateAxis(vx: number, vy: number, gate: number, deltaMs: number) {
    const magnitude = Math.hypot(vx, vy);
    if (magnitude < Math.max(gate * 0.5, 0.1)) return;

    const alpha = smoothingAlpha(deltaMs, 1200);
    this.covXX += (vx * vx - this.covXX) * alpha;
    this.covXY += (vx * vy - this.covXY) * alpha;
    this.covYY += (vy * vy - this.covYY) * alpha;

    const angle = 0.5 * Math.atan2(2 * this.covXY, this.covXX - this.covYY);
    let nextX = Math.cos(angle);
    let nextY = Math.sin(angle);
    // The eigenvector's sign is arbitrary; keep temporal continuity.
    if (nextX * this.axisX + nextY * this.axisY < 0) {
      nextX = -nextX;
      nextY = -nextY;
    }
    this.axisX = nextX;
    this.axisY = nextY;
  }

  private detectReversal(
    signal: number,
    magnitude: number,
    gate: number,
    nowMs: number,
    normalize: (velocity: number) => number,
  ): StrokeEvent | null {
    const hysteresis = Math.max(gate * 0.55, 0.05);
    if (magnitude > this.swingPeak) this.swingPeak = magnitude;
    if (magnitude < hysteresis) return null;

    const sign = signal > 0 ? 1 : -1;
    if (this.direction === 0) {
      this.direction = sign;
      this.swingPeak = magnitude;
      return null;
    }
    if (sign === this.direction) return null;

    // Direction reversal confirmed beyond the hysteresis band.
    this.direction = sign;
    const swing = this.swingPeak;
    this.swingPeak = magnitude;
    if (swing < gate || nowMs - this.lastStrokeAtMs < ABSOLUTE_REFRACTORY_MS) return null;

    const strength = Math.max(normalize(swing), 0.12);
    return { strength, kind: "reversal" };
  }

  private detectOnset(
    nowMs: number,
    gate: number,
    sensitivity: number,
  ): StrokeEvent | null {
    if (this.isLocked(nowMs)) return null;
    const sinceLast = nowMs - this.lastStrokeAtMs;
    if (sinceLast < Math.max(220, this.periodMs * 0.6)) return null;

    const rise = this.activityLevel - this.previousActivityLevel;
    const activityGate = 0.055 + gate * 0.08;
    if (this.activityLevel < activityGate || rise < 0.014) return null;

    const strength = clamp(
      (this.activityLevel - activityGate) * 2.6 * clamp(sensitivity, 0.5, 3),
      0.1,
      1,
    );
    return { strength, kind: "onset" };
  }

  private predictStroke(nowMs: number, gate: number): StrokeEvent | null {
    if (!this.isLocked(nowMs) || this.periodMs <= 0) return null;
    if (this.predictionStreak >= MAX_PREDICTIONS) return null;
    if (nowMs - this.lastStrokeAtMs < this.periodMs * 1.3) return null;
    if (this.amplitude < gate * 0.75) return null;

    this.predictionStreak += 1;
    return {
      strength: clamp(this.lastStrokeStrength * 0.7, 0.1, 1),
      kind: "predicted",
    };
  }

  private registerStroke(stroke: StrokeEvent, nowMs: number) {
    const interval = nowMs - this.lastStrokeAtMs;
    if (stroke.kind === "predicted") {
      // Predicted strokes keep the beat alive but must not feed back into the
      // period estimate — they fire late by design.
      this.lastStrokeAtMs = nowMs;
      this.lastStrokeStrength = stroke.strength;
      return;
    }
    if (Number.isFinite(interval) && interval >= MIN_PERIOD_MS && interval <= MAX_PERIOD_MS) {
      const plausible =
        this.periodMs <= 0 ||
        (interval >= this.periodMs * 0.55 && interval <= this.periodMs * 1.8);
      if (plausible) {
        if (this.periodMs > 0) {
          const deviation = Math.abs(interval - this.periodMs) / this.periodMs;
          this.periodJitter += (deviation - this.periodJitter) * 0.35;
          this.periodMs += (interval - this.periodMs) * 0.35;
        } else {
          this.periodMs = interval;
          this.periodJitter = 0.5;
        }
        this.strokeStreak = Math.min(this.strokeStreak + 1, 12);
        this.implausibleStreak = 0;
      } else {
        this.strokeStreak = Math.max(0, this.strokeStreak - 2);
        this.periodJitter = Math.min(1, this.periodJitter + 0.2);
        this.implausibleStreak += 1;
        if (this.implausibleStreak >= 2) {
          // Repeated contradictions mean the seed was wrong (e.g. an early
          // onset stroke): trust the recent evidence and re-seed the period.
          this.periodMs = interval;
          this.periodJitter = 0.5;
          this.strokeStreak = 1;
          this.implausibleStreak = 0;
        }
      }
    } else if (Number.isFinite(interval) && interval > MAX_PERIOD_MS) {
      // Rhythm went away for a while; start over.
      this.strokeStreak = 1;
      this.periodMs = 0;
      this.periodJitter = 1;
      this.implausibleStreak = 0;
    }

    this.predictionStreak = 0;
    this.lastStrokeAtMs = nowMs;
    this.lastStrokeStrength = stroke.strength;
  }

  private isLocked(nowMs: number) {
    return (
      this.periodMs > 0 &&
      this.strokeStreak >= LOCK_STROKES &&
      this.periodJitter < LOCK_JITTER &&
      nowMs - this.lastStrokeAtMs < this.periodMs * 2.4
    );
  }
}
