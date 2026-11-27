import { clamp, lerp, smoothingAlpha } from "./math";
import type { MotorLevels, Settings, TrackerFrame } from "./types";

const PULSE_WEAK_SHARE = 0.6;
const SMART_BED_WEAK = 0.32;
const SMART_BED_STRONG = 0.12;

/**
 * Renders tracker output into continuous dual-motor levels.
 *
 * Strokes become shaped pulse envelopes (instant attack, short hold,
 * exponential decay scaled to the detected period); the intensity envelope
 * becomes a low "bed" of continuous rumble. The planner is ticked at the
 * haptic rate (~60 Hz) independently of the analysis rate, so output stays
 * smooth even when video frames stall.
 */
export class HapticsPlanner {
  private pulseLevel = 0;
  private pulseStrength = 0;
  private pulseHoldUntil = 0;
  private pulseTau = 90;
  private bedLevel = 0;
  private bedTarget = 0;
  private lastTickMs = 0;

  reset() {
    this.pulseLevel = 0;
    this.pulseStrength = 0;
    this.pulseHoldUntil = 0;
    this.bedLevel = 0;
    this.bedTarget = 0;
    this.lastTickMs = 0;
  }

  /** Ingest one analysis frame (at whatever rate analysis runs). */
  onFrame(frame: TrackerFrame, nowMs: number, settings: Settings) {
    if (settings.outputMode === "continuous") {
      this.bedTarget = frame.intensity;
      return;
    }

    this.bedTarget = frame.intensity;
    const stroke = frame.stroke;
    if (!stroke) return;

    const articulation = lerp(1.5, 0.7, clamp(settings.rhythm, 0, 100) / 100);
    const period = frame.periodMs > 0 ? frame.periodMs : 420;
    const holdMs = clamp(period * 0.18, 25, 70) * articulation;
    this.pulseTau = clamp(period * 0.16, 45, 130) * articulation;

    const peak = clamp(Math.pow(stroke.strength, 0.85), 0, 1);
    this.pulseStrength = Math.max(peak, this.pulseLevel);
    this.pulseLevel = this.pulseStrength;
    this.pulseHoldUntil = nowMs + holdMs;
  }

  /** Advance envelopes and return the motor levels for this haptic tick. */
  tick(nowMs: number, settings: Settings): MotorLevels {
    const deltaMs = this.lastTickMs > 0 ? clamp(nowMs - this.lastTickMs, 1, 100) : 16;
    this.lastTickMs = nowMs;

    if (settings.outputMode === "smart" && nowMs > this.pulseHoldUntil) {
      this.pulseLevel *= Math.exp(-deltaMs / this.pulseTau);
      if (this.pulseLevel < 0.004) this.pulseLevel = 0;
    }

    const response = clamp(settings.response, 0, 100) / 100;
    const attackHalfLife = settings.outputMode === "continuous" ? lerp(260, 40, response) : 60;
    const releaseHalfLife = settings.outputMode === "continuous" ? lerp(900, 140, response) : 420;
    const bedAlpha = this.bedTarget > this.bedLevel
      ? smoothingAlpha(deltaMs, attackHalfLife)
      : smoothingAlpha(deltaMs, releaseHalfLife);
    this.bedLevel += (this.bedTarget - this.bedLevel) * bedAlpha;
    if (this.bedLevel < 0.003 && this.bedTarget <= 0) this.bedLevel = 0;

    let strong: number;
    let weak: number;
    if (settings.outputMode === "continuous") {
      strong = this.bedLevel;
      weak = this.bedLevel;
    } else {
      strong = this.pulseLevel + this.bedLevel * SMART_BED_STRONG;
      weak = this.pulseLevel * PULSE_WEAK_SHARE + this.bedLevel * SMART_BED_WEAK;
    }

    return {
      strong: clamp(strong * clamp(settings.strongMotor, 0, 100) / 100, 0, 1),
      weak: clamp(weak * clamp(settings.weakMotor, 0, 100) / 100, 0, 1),
    };
  }
}
