import { describe, expect, it } from "vitest";
import { HapticsPlanner } from "./hapticsPlanner";
import type { Settings, TrackerFrame } from "./types";

const SMART: Settings = {
  outputMode: "smart",
  threshold: 9,
  sensitivity: 1.5,
  response: 68,
  rhythm: 72,
  strongMotor: 100,
  weakMotor: 100,
};

const CONTINUOUS: Settings = { ...SMART, outputMode: "continuous" };

function trackerFrame(partial: Partial<TrackerFrame>): TrackerFrame {
  return {
    signal: 0,
    amplitude: 0,
    intensity: 0,
    stroke: null,
    periodMs: 0,
    locked: false,
    ...partial,
  };
}

describe("HapticsPlanner", () => {
  it("turns a stroke into a pulse that decays before the next beat", () => {
    const planner = new HapticsPlanner();
    planner.onFrame(
      trackerFrame({
        stroke: { strength: 0.8, kind: "reversal" },
        periodMs: 300,
        intensity: 0.3,
      }),
      0,
      SMART,
    );

    const first = planner.tick(0, SMART);
    expect(first.strong).toBeGreaterThan(0.6);

    let level = first.strong;
    for (let t = 16; t <= 300; t += 16) {
      level = planner.tick(t, SMART).strong;
    }
    // By the next beat the pulse must have decayed enough to articulate.
    expect(level).toBeLessThan(first.strong * 0.45);
  });

  it("keeps a low continuous bed under smart pulses", () => {
    const planner = new HapticsPlanner();
    planner.onFrame(trackerFrame({ intensity: 1 }), 0, SMART);
    let levels = { strong: 0, weak: 0 };
    for (let t = 0; t <= 1200; t += 16) levels = planner.tick(t, SMART);
    expect(levels.weak).toBeGreaterThan(0.2);
    expect(levels.weak).toBeLessThan(0.45);
    expect(levels.strong).toBeLessThan(0.2);
  });

  it("follows intensity in continuous mode and releases after it drops", () => {
    const planner = new HapticsPlanner();
    planner.onFrame(trackerFrame({ intensity: 0.7 }), 0, CONTINUOUS);
    let levels = { strong: 0, weak: 0 };
    for (let t = 0; t <= 900; t += 16) levels = planner.tick(t, CONTINUOUS);
    expect(levels.strong).toBeGreaterThan(0.5);
    expect(levels.weak).toBeCloseTo(levels.strong, 5);

    planner.onFrame(trackerFrame({ intensity: 0 }), 900, CONTINUOUS);
    for (let t = 916; t <= 2600; t += 16) levels = planner.tick(t, CONTINUOUS);
    expect(levels.strong).toBeLessThan(0.08);
  });

  it("applies per-motor gains", () => {
    const planner = new HapticsPlanner();
    const settings: Settings = { ...SMART, strongMotor: 0, weakMotor: 50 };
    planner.onFrame(
      trackerFrame({ stroke: { strength: 1, kind: "reversal" }, periodMs: 400 }),
      0,
      settings,
    );
    const levels = planner.tick(0, settings);
    expect(levels.strong).toBe(0);
    expect(levels.weak).toBeGreaterThan(0.2);
    expect(levels.weak).toBeLessThanOrEqual(0.5);
  });

  it("goes fully silent after reset", () => {
    const planner = new HapticsPlanner();
    planner.onFrame(
      trackerFrame({ stroke: { strength: 1, kind: "reversal" }, intensity: 1 }),
      0,
      SMART,
    );
    planner.tick(0, SMART);
    planner.reset();
    const levels = planner.tick(16, SMART);
    expect(levels.strong).toBe(0);
    expect(levels.weak).toBe(0);
  });
});
