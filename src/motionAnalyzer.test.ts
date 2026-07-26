import { describe, expect, it } from "vitest";
import { MotionAnalyzer } from "./motionAnalyzer";

const WIDTH = 48;
const HEIGHT = 32;

function frame(shiftX = 0, shiftY = 0) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const sourceX = x - shiftX;
      const sourceY = y - shiftY;
      const index = (y * WIDTH + x) * 4;
      const texture =
        sourceX >= 0 && sourceY >= 0
          ? ((sourceX * 37 + sourceY * 61 + sourceX * sourceY * 7) % 211) + 22
          : 0;
      rgba[index] = texture;
      rgba[index + 1] = texture;
      rgba[index + 2] = texture;
      rgba[index + 3] = 255;
    }
  }
  return rgba;
}

describe("MotionAnalyzer", () => {
  it("stays quiet on identical frames", () => {
    const analyzer = new MotionAnalyzer(WIDTH, HEIGHT, 4, 2);
    analyzer.analyze(frame());
    const sample = analyzer.analyze(frame());
    expect(sample.raw).toBeLessThan(0.02);
  });

  it("reacts more strongly when movement reverses direction", () => {
    const analyzer = new MotionAnalyzer(WIDTH, HEIGHT, 4, 2);
    analyzer.analyze(frame());
    analyzer.analyze(frame(3, 0));
    const smoothMove = analyzer.analyze(frame(6, 0));
    const reversal = analyzer.analyze(frame(3, 0));
    expect(smoothMove.raw).toBeGreaterThan(0.05);
    expect(reversal.raw).toBeGreaterThan(smoothMove.raw);
  });
});
