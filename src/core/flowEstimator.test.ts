import { describe, expect, it } from "vitest";
import { FlowEstimator } from "./flowEstimator";

const WIDTH = 128;
const HEIGHT = 72;

/** Smooth band-limited texture so sub-pixel sampling is well defined. */
function texel(x: number, y: number) {
  return (
    128 +
    52 * Math.sin(x * 0.19 + 1.3) +
    34 * Math.sin(x * 0.043 + y * 0.11) +
    30 * Math.sin(y * 0.17 + 0.7) +
    12 * Math.sin((x + y) * 0.31)
  );
}

function frame(shiftX = 0, shiftY = 0) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const value = texel(x - shiftX, y - shiftY);
      const index = (y * WIDTH + x) * 4;
      rgba[index] = value;
      rgba[index + 1] = value;
      rgba[index + 2] = value;
      rgba[index + 3] = 255;
    }
  }
  return rgba;
}

function noiseFrame(seed: number) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  let state = seed;
  for (let index = 0; index < rgba.length; index += 4) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const value = state & 0xff;
    rgba[index] = value;
    rgba[index + 1] = value;
    rgba[index + 2] = value;
    rgba[index + 3] = 255;
  }
  return rgba;
}

describe("FlowEstimator", () => {
  it("reports no motion and high confidence on identical textured frames", () => {
    const estimator = new FlowEstimator(WIDTH, HEIGHT);
    estimator.process(frame());
    const sample = estimator.process(frame());
    expect(Math.abs(sample.dx)).toBeLessThan(0.05);
    expect(Math.abs(sample.dy)).toBeLessThan(0.05);
    expect(sample.activity).toBeLessThan(0.02);
    expect(sample.confidence).toBeGreaterThan(0.5);
  });

  it("recovers an integer shift with the right sign", () => {
    const estimator = new FlowEstimator(WIDTH, HEIGHT);
    estimator.process(frame(0, 0));
    const sample = estimator.process(frame(3, 0));
    expect(sample.dx).toBeGreaterThan(2.5);
    expect(sample.dx).toBeLessThan(3.5);
    expect(Math.abs(sample.dy)).toBeLessThan(0.6);
    expect(sample.cut).toBe(false);
  });

  it("resolves sub-pixel vertical motion", () => {
    const estimator = new FlowEstimator(WIDTH, HEIGHT);
    estimator.process(frame(0, 0));
    const sample = estimator.process(frame(0, 1.5));
    expect(sample.dy).toBeGreaterThan(1.1);
    expect(sample.dy).toBeLessThan(1.9);
  });

  it("tracks alternating motion for oscillation input", () => {
    const estimator = new FlowEstimator(WIDTH, HEIGHT);
    estimator.process(frame(0, 0));
    const down = estimator.process(frame(0, 2.4));
    const up = estimator.process(frame(0, 0.2));
    expect(down.dy).toBeGreaterThan(1.6);
    expect(up.dy).toBeLessThan(-1.4);
  });

  it("flags decorrelated frames as a cut instead of motion", () => {
    const estimator = new FlowEstimator(WIDTH, HEIGHT);
    estimator.process(noiseFrame(1));
    const sample = estimator.process(noiseFrame(99999));
    expect(sample.cut).toBe(true);
    expect(sample.dx).toBe(0);
    expect(sample.dy).toBe(0);
    expect(sample.activity).toBeGreaterThan(0.4);
  });
});
