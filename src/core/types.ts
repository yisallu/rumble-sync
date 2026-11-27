import type { Rect } from "./math";

export type NormalizedRect = Rect;

/** One analyzed frame of the capture, produced by the FlowEstimator. */
export type FlowSample = {
  /** Sub-pixel horizontal shift of the region, in analysis pixels per frame. */
  dx: number;
  /** Sub-pixel vertical shift of the region, in analysis pixels per frame. */
  dy: number;
  /** 0..1 confidence that the shift estimate is meaningful. */
  confidence: number;
  /** 0..1 overall frame-difference energy (motion of any kind). */
  activity: number;
  /** 0..1 energy that global translation could not explain (deformation, cuts). */
  residual: number;
  /** True when the frame looks like a hard scene cut. */
  cut: boolean;
};

/** A single haptic-worthy motion event detected by the OscillationTracker. */
export type StrokeEvent = {
  /** 0..1 normalized strength of the stroke. */
  strength: number;
  /** Why the stroke fired. */
  kind: "reversal" | "onset" | "predicted";
};

export type TrackerFrame = {
  /** Signed velocity along the dominant motion axis (analysis px/frame). */
  signal: number;
  /** Smoothed |signal| envelope, same units. */
  amplitude: number;
  /** 0..1 amplitude normalized against the threshold/reference scale. */
  intensity: number;
  /** Stroke fired on this frame, if any. */
  stroke: StrokeEvent | null;
  /** Estimated ms between strokes; 0 when unknown. */
  periodMs: number;
  /** True when a stable rhythm has been locked. */
  locked: boolean;
};

export type OutputMode = "smart" | "continuous";

export type Settings = {
  outputMode: OutputMode;
  /** 0..30 (%) minimum motion before anything fires. */
  threshold: number;
  /** 0.5..3 gain applied when mapping motion to output strength. */
  sensitivity: number;
  /** 0..100 (%) how fast continuous mode follows the signal. */
  response: number;
  /** 0..100 (%) pulse articulation in smart mode (higher = denser rhythm). */
  rhythm: number;
  /** 0..100 (%) low-frequency motor master gain. */
  strongMotor: number;
  /** 0..100 (%) high-frequency motor master gain. */
  weakMotor: number;
};

export type MotorLevels = {
  strong: number;
  weak: number;
};

export type CaptureState = "idle" | "starting" | "active" | "error";
export type RegionState = "idle" | "searching" | "locked" | "manual";

export type ControllerStatus = {
  connected: boolean;
  rumbleCapable: boolean;
  label: string;
  transport: "xinput" | "evdev" | "gamepad-api" | "none";
};

export type Telemetry = {
  /** 0..1 normalized motion intensity currently measured. */
  intensity: number;
  /** 0..1 current combined haptic output level. */
  output: number;
  /** Signed axis velocity, analysis px/frame (for the scope). */
  signal: number;
  /** Estimated stroke period in ms; 0 when not locked. */
  periodMs: number;
  /** Rhythm lock state. */
  locked: boolean;
  /** Analysis frames per second. */
  fps: number;
};

export type EngineSnapshot = {
  isDesktop: boolean;
  platform: string;
  displayServer: string;
  power: boolean;
  capture: CaptureState;
  region: RegionState;
  syncing: boolean;
  roi: NormalizedRect;
  regionConfidence: number;
  regionProgress: number;
  sourceLabel: string;
  stageAspect: string;
  sources: DesktopCaptureSource[];
  selectedSourceId: string;
  sourcesLoading: boolean;
  controller: ControllerStatus;
  telemetry: Telemetry;
  settings: Settings;
  alwaysOnTop: boolean;
  error: string;
};

export type DesktopCaptureSource = {
  id: string;
  name: string;
  displayId: string;
  kind: "screen" | "window";
};
