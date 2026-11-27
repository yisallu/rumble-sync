import { describe, expect, it } from "vitest";
import { RegionDetector } from "./regionDetector";
import type { NormalizedRect } from "./types";

const WIDTH = 160;
const HEIGHT = 90;

function frame(index: number, region?: NormalizedRect, transient?: NormalizedRect) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const normalizedX = x / WIDTH;
      const normalizedY = y / HEIGHT;
      const inRegion = region &&
        normalizedX >= region.x && normalizedX <= region.x + region.width &&
        normalizedY >= region.y && normalizedY <= region.y + region.height;
      const inTransient = transient &&
        normalizedX >= transient.x && normalizedX <= transient.x + transient.width &&
        normalizedY >= transient.y && normalizedY <= transient.y + transient.height;
      const pixelIndex = (y * WIDTH + x) * 4;
      const base = 28 + ((x * 3 + y * 5) % 16);
      const animated = ((x * 29 + y * 41 + index * 53 + x * y) % 206) + 24;
      const value = inRegion || inTransient ? animated : base;
      rgba[pixelIndex] = value;
      rgba[pixelIndex + 1] = (value * 1.13) % 255;
      rgba[pixelIndex + 2] = (value * 0.87) % 255;
      rgba[pixelIndex + 3] = 255;
    }
  }
  return rgba;
}

function detect(region?: NormalizedRect, transientFrames = 0) {
  const detector = new RegionDetector(WIDTH, HEIGHT);
  let detected = null;
  for (let index = 0; index < 36; index += 1) {
    const transient = index < transientFrames
      ? { x: 0.04, y: 0.05, width: 0.08, height: 0.08 }
      : undefined;
    const result = detector.process(frame(index, region, transient));
    if (result.roi) detected = result;
  }
  return detected;
}

describe("RegionDetector", () => {
  it("does not identify a static desktop as a player", () => {
    expect(detect()).toBeNull();
  });

  it("finds a stable widescreen video region", () => {
    const expected = { x: 0.16, y: 0.18, width: 0.68, height: 0.38 };
    const result = detect(expected);
    expect(result).not.toBeNull();
    expect(result!.confidence).toBeGreaterThan(0.58);
    expect(result!.roi!.x).toBeCloseTo(expected.x, 1);
    expect(result!.roi!.y).toBeCloseTo(expected.y, 1);
    expect(result!.roi!.width).toBeCloseTo(expected.width, 1);
    expect(result!.roi!.height).toBeCloseTo(expected.height, 1);
  });

  it("ignores a small transient animated patch", () => {
    expect(detect(undefined, 5)).toBeNull();
  });

  it("supports portrait video players", () => {
    const expected = { x: 0.36, y: 0.08, width: 0.28, height: 0.76 };
    const result = detect(expected);
    expect(result).not.toBeNull();
    expect(result!.roi!.width / result!.roi!.height).toBeLessThan(0.75);
  });

  it("drops the player signal after the video disappears", () => {
    const detector = new RegionDetector(WIDTH, HEIGHT);
    const region = { x: 0.16, y: 0.18, width: 0.68, height: 0.38 };
    let detected = false;
    for (let index = 0; index < 28; index += 1) {
      if (detector.process(frame(index, region)).roi) detected = true;
    }
    expect(detected).toBe(true);

    let finalResult = detector.process(frame(100));
    for (let index = 0; index < 80; index += 1) {
      finalResult = detector.process(frame(100));
    }
    expect(finalResult.roi).toBeNull();
    expect(finalResult.confidence).toBeLessThan(0.35);
  });
});
