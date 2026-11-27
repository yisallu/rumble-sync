import { describe, expect, it } from "vitest";
import { OscillationTracker } from "./oscillationTracker";
import type { FlowSample, TrackerFrame } from "./types";

const CONFIG = { threshold: 0.09, sensitivity: 1.5 };
const FRAME_MS = 100 / 3;

function flow(partial: Partial<FlowSample>): FlowSample {
  return {
    dx: 0,
    dy: 0,
    confidence: 0.8,
    activity: 0.25,
    residual: 0.1,
    cut: false,
    ...partial,
  };
}

function runSine(
  tracker: OscillationTracker,
  {
    amplitude,
    periodMs,
    durationMs,
    axis = "y",
    startMs = 0,
  }: { amplitude: number; periodMs: number; durationMs: number; axis?: "x" | "y"; startMs?: number },
) {
  const frames: TrackerFrame[] = [];
  for (let t = startMs; t < startMs + durationMs; t += FRAME_MS) {
    const velocity = amplitude * Math.sin((2 * Math.PI * t) / periodMs);
    const sample = axis === "y" ? flow({ dy: velocity }) : flow({ dx: velocity });
    frames.push(tracker.process(sample, t, CONFIG));
  }
  return frames;
}

describe("OscillationTracker", () => {
  it("stays silent on sub-threshold noise", () => {
    const tracker = new OscillationTracker();
    let state = 7;
    const strokes = [];
    for (let t = 0; t < 4000; t += FRAME_MS) {
      state = (state * 1664525 + 1013904223) >>> 0;
      const noise = ((state & 0xffff) / 0xffff - 0.5) * 0.24;
      const result = tracker.process(flow({ dy: noise, activity: 0.02 }), t, CONFIG);
      if (result.stroke) strokes.push(result.stroke);
    }
    expect(strokes).toHaveLength(0);
  });

  it("fires one stroke per direction reversal and locks the rhythm", () => {
    const tracker = new OscillationTracker();
    const frames = runSine(tracker, { amplitude: 2.5, periodMs: 600, durationMs: 4800 });
    const strokes = frames.filter((frame) => frame.stroke);
    // Velocity reverses twice per position cycle: 4800ms / 300ms = 16 ideal.
    expect(strokes.length).toBeGreaterThanOrEqual(11);
    expect(strokes.length).toBeLessThanOrEqual(20);

    const last = frames[frames.length - 1];
    expect(last.locked).toBe(true);
    expect(last.periodMs).toBeGreaterThanOrEqual(230);
    expect(last.periodMs).toBeLessThanOrEqual(380);
  });

  it("adapts its axis to horizontal oscillation", () => {
    const tracker = new OscillationTracker();
    const frames = runSine(tracker, {
      amplitude: 2.5,
      periodMs: 600,
      durationMs: 5000,
      axis: "x",
    });
    const strokes = frames.filter((frame) => frame.stroke);
    expect(strokes.length).toBeGreaterThanOrEqual(8);
    expect(frames[frames.length - 1].locked).toBe(true);
  });

  it("predicts at most two strokes after motion stops, then unlocks", () => {
    const tracker = new OscillationTracker();
    runSine(tracker, { amplitude: 2.6, periodMs: 500, durationMs: 4000 });

    let predicted = 0;
    let lastFrame: TrackerFrame | null = null;
    for (let t = 4000; t < 7000; t += FRAME_MS) {
      lastFrame = tracker.process(flow({ dy: 0, activity: 0.02 }), t, CONFIG);
      if (lastFrame.stroke?.kind === "predicted") predicted += 1;
      else if (lastFrame.stroke) throw new Error("unexpected real stroke without motion");
    }
    expect(predicted).toBeLessThanOrEqual(2);
    expect(lastFrame!.locked).toBe(false);
    expect(lastFrame!.intensity).toBeLessThan(0.05);
  });

  it("fires an onset for a sudden non-oscillatory burst", () => {
    const tracker = new OscillationTracker();
    for (let t = 0; t < 1000; t += FRAME_MS) {
      tracker.process(flow({ activity: 0.02 }), t, CONFIG);
    }
    const strokes = [];
    for (let t = 1000; t < 2000; t += FRAME_MS) {
      const result = tracker.process(flow({ activity: 0.5 }), t, CONFIG);
      if (result.stroke) strokes.push(result.stroke);
    }
    expect(strokes.length).toBeGreaterThanOrEqual(1);
    expect(strokes.length).toBeLessThanOrEqual(3);
    expect(strokes[0].kind).toBe("onset");
  });

  it("ignores scene cuts", () => {
    const tracker = new OscillationTracker();
    runSine(tracker, { amplitude: 2.5, periodMs: 600, durationMs: 2000 });
    const result = tracker.process(
      flow({ dy: 9, activity: 1, residual: 1, cut: true }),
      2000,
      CONFIG,
    );
    expect(result.stroke).toBeNull();
    expect(result.signal).toBe(0);
  });
});
