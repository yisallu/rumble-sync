import { Pin, PinOff, Square, Vibrate } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { SyncEngine } from "../core/engine";
import { ControlRail } from "./ControlRail";
import { Stage } from "./Stage";
import { TelemetryStrip } from "./TelemetryStrip";

const engine = new SyncEngine();

function App() {
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") engine.stopAll();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Vibrate size={18} /></span>
          <div>
            <strong>Rumble Sync</strong>
            <span>{brandSubtitle(snapshot)}</span>
          </div>
        </div>
        <div className="topbar-actions">
          {snapshot.isDesktop ? (
            <button
              className={`icon-button ${snapshot.alwaysOnTop ? "active" : ""}`}
              type="button"
              title={snapshot.alwaysOnTop ? "取消窗口置顶" : "窗口置顶"}
              aria-label={snapshot.alwaysOnTop ? "取消窗口置顶" : "窗口置顶"}
              onClick={() => void engine.toggleAlwaysOnTop()}
            >
              {snapshot.alwaysOnTop ? <PinOff size={17} /> : <Pin size={17} />}
            </button>
          ) : null}
          <span
            className={`live-indicator ${snapshot.syncing ? "active" : snapshot.power ? "waiting" : ""}`}
          >
            <i /> {liveLabel(snapshot)}
          </span>
          <button
            className="icon-button danger"
            type="button"
            title="关闭自动模式 (Esc)"
            aria-label="关闭自动模式"
            onClick={() => engine.stopAll()}
            disabled={!snapshot.power && snapshot.capture === "idle"}
          >
            <Square size={18} fill="currentColor" />
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="stage-section" aria-label="视频分析区域">
          <Stage engine={engine} snapshot={snapshot} />
          <TelemetryStrip engine={engine} snapshot={snapshot} />
        </section>
        <ControlRail engine={engine} snapshot={snapshot} />
      </main>
    </div>
  );
}

function liveLabel(snapshot: {
  syncing: boolean;
  power: boolean;
  capture: string;
}) {
  if (snapshot.syncing) return "视频同步中";
  if (snapshot.power) return "自动等待中";
  if (snapshot.capture === "active") return "已暂停";
  return "已关闭";
}

function brandSubtitle(snapshot: { isDesktop: boolean; platform: string }) {
  if (!snapshot.isDesktop) return "Chrome 视频 · Xbox 手柄";
  if (snapshot.platform === "linux") return "Linux 画面 · Xbox 手柄";
  if (snapshot.platform === "darwin") return "macOS 画面 · Xbox 手柄";
  return "Windows 画面 · Xbox 手柄";
}

export default App;
