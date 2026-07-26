import {
  Activity,
  AppWindow,
  Crosshair,
  Gamepad2,
  Gauge,
  MonitorUp,
  Pin,
  PinOff,
  Power,
  RotateCcw,
  ShieldAlert,
  Square,
  Vibrate,
  Zap,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { RangeControl } from "./components/RangeControl";
import { StatusLine } from "./components/StatusLine";
import { desktopApi, type DesktopCaptureSource } from "./desktop";
import { findGamepad, rumble, stopRumble, supportsRumble, type RumbleGamepad } from "./gamepad";
import { clamp, MotionAnalyzer } from "./motionAnalyzer";
import { RhythmEngine } from "./rhythmEngine";
import {
  VideoRegionDetector,
  type NormalizedRect,
} from "./videoRegionDetector";

type Roi = NormalizedRect;
type CaptureState = "idle" | "starting" | "active" | "error";
type RegionState = "idle" | "detecting" | "detected" | "manual";

type Settings = {
  outputMode: "smart" | "continuous";
  threshold: number;
  sensitivity: number;
  response: number;
  rhythm: number;
  strongMotor: number;
  weakMotor: number;
};

type Telemetry = {
  raw: number;
  intensity: number;
  dx: number;
  dy: number;
  fps: number;
  cadenceMs: number;
};

type DiagnosticCounters = {
  loopTicks: number;
  processedFrames: number;
  analyzedFrames: number;
  rumbleAttempts: number;
  rumbleSuccesses: number;
  rumbleFailures: number;
  lastRumbleResult: string;
};

type XInputStatus = {
  available: boolean;
  controllerIndex: number;
  dllName: string;
};

const DEFAULT_ROI: Roi = { x: 0.25, y: 0.12, width: 0.5, height: 0.76 };
const ANALYSIS_WIDTH = 160;
const ANALYSIS_HEIGHT = 96;
const DETECTION_WIDTH = 160;
const DETECTION_HEIGHT = 90;
const REGION_DETECTION_INTERVAL_MS = 140;
const VIDEO_ABSENCE_TIMEOUT_MS = 8000;
const DESKTOP_ANALYSIS_INTERVAL_MS = 1000 / 30;

function App() {
  const isDesktop = Boolean(desktopApi?.isDesktop);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const roiRef = useRef<Roi>(DEFAULT_ROI);
  const settingsRef = useRef<Settings>({
    outputMode: "smart",
    threshold: 9,
    sensitivity: 1.5,
    response: 68,
    rhythm: 72,
    strongMotor: 88,
    weakMotor: 52,
  });
  const syncActiveRef = useRef(false);
  const autoEnabledRef = useRef(false);
  const gamepadRef = useRef<RumbleGamepad | null>(null);
  const analyzerRef = useRef(new MotionAnalyzer(ANALYSIS_WIDTH, ANALYSIS_HEIGHT));
  const rhythmEngineRef = useRef(new RhythmEngine());
  const regionDetectorRef = useRef(new VideoRegionDetector(DETECTION_WIDTH, DETECTION_HEIGHT));
  const smoothedIntensityRef = useRef(0);
  const lastRumbleAtRef = useRef(0);
  const frameCountRef = useRef(0);
  const fpsWindowRef = useRef(performance.now());
  const currentFpsRef = useRef(0);
  const lastTelemetryAtRef = useRef(0);
  const selectionStartRef = useRef<{ x: number; y: number } | null>(null);
  const captureStateRef = useRef<CaptureState>("idle");
  const regionStateRef = useRef<RegionState>("idle");
  const lastRegionDetectionAtRef = useRef(0);
  const lastRegionEvidenceAtRef = useRef(0);
  const telemetryRef = useRef<Telemetry>({ raw: 0, intensity: 0, dx: 0, dy: 0, fps: 0, cadenceMs: 0 });
  const diagnosticCountersRef = useRef<DiagnosticCounters>({
    loopTicks: 0,
    processedFrames: 0,
    analyzedFrames: 0,
    rumbleAttempts: 0,
    rumbleSuccesses: 0,
    rumbleFailures: 0,
    lastRumbleResult: "none",
  });

  const [roi, setRoi] = useState<Roi>(DEFAULT_ROI);
  const [settings, setSettings] = useState<Settings>(settingsRef.current);
  const [captureState, setCaptureState] = useState<CaptureState>("idle");
  const [regionState, setRegionState] = useState<RegionState>("idle");
  const [regionConfidence, setRegionConfidence] = useState(0);
  const [regionProgress, setRegionProgress] = useState(0);
  const [captureLabel, setCaptureLabel] = useState("未选择");
  const [stageAspect, setStageAspect] = useState("16 / 9");
  const [syncActive, setSyncActive] = useState(false);
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [gamepad, setGamepad] = useState<RumbleGamepad | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);
  const [error, setError] = useState("");
  const [desktopSources, setDesktopSources] = useState<DesktopCaptureSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [sourceLoading, setSourceLoading] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [xinputStatus, setXinputStatus] = useState<XInputStatus>({
    available: false,
    controllerIndex: -1,
    dllName: "",
  });
  const [telemetry, setTelemetry] = useState<Telemetry>({
    raw: 0,
    intensity: 0,
    dx: 0,
    dy: 0,
    fps: 0,
    cadenceMs: 0,
  });

  useEffect(() => {
    roiRef.current = roi;
    analyzerRef.current.reset();
    rhythmEngineRef.current.reset();
  }, [roi]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    syncActiveRef.current = syncActive;
  }, [syncActive]);

  useEffect(() => {
    autoEnabledRef.current = autoEnabled;
  }, [autoEnabled]);

  useEffect(() => {
    gamepadRef.current = gamepad;
  }, [gamepad]);

  useEffect(() => {
    captureStateRef.current = captureState;
  }, [captureState]);

  useEffect(() => {
    regionStateRef.current = regionState;
  }, [regionState]);

  useEffect(() => {
    telemetryRef.current = telemetry;
  }, [telemetry]);

  useEffect(() => {
    const api = desktopApi;
    if (!api) return;
    void api.clearDiagnostics();
    const interval = window.setInterval(() => {
      const currentTelemetry = telemetryRef.current;
      void api.writeDiagnostics({
        event: "snapshot",
        rendererTime: Date.now(),
        focused: document.hasFocus(),
        hidden: document.hidden,
        captureState: captureStateRef.current,
        regionState: regionStateRef.current,
        autoEnabled: autoEnabledRef.current,
        syncActive: syncActiveRef.current,
        gamepadPresent: Boolean(gamepadRef.current),
        raw: currentTelemetry.raw,
        intensity: currentTelemetry.intensity,
        fps: currentTelemetry.fps,
        cadenceMs: currentTelemetry.cadenceMs,
        ...diagnosticCountersRef.current,
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, []);

  const updateGamepad = useCallback(() => {
    const nextGamepad = findGamepad();
    setGamepad((current) => {
      if (nextGamepad) {
        if (current?.index === nextGamepad.index && current.connected === nextGamepad.connected) {
          return current;
        }
        return nextGamepad;
      }
      if (current?.connected && (document.hidden || !document.hasFocus())) {
        return current;
      }
      return null;
    });
  }, []);

  const refreshXInputStatus = useCallback(async () => {
    if (!desktopApi) return null;
    const status = await desktopApi.getXInputStatus().catch(() => ({
      available: false,
      controllerIndex: -1,
      dllName: "",
    }));
    setXinputStatus(status);
    return status;
  }, []);

  useEffect(() => {
    const handleConnected = (event: GamepadEvent) => {
      setGamepad(event.gamepad as RumbleGamepad);
    };
    const handleDisconnected = (event: GamepadEvent) => {
      setGamepad((current) => current?.index === event.gamepad.index ? null : current);
    };
    const pollDevices = () => {
      updateGamepad();
      if (desktopApi) void refreshXInputStatus();
    };
    pollDevices();
    const interval = window.setInterval(pollDevices, 1000);
    window.addEventListener("gamepadconnected", handleConnected);
    window.addEventListener("gamepaddisconnected", handleDisconnected);
    window.addEventListener("focus", updateGamepad);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("gamepadconnected", handleConnected);
      window.removeEventListener("gamepaddisconnected", handleDisconnected);
      window.removeEventListener("focus", updateGamepad);
    };
  }, [refreshXInputStatus, updateGamepad]);

  const refreshDesktopSources = useCallback(async () => {
    if (!desktopApi) return;
    setSourceLoading(true);
    try {
      const sources = await desktopApi.listSources();
      setDesktopSources(sources);
      setSelectedSourceId((current) => {
        if (sources.some((source) => source.id === current)) return current;
        return sources.find((source) => source.kind === "screen")?.id ?? sources[0]?.id ?? "";
      });
    } catch {
      setError("无法读取显示器和窗口列表");
    } finally {
      setSourceLoading(false);
    }
  }, []);

  useEffect(() => {
    if (desktopApi) void refreshDesktopSources();
  }, [refreshDesktopSources]);

  const stopSync = useCallback(async () => {
    syncActiveRef.current = false;
    setSyncActive(false);
    smoothedIntensityRef.current = 0;
    rhythmEngineRef.current.reset();
    setTelemetry((current) => ({ ...current, intensity: 0, cadenceMs: 0 }));
    await stopRumble(gamepadRef.current).catch(() => undefined);
  }, []);

  const stopCapture = useCallback(async () => {
    await stopSync();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (desktopApi) void desktopApi.setCaptureActive(false);
    setCaptureState("idle");
    regionStateRef.current = "idle";
    regionDetectorRef.current.reset();
    setRegionState("idle");
    setRegionConfidence(0);
    setRegionProgress(0);
    setCaptureLabel("未选择");
    setStageAspect("16 / 9");
  }, [stopSync]);

  const disableAutoMode = useCallback(async () => {
    autoEnabledRef.current = false;
    setAutoEnabled(false);
    setError("");
    await stopCapture();
  }, [stopCapture]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void disableAutoMode();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [disableAutoMode]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      void stopRumble(gamepadRef.current);
      if (desktopApi) void desktopApi.setCaptureActive(false);
    };
  }, []);

  const startCapture = useCallback(async () => {
    setError("");
    setCaptureState("starting");
    try {
      let selectedDesktopSource: DesktopCaptureSource | undefined;
      if (desktopApi) {
        const sources = await desktopApi.listSources();
        setDesktopSources(sources);
        selectedDesktopSource =
          sources.find((source) => source.id === selectedSourceId) ??
          sources.find((source) => source.kind === "screen") ??
          sources[0];
        if (!selectedDesktopSource) throw new Error("没有找到可以捕获的显示器");
        setSelectedSourceId(selectedDesktopSource.id);
        const accepted = await desktopApi.selectSource(selectedDesktopSource.id);
        if (!accepted) throw new Error("无法连接捕获来源");
      }

      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 60, max: 60 } },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      const video = videoRef.current;
      if (!track || !video) throw new Error("没有取得视频画面");

      streamRef.current?.getTracks().forEach((item) => item.stop());
      streamRef.current = stream;
      video.srcObject = stream;
      await video.play();
      track.addEventListener("ended", () => {
        autoEnabledRef.current = false;
        setAutoEnabled(false);
        void stopCapture();
      }, { once: true });

      const settings = track.getSettings();
      const dimensions = `${settings.width ?? video.videoWidth} × ${settings.height ?? video.videoHeight}`;
      setCaptureLabel(selectedDesktopSource ? `${selectedDesktopSource.name} · ${dimensions}` : dimensions);
      setStageAspect(`${video.videoWidth || settings.width || 16} / ${video.videoHeight || settings.height || 9}`);
      setCaptureState("active");
      regionStateRef.current = "detecting";
      regionDetectorRef.current.reset();
      lastRegionDetectionAtRef.current = 0;
      lastRegionEvidenceAtRef.current = performance.now();
      setRegionState("detecting");
      setRegionConfidence(0);
      setRegionProgress(0.04);
      if (desktopApi) void desktopApi.setCaptureActive(true);
      analyzerRef.current.reset();
      rhythmEngineRef.current.reset();
      return true;
    } catch (captureError) {
      const message = captureError instanceof Error ? captureError.message : "无法捕获画面";
      setCaptureState("error");
      regionStateRef.current = "idle";
      setRegionState("idle");
      if (desktopApi) void desktopApi.setCaptureActive(false);
      setError(message);
      return false;
    }
  }, [selectedSourceId, stopCapture]);

  useEffect(() => {
    if (captureState !== "active") return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    const context = canvas.getContext("2d", { alpha: false });
    const analysisCanvas = document.createElement("canvas");
    analysisCanvas.width = ANALYSIS_WIDTH;
    analysisCanvas.height = ANALYSIS_HEIGHT;
    const analysisContext = analysisCanvas.getContext("2d", { willReadFrequently: true });
    const detectionCanvas = document.createElement("canvas");
    detectionCanvas.width = DETECTION_WIDTH;
    detectionCanvas.height = DETECTION_HEIGHT;
    const detectionContext = detectionCanvas.getContext("2d", { willReadFrequently: true });
    if (!context || !analysisContext || !detectionContext) return;

    let frameRequest = 0;
    let desktopInterval = 0;
    let cancelled = false;

    const sendRumble = (strong: number, weak: number, duration: number) => {
      diagnosticCountersRef.current.rumbleAttempts += 1;
      void rumble(gamepadRef.current, strong, weak, duration).then((worked) => {
        if (worked) {
          diagnosticCountersRef.current.rumbleSuccesses += 1;
          diagnosticCountersRef.current.lastRumbleResult = "resolved-true";
        } else {
          diagnosticCountersRef.current.rumbleFailures += 1;
          diagnosticCountersRef.current.lastRumbleResult = "resolved-false";
        }
      }).catch((rumbleError) => {
        diagnosticCountersRef.current.rumbleFailures += 1;
        diagnosticCountersRef.current.lastRumbleResult = rumbleError instanceof Error
          ? `rejected:${rumbleError.message}`
          : "rejected:unknown";
        setError("手柄震动调用失败");
      });
    };

    const renderFrame = (now: number) => {
      diagnosticCountersRef.current.loopTicks += 1;
      if (cancelled || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      if (!video.videoWidth || !video.videoHeight) return;
      diagnosticCountersRef.current.processedFrames += 1;
      const scale = Math.min(960 / video.videoWidth, 540 / video.videoHeight);
      const canvasWidth = Math.max(320, Math.round(video.videoWidth * scale));
      const canvasHeight = Math.max(180, Math.round(video.videoHeight * scale));
      if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
      }

      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      if (
        (
          regionStateRef.current === "detecting" ||
          (autoEnabledRef.current && regionStateRef.current === "detected")
        ) &&
        now - lastRegionDetectionAtRef.current >= REGION_DETECTION_INTERVAL_MS
      ) {
        lastRegionDetectionAtRef.current = now;
        detectionContext.drawImage(video, 0, 0, DETECTION_WIDTH, DETECTION_HEIGHT);
        const detectionPixels = detectionContext.getImageData(
          0,
          0,
          DETECTION_WIDTH,
          DETECTION_HEIGHT,
        );
        const detection = regionDetectorRef.current.process(detectionPixels.data);
        if (regionStateRef.current === "detecting") {
          setRegionProgress(detection.progress);
          setRegionConfidence(detection.confidence);
        }
        if (detection.roi) {
          const wasDetected = regionStateRef.current === "detected";
          const movedToAnotherPlayer =
            wasDetected && rectangleSimilarity(roiRef.current, detection.roi) < 0.72;
          lastRegionEvidenceAtRef.current = now;
          setRegionConfidence(detection.confidence);
          if (!wasDetected) {
            regionStateRef.current = "detected";
            setRegionState("detected");
          }
          setRegionProgress(1);
          setError("");
          if (!wasDetected || movedToAnotherPlayer) {
            setRoi(detection.roi);
            analyzerRef.current.reset();
            rhythmEngineRef.current.reset();
          }
          if (desktopApi && (!wasDetected || movedToAnotherPlayer)) {
            void desktopApi.writeDiagnostics({
              event: movedToAnotherPlayer ? "video-region-retargeted" : "video-region-detected",
              confidence: detection.confidence,
              roi: detection.roi,
            });
          }
        } else if (
          regionStateRef.current === "detected" &&
          now - lastRegionEvidenceAtRef.current >= VIDEO_ABSENCE_TIMEOUT_MS
        ) {
          regionStateRef.current = "detecting";
          regionDetectorRef.current.reset();
          lastRegionEvidenceAtRef.current = now;
          setRegionState("detecting");
          setRegionConfidence(0);
          setRegionProgress(0.04);
          syncActiveRef.current = false;
          setSyncActive(false);
          smoothedIntensityRef.current = 0;
          setTelemetry((current) => ({ ...current, intensity: 0, cadenceMs: 0 }));
          void stopRumble(gamepadRef.current).catch(() => undefined);
        }
      }

      const selected = roiRef.current;
      const sourceX = selected.x * video.videoWidth;
      const sourceY = selected.y * video.videoHeight;
      const sourceWidth = selected.width * video.videoWidth;
      const sourceHeight = selected.height * video.videoHeight;

      if (syncActiveRef.current) {
        analysisContext.drawImage(
          video,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          0,
          0,
          ANALYSIS_WIDTH,
          ANALYSIS_HEIGHT,
        );
        const pixels = analysisContext.getImageData(0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT);
        const sample = analyzerRef.current.analyze(pixels.data);
        diagnosticCountersRef.current.analyzedFrames += 1;
        const currentSettings = settingsRef.current;
        let cadenceMs = 0;
        if (currentSettings.outputMode === "smart") {
          const pulse = rhythmEngineRef.current.process(sample, now, {
            threshold: currentSettings.threshold / 100,
            sensitivity: currentSettings.sensitivity,
            rhythm: currentSettings.rhythm,
          });
          smoothedIntensityRef.current = pulse.displayIntensity;
          cadenceMs = pulse.cadenceMs;
          if (pulse.trigger) {
            sendRumble(
              pulse.strong * (currentSettings.strongMotor / 100),
              pulse.weak * (currentSettings.weakMotor / 100),
              pulse.duration,
            );
          }
        } else {
          const threshold = currentSettings.threshold / 100;
          const mapped = clamp(
            ((sample.raw - threshold) / Math.max(1 - threshold, 0.01)) * currentSettings.sensitivity,
            0,
            1,
          );
          const response = currentSettings.response / 100;
          const smoothing =
            mapped > smoothedIntensityRef.current
              ? 0.25 + response * 0.65
              : 0.04 + response * 0.25;
          smoothedIntensityRef.current +=
            (mapped - smoothedIntensityRef.current) * smoothing;

          if (now - lastRumbleAtRef.current >= 55 && smoothedIntensityRef.current > 0.012) {
            lastRumbleAtRef.current = now;
            const intensity = smoothedIntensityRef.current;
            sendRumble(
              intensity * (currentSettings.strongMotor / 100),
              intensity * (currentSettings.weakMotor / 100),
              72,
            );
          }
        }

        frameCountRef.current += 1;
        const fpsElapsed = now - fpsWindowRef.current;
        if (fpsElapsed >= 1000) {
          currentFpsRef.current = Math.round((frameCountRef.current * 1000) / fpsElapsed);
          frameCountRef.current = 0;
          fpsWindowRef.current = now;
        }
        if (now - lastTelemetryAtRef.current >= 80) {
          lastTelemetryAtRef.current = now;
          setTelemetry({
            raw: sample.raw,
            intensity: smoothedIntensityRef.current,
            dx: sample.dx,
            dy: sample.dy,
            fps: currentFpsRef.current,
            cadenceMs,
          });
        }
      }

      if (regionStateRef.current === "detected" || regionStateRef.current === "manual") {
        drawSelection(context, selected, canvas.width, canvas.height);
      }
    };

    const scheduleFrame = () => {
      if (cancelled) return;
      const videoWithFrameCallback = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (callback: (now: number) => void) => number;
      };
      if (videoWithFrameCallback.requestVideoFrameCallback) {
        frameRequest = videoWithFrameCallback.requestVideoFrameCallback((now) => {
          renderFrame(now);
          scheduleFrame();
        });
      } else {
        frameRequest = requestAnimationFrame((now) => {
          renderFrame(now);
          scheduleFrame();
        });
      }
    };

    if (isDesktop) {
      renderFrame(performance.now());
      desktopInterval = window.setInterval(
        () => renderFrame(performance.now()),
        DESKTOP_ANALYSIS_INTERVAL_MS,
      );
    } else {
      scheduleFrame();
    }
    return () => {
      cancelled = true;
      window.clearInterval(desktopInterval);
      cancelAnimationFrame(frameRequest);
    };
  }, [captureState, isDesktop]);

  const beginSelection = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (captureState !== "active") return;
    regionStateRef.current = "manual";
    regionDetectorRef.current.reset();
    setRegionState("manual");
    setRegionConfidence(0);
    setRegionProgress(1);
    const point = pointerToNormalized(event);
    selectionStartRef.current = point;
    setRoi({ x: point.x, y: point.y, width: 0.01, height: 0.01 });
    setIsSelecting(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveSelection = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = selectionStartRef.current;
    if (!start) return;
    const point = pointerToNormalized(event);
    const x = Math.min(start.x, point.x);
    const y = Math.min(start.y, point.y);
    setRoi({
      x,
      y,
      width: Math.max(0.01, Math.abs(point.x - start.x)),
      height: Math.max(0.01, Math.abs(point.y - start.y)),
    });
  };

  const finishSelection = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!selectionStartRef.current) return;
    selectionStartRef.current = null;
    setIsSelecting(false);
    event.currentTarget.releasePointerCapture(event.pointerId);
    setRoi((current) => ({
      x: clamp(current.x, 0, 0.95),
      y: clamp(current.y, 0, 0.95),
      width: clamp(current.width, 0.05, 1 - current.x),
      height: clamp(current.height, 0.05, 1 - current.y),
    }));
  };

  const restartRegionDetection = useCallback(async () => {
    if (captureStateRef.current !== "active") return;
    await stopSync();
    setError("");
    regionDetectorRef.current.reset();
    lastRegionDetectionAtRef.current = 0;
    regionStateRef.current = "detecting";
    setRegionState("detecting");
    setRegionConfidence(0);
    setRegionProgress(0.04);
  }, [stopSync]);

  const toggleAutoMode = useCallback(async () => {
    if (autoEnabledRef.current) {
      await disableAutoMode();
      return;
    }

    setError("");
    autoEnabledRef.current = true;
    setAutoEnabled(true);
    const started = captureStateRef.current === "active" || await startCapture();
    if (!started) {
      autoEnabledRef.current = false;
      setAutoEnabled(false);
    }
  }, [disableAutoMode, startCapture]);

  useEffect(() => {
    const api = desktopApi;
    if (!api) return;
    api.setToggleRecognitionHandler(() => {
      void toggleAutoMode();
    });
    return () => api.setToggleRecognitionHandler(null);
  }, [toggleAutoMode]);

  const testController = async () => {
    setError("");
    const activeGamepad = findGamepad();
    setGamepad(activeGamepad);
    const nativeStatus = desktopApi ? await refreshXInputStatus() : null;
    if (desktopApi && !nativeStatus?.available) {
      setError("Windows XInput 没有检测到 Xbox 手柄");
      return;
    }
    if (!desktopApi && !activeGamepad) {
      setError("请先按一下手柄按键");
      return;
    }
    const didRumble = await rumble(activeGamepad, 0.8, 0.55, 450).catch(() => false);
    if (!didRumble) setError("未检测到可用的震动执行器");
  };

  const toggleAlwaysOnTop = async () => {
    if (!desktopApi) return;
    const nextValue = !alwaysOnTop;
    const applied = await desktopApi.setAlwaysOnTop(nextValue).catch(() => false);
    setAlwaysOnTop(applied);
  };

  const rumbleAvailable = xinputStatus.available || supportsRumble(gamepad);
  const regionReady = regionState === "detected" || regionState === "manual";
  useEffect(() => {
    const shouldAnalyze =
      autoEnabled &&
      captureState === "active" &&
      regionReady &&
      rumbleAvailable;
    if (shouldAnalyze && !syncActiveRef.current) {
      analyzerRef.current.reset();
      rhythmEngineRef.current.reset();
      smoothedIntensityRef.current = 0;
      syncActiveRef.current = true;
      setSyncActive(true);
    } else if (!shouldAnalyze && syncActiveRef.current) {
      void stopSync();
    }
  }, [autoEnabled, captureState, regionReady, rumbleAvailable, stopSync]);
  const gamepadName = useMemo(() => cleanGamepadName(gamepad?.id), [gamepad?.id]);
  const controllerName = xinputStatus.available
    ? `XInput 控制器 ${xinputStatus.controllerIndex + 1}`
    : gamepadName;

  const refreshControllerStatus = () => {
    updateGamepad();
    if (desktopApi) void refreshXInputStatus();
  };
  const screenSources = useMemo(
    () => desktopSources.filter((source) => source.kind === "screen"),
    [desktopSources],
  );
  const windowSources = useMemo(
    () => desktopSources.filter((source) => source.kind === "window"),
    [desktopSources],
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Vibrate size={18} /></span>
          <div>
            <strong>Rumble Sync</strong>
            <span>{isDesktop ? "Windows 画面 · Xbox 手柄" : "Chrome 视频 · Xbox 手柄"}</span>
          </div>
        </div>
        <div className="topbar-actions">
          {isDesktop ? (
            <button
              className={`icon-button ${alwaysOnTop ? "active" : ""}`}
              type="button"
              title={alwaysOnTop ? "取消窗口置顶" : "窗口置顶"}
              aria-label={alwaysOnTop ? "取消窗口置顶" : "窗口置顶"}
              onClick={() => void toggleAlwaysOnTop()}
            >
              {alwaysOnTop ? <PinOff size={17} /> : <Pin size={17} />}
            </button>
          ) : null}
          <span className={`live-indicator ${syncActive ? "active" : autoEnabled ? "waiting" : ""}`}>
            <i /> {syncActive ? "视频同步中" : autoEnabled ? "自动等待中" : "已关闭"}
          </span>
          <button
            className="icon-button danger"
            type="button"
            title="关闭自动模式 (Esc)"
            aria-label="关闭自动模式"
            onClick={() => void disableAutoMode()}
            disabled={!autoEnabled && captureState === "idle"}
          >
            <Square size={18} fill="currentColor" />
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="stage-section" aria-label="视频分析区域">
          <div className="stage-toolbar">
            <div>
              <h1>视频画面</h1>
              <span>{captureLabel}</span>
            </div>
            <div className="toolbar-actions">
              {isDesktop ? (
                <div className="source-picker">
                  <AppWindow size={16} aria-hidden="true" />
                  <select
                    aria-label="捕获来源"
                    value={selectedSourceId}
                    onChange={(event) => setSelectedSourceId(event.target.value)}
                    disabled={sourceLoading || captureState === "active"}
                  >
                    {screenSources.length ? (
                      <optgroup label="显示器">
                        {screenSources.map((source) => (
                          <option key={source.id} value={source.id}>{source.name}</option>
                        ))}
                      </optgroup>
                    ) : null}
                    {windowSources.length ? (
                      <optgroup label="窗口">
                        {windowSources.map((source) => (
                          <option key={source.id} value={source.id}>{source.name}</option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                  <button
                    className="source-refresh"
                    type="button"
                    title="刷新捕获来源"
                    aria-label="刷新捕获来源"
                    disabled={sourceLoading || captureState === "active"}
                    onClick={() => void refreshDesktopSources()}
                  >
                    <RotateCcw size={15} className={sourceLoading ? "spinning" : ""} />
                  </button>
                </div>
              ) : null}
              <button className="secondary-button" type="button" onClick={() => void restartRegionDetection()} disabled={captureState !== "active"}>
                <Crosshair size={17} /> 重新识别
              </button>
            </div>
          </div>

          <div className={`video-stage ${isSelecting ? "selecting" : ""}`} style={{ aspectRatio: stageAspect }}>
            <video ref={videoRef} muted playsInline />
            <canvas
              ref={canvasRef}
              onPointerDown={beginSelection}
              onPointerMove={moveSelection}
              onPointerUp={finishSelection}
              onPointerCancel={finishSelection}
            />
            {captureState !== "active" ? (
              <div className="empty-stage">
                <MonitorUp size={32} strokeWidth={1.6} />
                <strong>{captureState === "starting" ? "正在启动自动捕获" : "开启右侧自动模式"}</strong>
                <span>{isDesktop ? "一次开启，之后自动等待视频" : "首次开启时选择视频标签页"}</span>
              </div>
            ) : null}
            {captureState === "active" && regionState === "detecting" ? (
              <div className="detection-overlay" aria-live="polite">
                <div className="detection-scanner"><i /></div>
                <strong>正在识别视频播放器</strong>
                <span>请保持视频播放；也可直接拖拽手动框选</span>
                <div className="detection-progress" aria-label={`播放器识别进度 ${Math.round(regionProgress * 100)}%`}>
                  <i style={{ width: `${regionProgress * 100}%` }} />
                </div>
              </div>
            ) : null}
            <div className={`stage-corner-label ${regionState}`}>
              <Crosshair size={14} />
              {regionState === "detecting"
                ? `扫描中 ${Math.round(regionProgress * 100)}%`
                : regionState === "detected"
                  ? `播放器 ${Math.round(regionConfidence * 100)}%`
                  : regionState === "manual"
                    ? "手动区域"
                    : "等待画面"}
            </div>
          </div>

          <div className="telemetry-strip">
            <div className="meter-block">
              <span>震动输出</span>
              <div className="meter-track" aria-label={`震动输出 ${Math.round(telemetry.intensity * 100)}%`}>
                <i style={{ width: `${telemetry.intensity * 100}%` }} />
              </div>
              <strong>{Math.round(telemetry.intensity * 100)}%</strong>
            </div>
            <div className="telemetry-value"><span>画面抖动</span><strong>{Math.round(telemetry.raw * 100)}</strong></div>
            <div className="telemetry-value"><span>节拍间隔</span><strong>{telemetry.cadenceMs ? `${telemetry.cadenceMs} ms` : "—"}</strong></div>
            <div className="telemetry-value"><span>分析帧率</span><strong>{telemetry.fps || "—"}</strong></div>
          </div>
        </section>

        <aside className="control-rail" aria-label="同步控制">
          <section className="control-section status-section">
            <div className="section-heading">
              <h2>一键自动模式</h2>
              <button className="icon-button" type="button" title="重新检测设备" aria-label="重新检测设备" onClick={refreshControllerStatus}>
                <RotateCcw size={16} />
              </button>
            </div>
            <StatusLine
              icon={MonitorUp}
              label={isDesktop ? "桌面画面" : "视频源"}
              value={captureState === "active" ? "已连接" : captureState === "error" ? "错误" : "未连接"}
              state={captureState === "active" ? "ready" : captureState === "error" ? "warning" : "idle"}
            />
            <StatusLine
              icon={Crosshair}
              label="播放器区域"
              value={regionState === "detected"
                ? `已识别 ${Math.round(regionConfidence * 100)}%`
                : regionState === "manual"
                  ? "手动框选"
                  : regionState === "detecting"
                    ? `识别中 ${Math.round(regionProgress * 100)}%`
                    : "等待画面"}
              state={regionReady ? "ready" : regionState === "detecting" ? "warning" : "idle"}
            />
            <StatusLine
              icon={Gamepad2}
              label="Xbox 手柄"
              value={xinputStatus.available || gamepad ? controllerName : "未检测"}
              state={rumbleAvailable ? "ready" : gamepad ? "warning" : "idle"}
            />
            <StatusLine
              icon={Vibrate}
              label="震动接口"
              value={xinputStatus.available ? "Windows XInput" : gamepad ? (supportsRumble(gamepad) ? "可用" : "不可用") : "等待设备"}
              state={rumbleAvailable ? "ready" : gamepad ? "warning" : "idle"}
            />
            <button
              className={`master-toggle ${autoEnabled ? "enabled" : ""}`}
              type="button"
              role="switch"
              aria-checked={autoEnabled}
              onClick={() => void toggleAutoMode()}
              disabled={captureState === "starting"}
            >
              <Power size={19} />
              <span>
                <strong>{autoEnabled ? "自动模式已开启" : "开启自动模式"}</strong>
                <small>{autoEnabled
                  ? syncActive
                    ? "检测到视频，正在同步震动"
                    : regionState === "detecting"
                      ? "正在等待并识别视频"
                      : "等待手柄连接"
                  : "按一次后无需继续操作"}</small>
              </span>
              <i>{autoEnabled ? "开" : "关"}</i>
            </button>
          </section>

          <details className="advanced-panel">
            <summary>
              <span>
                <strong>高级调节</strong>
                <small>一般不需要调整</small>
              </span>
              <Gauge size={17} />
            </summary>
            <section className="control-section">
            <div className="section-heading">
              <div>
                <h2>动作响应</h2>
                <span>{settings.outputMode === "smart" ? "峰值 · 反转 · 节拍" : "连续强度跟随"}</span>
              </div>
              <Activity size={18} />
            </div>
            <label className="mode-control">
              <span>输出模式</span>
              <select
                value={settings.outputMode}
                onChange={(event) => setSettings((current) => ({
                  ...current,
                  outputMode: event.target.value as Settings["outputMode"],
                }))}
              >
                <option value="smart">智能节奏</option>
                <option value="continuous">连续跟随</option>
              </select>
            </label>
            <RangeControl
              label="触发阈值"
              value={settings.threshold}
              min={0}
              max={30}
              suffix="%"
              onChange={(threshold) => setSettings((current) => ({ ...current, threshold }))}
            />
            <RangeControl
              label="灵敏度"
              value={settings.sensitivity}
              min={0.5}
              max={3}
              step={0.1}
              suffix="×"
              onChange={(sensitivity) => setSettings((current) => ({ ...current, sensitivity }))}
            />
            {settings.outputMode === "smart" ? (
              <RangeControl
                label="节奏感"
                value={settings.rhythm}
                min={0}
                max={100}
                suffix="%"
                onChange={(rhythm) => setSettings((current) => ({ ...current, rhythm }))}
              />
            ) : (
              <RangeControl
                label="响应速度"
                value={settings.response}
                min={0}
                max={100}
                suffix="%"
                onChange={(response) => setSettings((current) => ({ ...current, response }))}
              />
            )}
            </section>

            <section className="control-section">
            <div className="section-heading">
              <div>
                <h2>马达输出</h2>
                <span>Xbox 双马达</span>
              </div>
              <Gauge size={18} />
            </div>
            <RangeControl
              label="强震动马达"
              value={settings.strongMotor}
              min={0}
              max={100}
              suffix="%"
              onChange={(strongMotor) => setSettings((current) => ({ ...current, strongMotor }))}
            />
            <RangeControl
              label="弱震动马达"
              value={settings.weakMotor}
              min={0}
              max={100}
              suffix="%"
              onChange={(weakMotor) => setSettings((current) => ({ ...current, weakMotor }))}
            />
              <button className="secondary-button advanced-test-button" type="button" onClick={() => void testController()}>
                <Zap size={17} /> 测试手柄震动
              </button>
            </section>
          </details>

          <section className="safety-section">
            <ShieldAlert size={18} />
            <div>
              <strong>{isDesktop ? "一个开关，全程自动" : "安全停止"}</strong>
              <span>{isDesktop ? "LB + RB 开关自动模式 · Esc 全部停止" : "按 Esc 或顶部停止按钮"}</span>
            </div>
          </section>

          {error ? <div className="error-banner" role="alert">{error}</div> : null}
        </aside>
      </main>
    </div>
  );
}

function pointerToNormalized(event: ReactPointerEvent<HTMLCanvasElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
    y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
  };
}

function drawSelection(
  context: CanvasRenderingContext2D,
  roi: Roi,
  width: number,
  height: number,
) {
  const x = roi.x * width;
  const y = roi.y * height;
  const selectedWidth = roi.width * width;
  const selectedHeight = roi.height * height;

  context.save();
  context.fillStyle = "rgba(11, 13, 16, 0.48)";
  context.fillRect(0, 0, width, y);
  context.fillRect(0, y, x, selectedHeight);
  context.fillRect(x + selectedWidth, y, width - x - selectedWidth, selectedHeight);
  context.fillRect(0, y + selectedHeight, width, height - y - selectedHeight);
  context.strokeStyle = "#b7ff36";
  context.lineWidth = 2;
  context.setLineDash([8, 5]);
  context.strokeRect(x + 1, y + 1, selectedWidth - 2, selectedHeight - 2);
  context.restore();
}

function rectangleSimilarity(a: Roi, b: Roi) {
  const overlapWidth = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  const overlapHeight = Math.max(
    0,
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  );
  const overlap = overlapWidth * overlapHeight;
  const union = a.width * a.height + b.width * b.height - overlap;
  return union > 0 ? overlap / union : 0;
}

function cleanGamepadName(id?: string) {
  if (!id) return "未检测";
  const cleaned = id
    .replace(/\s*\(STANDARD GAMEPAD Vendor:.*$/i, "")
    .replace(/\s*\(Vendor:.*$/i, "")
    .trim();
  return cleaned.length > 22 ? `${cleaned.slice(0, 20)}…` : cleaned;
}

export default App;
