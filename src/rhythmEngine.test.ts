import { describe, expect, it } from "vitest";
import { RhythmEngine } from "./rhythmEngine";
import type { MotionSample } from "./motionAnalyzer";

const CONFIG = { threshold: 0.09, sensitivity: 1.5, rhythm: 72 };

function sample(raw: number, dx = 0, dy = 0, residual = 0.1): MotionSample {
  return { raw, dx, dy, residual, confidence: 0.8 };
}

describe("RhythmEngine", () => {
  it("stays silent for stable low-level motion", () => {
    const engine = new RhythmEngine();
    const pulses = [];
    for (let now = 0; now < 2000; now += 33) {
      pulses.push(engine.process(sample(0.025), now, CONFIG));
    }
    expect(pulses.some((pulse) => pulse.trigger)).toBe(false);
  });

  it("turns one sharp onset into one pulse", () => {
    const engine = new RhythmEngine();
    for (let now = 0; now < 300; now += 33) engine.process(sample(0.01), now, CONFIG);
    const onset = engine.process(sample(0.7, 3, 0, 0.5), 330, CONFIG);
    const followUp = engine.process(sample(0.68, 3, 0, 0.4), 363, CONFIG);
    expect(onset.trigger).toBe(true);
    expect(onset.strong).toBeGreaterThan(0.25);
    expect(followUp.trigger).toBe(false);
  });

  it("does not retrigger on every frame during sustained motion", () => {
    const engine = new RhythmEngine();
    let pulseCount = 0;
    for (let now = 0; now <= 1000; now += 33) {
      if (engine.process(sample(0.58, 3, 0, 0.3), now, CONFIG).trigger) pulseCount += 1;
    }
    expect(pulseCount).toBeGreaterThanOrEqual(2);
    expect(pulseCount).toBeLessThanOrEqual(6);
  });

  it("learns the cadence of repeated direction reversals", () => {
    const engine = new RhythmEngine();
    let lastPulse = null;
    let direction = 3;
    for (let now = 0; now <= 1200; now += 30) {
      if (now > 0 && now % 180 === 0) direction *= -1;
      const pulse = engine.process(sample(0.52, direction, 0, 0.25), now, CONFIG);
      if (pulse.trigger) lastPulse = pulse;
    }
    expect(lastPulse).not.toBeNull();
    expect(lastPulse!.cadenceMs).toBeGreaterThanOrEqual(140);
    expect(lastPulse!.cadenceMs).toBeLessThanOrEqual(260);
  });
});
