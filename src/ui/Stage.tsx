import { AppWindow, Crosshair, MonitorUp, RotateCcw } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { SyncEngine } from "../core/engine";
import { clamp } from "../core/math";
import type { EngineSnapshot } from "../core/types";

type StageProps = {
  engine: SyncEngine;
  snapshot: EngineSnapshot;
};

export function Stage({ engine, snapshot }: StageProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const selectionStartRef = useRef<{ x: number; y: number } | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    engine.init(video, canvas);
    return () => engine.dispose();
  }, [engine]);

  const beginSelection = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (snapshot.capture !== "active") return;
    const point = pointerToNormalized(event);
    selectionStartRef.current = point;
    setIsSelecting(true);
    engine.setRoi({ x: point.x, y: point.y, width: 0.01, height: 0.01 }, { commit: false });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveSelection = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = selectionStartRef.current;
    if (!start) return;
    const point = pointerToNormalized(event);
    engine.setRoi(
      {
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        width: Math.max(0.01, Math.abs(point.x - start.x)),
        height: Math.max(0.01, Math.abs(point.y - start.y)),
      },
      { commit: false },
    );
  };

  const finishSelection = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = selectionStartRef.current;
    if (!start) return;
    selectionStartRef.current = null;
    setIsSelecting(false);
    event.currentTarget.releasePointerCapture(event.pointerId);
    const point = pointerToNormalized(event);
    engine.setRoi(
      {
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        width: Math.max(0.05, Math.abs(point.x - start.x)),
        height: Math.max(0.05, Math.abs(point.y - start.y)),
      },
      { commit: true },
    );
  };

  const screenSources = useMemo(
    () => snapshot.sources.filter((source) => source.kind === "screen"),
    [snapshot.sources],
  );
  const windowSources = useMemo(
    () => snapshot.sources.filter((source) => source.kind === "window"),
    [snapshot.sources],
  );

  return (
    <>
      <div className="stage-toolbar">
        <div>
          <h1>视频画面</h1>
          <span>{snapshot.sourceLabel}</span>
        </div>
        <div className="toolbar-actions">
          {snapshot.isDesktop && snapshot.displayServer !== "wayland" ? (
            <div className="source-picker">
              <AppWindow size={16} aria-hidden="true" />
              <select
                aria-label="捕获来源"
                value={snapshot.selectedSourceId}
                onChange={(event) => engine.setSelectedSource(event.target.value)}
                disabled={snapshot.sourcesLoading || snapshot.capture === "active"}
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
                disabled={snapshot.sourcesLoading || snapshot.capture === "active"}
                onClick={() => void engine.refreshSources()}
              >
                <RotateCcw size={15} className={snapshot.sourcesLoading ? "spinning" : ""} />
              </button>
            </div>
          ) : null}
          <button
            className="secondary-button"
            type="button"
            onClick={() => engine.redetect()}
            disabled={snapshot.capture !== "active"}
          >
            <Crosshair size={17} /> 重新识别
          </button>
        </div>
      </div>

      <div
        className={`video-stage ${isSelecting ? "selecting" : ""}`}
        style={{ aspectRatio: snapshot.stageAspect }}
      >
        <video ref={videoRef} muted playsInline />
        <canvas
          ref={canvasRef}
          onPointerDown={beginSelection}
          onPointerMove={moveSelection}
          onPointerUp={finishSelection}
          onPointerCancel={finishSelection}
        />
        {snapshot.capture !== "active" ? (
          <div className="empty-stage">
            <MonitorUp size={32} strokeWidth={1.6} />
            <strong>{snapshot.capture === "starting" ? "正在启动自动捕获" : "开启右侧自动模式"}</strong>
            <span>
              {stageIdleHint(snapshot)}
            </span>
          </div>
        ) : null}
        {snapshot.capture === "active" && snapshot.region === "searching" ? (
          <div className="detection-overlay" aria-live="polite">
            <div className="detection-scanner"><i /></div>
            <strong>正在识别视频播放器</strong>
            <span>请保持视频播放；也可直接拖拽手动框选</span>
            <div
              className="detection-progress"
              aria-label={`播放器识别进度 ${Math.round(snapshot.regionProgress * 100)}%`}
            >
              <i style={{ width: `${snapshot.regionProgress * 100}%` }} />
            </div>
          </div>
        ) : null}
        <div className={`stage-corner-label ${snapshot.region}`}>
          <Crosshair size={14} />
          {snapshot.region === "searching"
            ? `扫描中 ${Math.round(snapshot.regionProgress * 100)}%`
            : snapshot.region === "locked"
              ? `播放器 ${Math.round(snapshot.regionConfidence * 100)}%`
              : snapshot.region === "manual"
                ? "手动区域"
                : "等待画面"}
        </div>
      </div>
    </>
  );
}

function stageIdleHint(snapshot: EngineSnapshot) {
  if (!snapshot.isDesktop) return "首次开启时选择视频标签页";
  if (snapshot.displayServer === "wayland") {
    return "第一次开启选一次屏幕；之后开关不再询问。Esc 才释放捕获";
  }
  return "一次开启，之后自动等待视频";
}

function pointerToNormalized(event: ReactPointerEvent<HTMLCanvasElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
    y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
  };
}
