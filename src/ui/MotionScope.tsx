import { useEffect, useRef } from "react";
import type { SyncEngine } from "../core/engine";
import { STROKE_ONSET, STROKE_PREDICTED, STROKE_REVERSAL } from "../core/scopeBuffer";

const WINDOW_MS = 6000;

type MotionScopeProps = {
  engine: SyncEngine;
  active: boolean;
};

/**
 * Rolling 6-second oscilloscope: axis velocity (ink line), haptic output
 * (accent area) and stroke markers. Reads the engine's ring buffer directly
 * on its own rAF loop — no React re-renders involved.
 */
export function MotionScope({ engine, active }: MotionScopeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      const midY = height / 2;
      context.strokeStyle = "rgba(108, 114, 125, 0.25)";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0, midY);
      context.lineTo(width, midY);
      context.stroke();

      if (!active) return;
      const scope = engine.scope;
      if (scope.size < 2) return;

      const now = performance.now();
      const timeToX = (time: number) => width - ((now - time) / WINDOW_MS) * width;

      // Auto-scale the signal against the recent extreme (floor of 1.5 px/f).
      let peak = 1.5;
      scope.forEach((time, signal) => {
        if (now - time <= WINDOW_MS) peak = Math.max(peak, Math.abs(signal));
      });

      // Haptic output as a filled area rising from the bottom edge.
      context.beginPath();
      context.moveTo(timeToX(now - WINDOW_MS), height);
      let hasOutput = false;
      scope.forEach((time, _signal, output) => {
        if (now - time > WINDOW_MS) return;
        context.lineTo(timeToX(time), height - output * (height - 4));
        hasOutput = true;
      });
      if (hasOutput) {
        context.lineTo(width, height);
        context.closePath();
        context.fillStyle = "rgba(183, 255, 54, 0.3)";
        context.fill();
      }

      // Signed axis velocity around the midline.
      context.beginPath();
      let started = false;
      scope.forEach((time, signal) => {
        if (now - time > WINDOW_MS) return;
        const x = timeToX(time);
        const y = midY - (signal / peak) * (midY - 3);
        if (started) context.lineTo(x, y);
        else {
          context.moveTo(x, y);
          started = true;
        }
      });
      context.strokeStyle = "#24272c";
      context.lineWidth = 1.4;
      context.stroke();

      // Stroke markers.
      scope.forEach((time, _signal, _output, stroke) => {
        if (stroke === 0 || now - time > WINDOW_MS) return;
        const x = timeToX(time);
        context.strokeStyle =
          stroke === STROKE_REVERSAL
            ? "#ff7a1a"
            : stroke === STROKE_ONSET
              ? "#8a63d2"
              : "#a8adb5";
        context.lineWidth = stroke === STROKE_PREDICTED ? 1 : 1.6;
        context.beginPath();
        context.moveTo(x, 2);
        context.lineTo(x, height - 2);
        context.stroke();
      });
    };

    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [engine, active]);

  return <canvas ref={canvasRef} className="motion-scope" aria-label="运动信号示波器" />;
}
