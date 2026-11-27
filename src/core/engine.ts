import { desktopApi } from "../desktop";
import { FlowEstimator } from "./flowEstimator";
import { HapticsPlanner } from "./hapticsPlanner";
import { clamp, clampRect, intersectionOverUnion } from "./math";
import { OscillationTracker } from "./oscillationTracker";
import { RegionDetector } from "./regionDetector";
import { ScopeBuffer, STROKE_NONE, STROKE_ONSET, STROKE_PREDICTED, STROKE_REVERSAL } from "./scopeBuffer";
import { loadSettings, saveSettings } from "./settings";
import { findGamepad, GamepadSink, supportsRumble, XInputSink, type HapticSink } from "./sinks";
import type {
  ControllerStatus,
  DesktopCaptureSource,
  EngineSnapshot,
  NormalizedRect,
  RegionState,
  Settings,
} from "./types";

const ANALYSIS_WIDTH = 128;
const ANALYSIS_HEIGHT = 72;
const DETECTION_WIDTH = 160;
const DETECTION_HEIGHT = 90;
const DETECTION_INTERVAL_MS = 140;
const VIDEO_ABSENCE_TIMEOUT_MS = 8000;
const FRAME_FALLBACK_INTERVAL_MS = 33;
const HAPTIC_INTERVAL_MS = 16;
const DEVICE_POLL_MS = 1000;
const RETARGET_IOU = 0.6;
const TELEMETRY_EMIT_MS = 90;
const DIAGNOSTICS_INTERVAL_MS = 2000;
const DEFAULT_ROI: NormalizedRect = { x: 0.25, y: 0.12, width: 0.5, height: 0.76 };

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/**
 * Owns the whole capture → analysis → haptics pipeline and exposes an
 * immutable snapshot for the UI. React never touches the per-frame path.
 */
export class SyncEngine {
  readonly scope = new ScopeBuffer(480);

  private readonly flow = new FlowEstimator(ANALYSIS_WIDTH, ANALYSIS_HEIGHT);
  private readonly tracker = new OscillationTracker();
  private readonly planner = new HapticsPlanner();
  private readonly detector = new RegionDetector(DETECTION_WIDTH, DETECTION_HEIGHT);
  private readonly sink: HapticSink;

  private video: HTMLVideoElement | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private previewContext: CanvasRenderingContext2D | null = null;
  private readonly analysisCanvas: HTMLCanvasElement;
  private readonly analysisContext: CanvasRenderingContext2D | null;
  private readonly detectionCanvas: HTMLCanvasElement;
  private readonly detectionContext: CanvasRenderingContext2D | null;
  private stream: MediaStream | null = null;

  private frameInterval = 0;
  private hapticInterval = 0;
  private deviceInterval = 0;
  private diagnosticsInterval = 0;
  private rvfcHandle = 0;
  private captureGeneration = 0;

  private lastFrameAt = 0;
  private lastDetectionAt = 0;
  private lastEvidenceAt = 0;
  private lastTelemetryEmitAt = 0;
  private fpsFrames = 0;
  private fpsWindowStart = 0;
  private currentFps = 0;
  private latestOutput = 0;

  private readonly listeners = new Set<() => void>();
  private readonly disposers: Array<() => void> = [];
  private snapshotCache: EngineSnapshot;

  private readonly state: {
    platform: string;
    displayServer: string;
    power: boolean;
    capture: EngineSnapshot["capture"];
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
    settings: Settings;
    alwaysOnTop: boolean;
    error: string;
    telemetry: EngineSnapshot["telemetry"];
  };

  constructor() {
    this.sink = desktopApi ? new XInputSink(desktopApi) : new GamepadSink();
    this.analysisCanvas = document.createElement("canvas");
    this.analysisCanvas.width = ANALYSIS_WIDTH;
    this.analysisCanvas.height = ANALYSIS_HEIGHT;
    this.analysisContext = this.analysisCanvas.getContext("2d", { willReadFrequently: true });
    this.detectionCanvas = document.createElement("canvas");
    this.detectionCanvas.width = DETECTION_WIDTH;
    this.detectionCanvas.height = DETECTION_HEIGHT;
    this.detectionContext = this.detectionCanvas.getContext("2d", { willReadFrequently: true });

    this.state = {
      platform: desktopApi?.platform ?? "web",
      displayServer: desktopApi?.displayServer ?? "",
      power: false,
      capture: "idle",
      region: "idle",
      syncing: false,
      roi: DEFAULT_ROI,
      regionConfidence: 0,
      regionProgress: 0,
      sourceLabel: "未选择",
      stageAspect: "16 / 9",
      sources: [],
      selectedSourceId: "",
      sourcesLoading: false,
      controller: { connected: false, rumbleCapable: false, label: "未检测", transport: "none" },
      settings: loadSettings(),
      alwaysOnTop: false,
      error: "",
      telemetry: { intensity: 0, output: 0, signal: 0, periodMs: 0, locked: false, fps: 0 },
    };
    this.snapshotCache = this.buildSnapshot();
  }

  // ------------------------------------------------------------- lifecycle

  init(video: HTMLVideoElement, previewCanvas: HTMLCanvasElement) {
    this.video = video;
    this.previewCanvas = previewCanvas;
    this.previewContext = previewCanvas.getContext("2d", { alpha: false });

    this.pollDevices();
    this.deviceInterval = window.setInterval(() => this.pollDevices(), DEVICE_POLL_MS);

    const onGamepadChange = () => this.pollDevices();
    window.addEventListener("gamepadconnected", onGamepadChange);
    window.addEventListener("gamepaddisconnected", onGamepadChange);
    this.disposers.push(() => {
      window.removeEventListener("gamepadconnected", onGamepadChange);
      window.removeEventListener("gamepaddisconnected", onGamepadChange);
    });

    if (desktopApi) {
      void desktopApi.clearDiagnostics();
      this.disposers.push(desktopApi.onToggleAuto(() => void this.togglePower()));
      this.diagnosticsInterval = window.setInterval(
        () => this.writeDiagnosticsSnapshot(),
        DIAGNOSTICS_INTERVAL_MS,
      );
      // Wayland/PipeWire: listing sources is the system picker. Do not open it
      // until the user actually starts capture.
      if (desktopApi.displayServer !== "wayland") {
        void this.refreshSources();
      }
    }
  }

  dispose() {
    void this.setPower(false);
    window.clearInterval(this.deviceInterval);
    window.clearInterval(this.diagnosticsInterval);
    for (const dispose of this.disposers.splice(0)) dispose();
    this.video = null;
    this.previewCanvas = null;
    this.previewContext = null;
  }

  // ------------------------------------------------------------- snapshot

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): EngineSnapshot => this.snapshotCache;

  private buildSnapshot(): EngineSnapshot {
    return {
      isDesktop: Boolean(desktopApi),
      platform: this.state.platform,
      displayServer: this.state.displayServer,
      power: this.state.power,
      capture: this.state.capture,
      region: this.state.region,
      syncing: this.state.syncing,
      roi: { ...this.state.roi },
      regionConfidence: this.state.regionConfidence,
      regionProgress: this.state.regionProgress,
      sourceLabel: this.state.sourceLabel,
      stageAspect: this.state.stageAspect,
      sources: this.state.sources,
      selectedSourceId: this.state.selectedSourceId,
      sourcesLoading: this.state.sourcesLoading,
      controller: { ...this.state.controller },
      telemetry: { ...this.state.telemetry },
      settings: { ...this.state.settings },
      alwaysOnTop: this.state.alwaysOnTop,
      error: this.state.error,
    };
  }

  private emit() {
    this.snapshotCache = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  // ------------------------------------------------------------- controls

  async togglePower() {
    await this.setPower(!this.state.power);
  }

  async setPower(on: boolean) {
    if (this.state.power === on) return;
    if (!on) {
      this.pauseSync();
      return;
    }

    this.state.power = true;
    this.state.error = "";
    this.emit();
    if (this.hasLiveStream()) {
      this.startLoops();
      this.updateDerived();
      this.emit();
      this.writeDiagnostics({ event: "capture-resumed" });
      return;
    }
    const started = await this.startCapture();
    if (!started) {
      this.state.power = false;
      this.updateDerived();
      this.emit();
      return;
    }
    this.updateDerived();
    this.emit();
  }

  /** Esc / 停止按钮：关掉同步并释放屏幕捕获。开关本身只暂停，不再弹选屏。 */
  stopAll() {
    this.state.power = false;
    this.state.error = "";
    this.stopCapture();
    this.updateDerived();
    this.emit();
  }

  setSelectedSource(sourceId: string) {
    this.state.selectedSourceId = sourceId;
    this.emit();
  }

  async refreshSources() {
    if (!desktopApi) return;
    this.state.sourcesLoading = true;
    this.emit();
    try {
      const sources = await desktopApi.listSources();
      this.state.sources = sources;
      if (!sources.some((source) => source.id === this.state.selectedSourceId)) {
        this.state.selectedSourceId =
          sources.find((source) => source.kind === "screen")?.id ?? sources[0]?.id ?? "";
      }
    } catch {
      this.state.error = "无法读取显示器和窗口列表";
    } finally {
      this.state.sourcesLoading = false;
      this.emit();
    }
  }

  setRoi(rect: NormalizedRect, options: { commit: boolean } = { commit: true }) {
    this.state.roi = clampRect(rect, options.commit ? 0.05 : 0.01);
    if (this.state.region !== "manual") {
      this.state.region = "manual";
      this.state.regionProgress = 1;
      this.state.regionConfidence = 0;
    }
    if (options.commit) {
      this.flow.reset();
      this.tracker.reset();
      this.planner.reset();
      this.scope.clear();
      this.writeDiagnostics({ event: "roi-manual", roi: this.state.roi });
      this.updateDerived();
    }
    this.emit();
  }

  redetect() {
    if (this.state.capture !== "active") return;
    this.state.error = "";
    this.detector.reset();
    this.state.region = "searching";
    this.state.regionConfidence = 0;
    this.state.regionProgress = 0.04;
    this.lastDetectionAt = 0;
    this.lastEvidenceAt = performance.now();
    this.updateDerived();
    this.emit();
  }

  updateSettings(partial: Partial<Settings>) {
    this.state.settings = { ...this.state.settings, ...partial };
    saveSettings(this.state.settings);
    this.emit();
  }

  async toggleAlwaysOnTop() {
    if (!desktopApi) return;
    const applied = await desktopApi.setAlwaysOnTop(!this.state.alwaysOnTop).catch(() => false);
    this.state.alwaysOnTop = applied;
    this.emit();
  }

  async testRumble() {
    this.state.error = "";
    this.emit();
    if (desktopApi) {
      const status = await desktopApi.getControllerStatus().catch(() => null);
      if (!status?.available) {
        this.state.error = rumbleUnavailableMessage(this.state.platform, status);
        this.emit();
        return;
      }
    } else {
      const gamepad = findGamepad();
      if (!gamepad) {
        this.state.error = "请先按一下手柄按键，让浏览器发现设备";
        this.emit();
        return;
      }
      if (!supportsRumble(gamepad)) {
        this.state.error = "未检测到可用的震动执行器";
        this.emit();
        return;
      }
    }
    this.sink.setLevels(0.8, 0.55);
    window.setTimeout(() => {
      if (!this.state.syncing) this.sink.stop();
    }, 450);
  }

  // ------------------------------------------------------------- capture

  private async startCapture(): Promise<boolean> {
    const video = this.video;
    if (!video) return false;
    this.state.capture = "starting";
    this.emit();

    try {
      if (desktopApi && desktopApi.displayServer !== "wayland") {
        await this.refreshSources();
        const source =
          this.state.sources.find((item) => item.id === this.state.selectedSourceId) ??
          this.state.sources.find((item) => item.kind === "screen") ??
          this.state.sources[0];
        if (!source) throw new Error("没有找到可以捕获的显示器");
        this.state.selectedSourceId = source.id;
        await desktopApi.selectSource(source.id);
        this.state.sourceLabel = source.name;
      }

      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 60, max: 60 } },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error("没有取得视频画面");

      this.stream?.getTracks().forEach((item) => item.stop());
      this.stream = stream;
      video.srcObject = stream;
      await video.play();
      track.addEventListener(
        "ended",
        () => {
          this.state.power = false;
          this.stopCapture();
          this.updateDerived();
          this.emit();
        },
        { once: true },
      );

      const trackSettings = track.getSettings();
      const width = trackSettings.width ?? video.videoWidth ?? 16;
      const height = trackSettings.height ?? video.videoHeight ?? 9;
      const dimensions = `${width} × ${height}`;
      const waylandLabel = track.label?.trim() || "屏幕";
      this.state.sourceLabel = desktopApi
        ? `${desktopApi.displayServer === "wayland" ? waylandLabel : this.state.sourceLabel} · ${dimensions}`
        : dimensions;
      this.state.stageAspect = `${width || 16} / ${height || 9}`;
      this.state.capture = "active";
      this.state.region = "searching";
      this.state.regionConfidence = 0;
      this.state.regionProgress = 0.04;
      this.detector.reset();
      this.flow.reset();
      this.tracker.reset();
      this.planner.reset();
      this.scope.clear();
      this.lastDetectionAt = 0;
      this.lastEvidenceAt = performance.now();
      this.fpsFrames = 0;
      this.fpsWindowStart = performance.now();

      if (desktopApi) void desktopApi.setCaptureActive(true);
      this.startLoops();
      this.writeDiagnostics({ event: "capture-started", label: this.state.sourceLabel });
      this.emit();
      return true;
    } catch (error) {
      this.state.capture = "error";
      this.state.region = "idle";
      this.state.error = error instanceof Error ? error.message : "无法捕获画面";
      if (desktopApi) void desktopApi.setCaptureActive(false);
      this.emit();
      return false;
    }
  }

  private stopCapture() {
    this.stopLoops();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.video) this.video.srcObject = null;
    this.planner.reset();
    this.sink.stop();
    this.detector.reset();
    this.scope.clear();
    this.state.capture = "idle";
    this.state.region = "idle";
    this.state.syncing = false;
    this.state.regionConfidence = 0;
    this.state.regionProgress = 0;
    this.state.sourceLabel = "未选择";
    this.state.stageAspect = "16 / 9";
    this.state.telemetry = { intensity: 0, output: 0, signal: 0, periodMs: 0, locked: false, fps: 0 };
    this.latestOutput = 0;
    if (desktopApi) void desktopApi.setCaptureActive(false);
    this.writeDiagnostics({ event: "capture-stopped" });
    this.clearPreview();
  }

  private pauseSync() {
    this.state.power = false;
    this.state.error = "";
    this.stopLoops();
    this.planner.reset();
    this.sink.stop();
    this.latestOutput = 0;
    this.state.telemetry = { ...this.state.telemetry, output: 0 };
    this.updateDerived();
    this.emit();
    this.writeDiagnostics({ event: "sync-paused" });
  }

  private hasLiveStream() {
    const track = this.stream?.getVideoTracks()[0];
    return this.state.capture === "active" && track?.readyState === "live";
  }

  // ------------------------------------------------------------- loops

  private startLoops() {
    this.stopLoops();
    const generation = (this.captureGeneration += 1);

    const video = this.video as VideoWithFrameCallback | null;
    if (video?.requestVideoFrameCallback) {
      const schedule = () => {
        if (generation !== this.captureGeneration) return;
        this.rvfcHandle = video.requestVideoFrameCallback!(() => {
          this.processFrame(performance.now());
          schedule();
        });
      };
      schedule();
    }
    // Interval fallback keeps analysis alive when rendering is throttled
    // (minimized window, hidden tab) — rVFC alone stalls there.
    this.frameInterval = window.setInterval(() => {
      const now = performance.now();
      if (now - this.lastFrameAt >= FRAME_FALLBACK_INTERVAL_MS - 4) {
        this.processFrame(now);
      }
    }, FRAME_FALLBACK_INTERVAL_MS);

    this.hapticInterval = window.setInterval(() => this.hapticTick(), HAPTIC_INTERVAL_MS);
  }

  private stopLoops() {
    this.captureGeneration += 1;
    window.clearInterval(this.frameInterval);
    window.clearInterval(this.hapticInterval);
    this.frameInterval = 0;
    this.hapticInterval = 0;
    const video = this.video as VideoWithFrameCallback | null;
    if (this.rvfcHandle && video?.cancelVideoFrameCallback) {
      video.cancelVideoFrameCallback(this.rvfcHandle);
    }
    this.rvfcHandle = 0;
  }

  private hapticTick() {
    const now = performance.now();
    if (this.state.syncing) {
      const levels = this.planner.tick(now, this.state.settings);
      this.sink.setLevels(levels.strong, levels.weak);
      this.latestOutput = Math.max(levels.strong, levels.weak);
    } else {
      this.sink.setLevels(0, 0);
      this.latestOutput = 0;
    }
  }

  private processFrame(now: number) {
    const video = this.video;
    if (!video || this.state.capture !== "active") return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (!video.videoWidth || !video.videoHeight) return;
    this.lastFrameAt = now;

    this.fpsFrames += 1;
    if (now - this.fpsWindowStart >= 1000) {
      this.currentFps = Math.round((this.fpsFrames * 1000) / (now - this.fpsWindowStart));
      this.fpsFrames = 0;
      this.fpsWindowStart = now;
    }

    this.drawPreview(video);
    this.runDetection(video, now);
    this.runAnalysis(video, now);
  }

  private drawPreview(video: HTMLVideoElement) {
    const canvas = this.previewCanvas;
    const context = this.previewContext;
    if (!canvas || !context) return;

    const scale = Math.min(960 / video.videoWidth, 540 / video.videoHeight);
    const width = Math.max(320, Math.round(video.videoWidth * scale));
    const height = Math.max(180, Math.round(video.videoHeight * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.drawImage(video, 0, 0, width, height);

    if (this.state.region === "locked" || this.state.region === "manual") {
      drawRoiOverlay(context, this.state.roi, width, height);
    }
  }

  private clearPreview() {
    const canvas = this.previewCanvas;
    const context = this.previewContext;
    if (!canvas || !context) return;
    context.fillStyle = "#111316";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }

  private runDetection(video: HTMLVideoElement, now: number) {
    const context = this.detectionContext;
    if (!context) return;
    const shouldDetect =
      this.state.region === "searching" ||
      (this.state.region === "locked" && this.state.power);
    if (!shouldDetect || now - this.lastDetectionAt < DETECTION_INTERVAL_MS) return;
    this.lastDetectionAt = now;

    context.drawImage(video, 0, 0, DETECTION_WIDTH, DETECTION_HEIGHT);
    const pixels = context.getImageData(0, 0, DETECTION_WIDTH, DETECTION_HEIGHT);
    const detection = this.detector.process(pixels.data);

    if (this.state.region === "searching") {
      this.state.regionProgress = detection.progress;
      this.state.regionConfidence = detection.confidence;
      if (detection.roi) {
        this.state.region = "locked";
        this.state.roi = detection.roi;
        this.state.regionProgress = 1;
        this.state.error = "";
        this.lastEvidenceAt = now;
        this.flow.reset();
        this.tracker.reset();
        this.planner.reset();
        this.scope.clear();
        this.writeDiagnostics({
          event: "region-locked",
          confidence: detection.confidence,
          roi: detection.roi,
        });
        this.updateDerived();
      }
      this.emitThrottled(now);
      return;
    }

    // Locked: keep watching for retargets and for the video disappearing.
    if (detection.roi) {
      this.lastEvidenceAt = now;
      this.state.regionConfidence = detection.confidence;
      if (intersectionOverUnion(this.state.roi, detection.roi) < RETARGET_IOU) {
        this.state.roi = detection.roi;
        this.flow.reset();
        this.tracker.reset();
        this.planner.reset();
        this.scope.clear();
        this.writeDiagnostics({
          event: "region-retargeted",
          confidence: detection.confidence,
          roi: detection.roi,
        });
      }
      this.emitThrottled(now);
    } else if (now - this.lastEvidenceAt >= VIDEO_ABSENCE_TIMEOUT_MS) {
      this.state.region = "searching";
      this.state.regionConfidence = 0;
      this.state.regionProgress = 0.04;
      this.detector.reset();
      this.lastEvidenceAt = now;
      this.writeDiagnostics({ event: "region-lost" });
      this.updateDerived();
      this.emit();
    }
  }

  private runAnalysis(video: HTMLVideoElement, now: number) {
    const context = this.analysisContext;
    if (!context) return;
    const regionReady = this.state.region === "locked" || this.state.region === "manual";
    if (!regionReady || !this.state.power) return;

    const roi = this.state.roi;
    context.drawImage(
      video,
      roi.x * video.videoWidth,
      roi.y * video.videoHeight,
      roi.width * video.videoWidth,
      roi.height * video.videoHeight,
      0,
      0,
      ANALYSIS_WIDTH,
      ANALYSIS_HEIGHT,
    );
    const pixels = context.getImageData(0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT);
    const sample = this.flow.process(pixels.data);
    const frame = this.tracker.process(sample, now, {
      threshold: this.state.settings.threshold / 100,
      sensitivity: this.state.settings.sensitivity,
    });
    this.planner.onFrame(frame, now, this.state.settings);

    const strokeCode = frame.stroke
      ? frame.stroke.kind === "reversal"
        ? STROKE_REVERSAL
        : frame.stroke.kind === "onset"
          ? STROKE_ONSET
          : STROKE_PREDICTED
      : STROKE_NONE;
    this.scope.push(now, frame.signal, this.latestOutput, strokeCode);

    this.state.telemetry = {
      intensity: frame.intensity,
      output: this.latestOutput,
      signal: frame.signal,
      periodMs: frame.periodMs,
      locked: frame.locked,
      fps: this.currentFps,
    };
    this.emitThrottled(now);
  }

  private emitThrottled(now: number) {
    if (now - this.lastTelemetryEmitAt < TELEMETRY_EMIT_MS) return;
    this.lastTelemetryEmitAt = now;
    this.emit();
  }

  // ------------------------------------------------------------- devices

  private async pollDevices() {
    let next: ControllerStatus;
    if (desktopApi) {
      const status = await desktopApi.getControllerStatus().catch(() => null);
      next = desktopControllerStatus(status);
    } else {
      const gamepad = findGamepad();
      if (!gamepad && (document.hidden || !document.hasFocus()) && this.state.controller.connected) {
        // Chrome hides gamepads from unfocused pages; keep the last state.
        return;
      }
      next = gamepad
        ? {
            connected: true,
            rumbleCapable: supportsRumble(gamepad),
            label: cleanGamepadName(gamepad.id),
            transport: "gamepad-api",
          }
        : { connected: false, rumbleCapable: false, label: "未检测", transport: "none" };
    }

    const current = this.state.controller;
    const changed =
      current.connected !== next.connected ||
      current.rumbleCapable !== next.rumbleCapable ||
      current.label !== next.label ||
      current.transport !== next.transport;
    if (changed) {
      this.state.controller = next;
      this.updateDerived();
      this.emit();
    }
  }

  // ------------------------------------------------------------- derived

  private updateDerived() {
    const regionReady = this.state.region === "locked" || this.state.region === "manual";
    const shouldSync =
      this.state.power &&
      this.state.capture === "active" &&
      regionReady &&
      this.state.controller.rumbleCapable;
    if (shouldSync === this.state.syncing) return;

    this.state.syncing = shouldSync;
    if (shouldSync) {
      // Tracker keeps its warmed-up rhythm; only the output path restarts.
      this.planner.reset();
      this.writeDiagnostics({ event: "sync-started" });
    } else {
      this.planner.reset();
      this.sink.stop();
      this.latestOutput = 0;
      this.state.telemetry = { ...this.state.telemetry, output: 0 };
      this.writeDiagnostics({ event: "sync-stopped" });
    }
  }

  // ------------------------------------------------------------- diagnostics

  private writeDiagnostics(entry: Record<string, unknown>) {
    desktopApi?.writeDiagnostics(entry);
  }

  private writeDiagnosticsSnapshot() {
    this.writeDiagnostics({
      event: "snapshot",
      power: this.state.power,
      capture: this.state.capture,
      region: this.state.region,
      syncing: this.state.syncing,
      controller: this.state.controller.transport,
      intensity: Number(this.state.telemetry.intensity.toFixed(3)),
      output: Number(this.state.telemetry.output.toFixed(3)),
      periodMs: this.state.telemetry.periodMs,
      locked: this.state.telemetry.locked,
      fps: this.state.telemetry.fps,
      hidden: document.hidden,
    });
  }
}

function drawRoiOverlay(
  context: CanvasRenderingContext2D,
  roi: NormalizedRect,
  width: number,
  height: number,
) {
  const x = roi.x * width;
  const y = roi.y * height;
  const roiWidth = roi.width * width;
  const roiHeight = roi.height * height;

  context.save();
  context.fillStyle = "rgba(11, 13, 16, 0.48)";
  context.fillRect(0, 0, width, y);
  context.fillRect(0, y, x, roiHeight);
  context.fillRect(x + roiWidth, y, width - x - roiWidth, roiHeight);
  context.fillRect(0, y + roiHeight, width, height - y - roiHeight);
  context.strokeStyle = "#b7ff36";
  context.lineWidth = 2;
  context.setLineDash([8, 5]);
  context.strokeRect(x + 1, y + 1, roiWidth - 2, roiHeight - 2);
  context.restore();
}

function desktopControllerStatus(
  status: {
    available?: boolean;
    controllerIndex?: number;
    backend?: string;
    label?: string;
    permission?: string;
    helper?: boolean;
  } | null,
): ControllerStatus {
  if (status?.available) {
    const evdev = status.backend === "evdev";
    return {
      connected: true,
      rumbleCapable: true,
      label:
        status.label ||
        (evdev ? "Linux 手柄" : `XInput 手柄 P${(status.controllerIndex ?? 0) + 1}`),
      transport: evdev ? "evdev" : "xinput",
    };
  }
  if (status?.permission === "denied") {
    return {
      connected: true,
      rumbleCapable: false,
      label: "无 /dev/input 权限",
      transport: "evdev",
    };
  }
  if (status?.backend === "evdev" && status.helper === false) {
    return {
      connected: false,
      rumbleCapable: false,
      label: "震动助手未编译",
      transport: "evdev",
    };
  }
  return { connected: false, rumbleCapable: false, label: "未检测", transport: "none" };
}

function rumbleUnavailableMessage(
  platform: string,
  status: { permission?: string; helper?: boolean } | null,
) {
  if (platform === "linux") {
    if (status?.permission === "denied") {
      return "没有手柄设备权限。把当前用户加入 input 组，或安装 udev 规则后重新插拔手柄。";
    }
    if (status?.helper === false) {
      return "Linux 震动助手未编译。安装 gcc 后运行 npm install，或执行 node scripts/build-linux-ff.cjs。";
    }
    return "没有检测到带震动的手柄（Linux evdev FF_RUMBLE）";
  }
  return "Windows XInput 没有检测到 Xbox 手柄";
}

function cleanGamepadName(id?: string) {
  if (!id) return "未检测";
  const cleaned = id
    .replace(/\s*\(STANDARD GAMEPAD Vendor:.*$/i, "")
    .replace(/\s*\(Vendor:.*$/i, "")
    .trim();
  return cleaned.length > 22 ? `${cleaned.slice(0, 20)}…` : cleaned;
}
