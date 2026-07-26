import { clamp, type MotionSample } from "./motionAnalyzer";

export type RhythmConfig = {
  threshold: number;
  sensitivity: number;
  rhythm: number;
};

export type RhythmPulse = {
  trigger: boolean;
  strong: number;
  weak: number;
  duration: number;
  displayIntensity: number;
  cadenceMs: number;
  reason: "none" | "onset" | "reversal" | "impact" | "sustain";
};

export class RhythmEngine {
  private baseline = 0;
  private smoothedEnergy = 0;
  private previousSignal = 0;
  private previousDx = 0;
  private previousDy = 0;
  private lastTime = 0;
  private lastPulseAt = Number.NEGATIVE_INFINITY;
  private cadenceMs = 0;
  private displayIntensity = 0;

  reset() {
    this.baseline = 0;
    this.smoothedEnergy = 0;
    this.previousSignal = 0;
    this.previousDx = 0;
    this.previousDy = 0;
    this.lastTime = 0;
    this.lastPulseAt = Number.NEGATIVE_INFINITY;
    this.cadenceMs = 0;
    this.displayIntensity = 0;
  }

  process(sample: MotionSample, now: number, config: RhythmConfig): RhythmPulse {
    const elapsed = now - this.lastPulseAt;
    const deltaTime = this.lastTime > 0 ? clamp(now - this.lastTime, 12, 120) : 33;
    const rhythm = clamp(config.rhythm / 100, 0, 1);

    // Follow quiet frames quickly, but let the baseline rise slowly during motion.
    const baselineRate = sample.raw < this.baseline ? 0.08 : 0.006;
    this.baseline += (sample.raw - this.baseline) * baselineRate;
    this.smoothedEnergy += (sample.raw - this.smoothedEnergy) * 0.48;

    const adaptiveThreshold = clamp(config.threshold, 0, 0.35) * 0.55;
    const signal = clamp(
      (this.smoothedEnergy - this.baseline - adaptiveThreshold) *
        clamp(config.sensitivity, 0.5, 3) *
        2.4,
      0,
      1,
    );
    const rise = signal - this.previousSignal;
    const xReversal = sample.dx * this.previousDx < 0 && Math.abs(sample.dx - this.previousDx) >= 2;
    const yReversal = sample.dy * this.previousDy < 0 && Math.abs(sample.dy - this.previousDy) >= 2;
    const reversal = (xReversal || yReversal) && signal > 0.075;
    const onset = rise > 0.045 && signal > 0.055;
    const impact = sample.residual > 0.42 && rise > 0.012 && signal > 0.12;

    const minimumInterval = lerp(230, 95, rhythm);
    const sustainedInterval = this.cadenceMs > 0
      ? clamp(this.cadenceMs, minimumInterval, 380)
      : lerp(360, 190, rhythm);
    const sustain = signal > 0.28 && elapsed >= sustainedInterval;

    let reason: RhythmPulse["reason"] = "none";
    if (elapsed >= minimumInterval) {
      if (reversal) reason = "reversal";
      else if (onset) reason = "onset";
      else if (impact) reason = "impact";
      else if (sustain) reason = "sustain";
    }

    let strong = 0;
    let weak = 0;
    let duration = 0;
    const trigger = reason !== "none";
    if (trigger) {
      if (Number.isFinite(this.lastPulseAt)) {
        const interval = now - this.lastPulseAt;
        if (interval >= 80 && interval <= 700) {
          this.cadenceMs = this.cadenceMs > 0
            ? this.cadenceMs * 0.68 + interval * 0.32
            : interval;
        }
      }

      const accent = clamp(
        signal + Math.max(0, rise) * 1.25 + (reversal ? 0.14 : 0) + sample.residual * 0.08,
        0,
        1,
      );
      strong = clamp(Math.pow(accent, 0.82), 0.07, 1);
      weak = clamp(
        strong * (0.45 + Math.max(0, rise) * 1.4) + (reversal ? 0.18 : 0),
        0.06,
        1,
      );
      duration = Math.round(clamp(52 + strong * 88, 52, 140));
      if (this.cadenceMs > 0) {
        duration = Math.min(duration, Math.round(this.cadenceMs * 0.48));
      }
      this.displayIntensity = Math.max(strong, weak);
      this.lastPulseAt = now;
    } else {
      this.displayIntensity *= Math.exp(-deltaTime / 135);
      if (this.displayIntensity < 0.005) this.displayIntensity = 0;
    }

    this.previousSignal = signal;
    this.previousDx = sample.dx;
    this.previousDy = sample.dy;
    this.lastTime = now;

    return {
      trigger,
      strong,
      weak,
      duration,
      displayIntensity: this.displayIntensity,
      cadenceMs: Math.round(this.cadenceMs),
      reason,
    };
  }
}

function lerp(from: number, to: number, amount: number) {
  return from + (to - from) * amount;
}
