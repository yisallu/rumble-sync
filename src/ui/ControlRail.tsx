import {
  Activity,
  Crosshair,
  Gamepad2,
  Gauge,
  MonitorUp,
  Power,
  ShieldAlert,
  Vibrate,
  Zap,
} from "lucide-react";
import type { SyncEngine } from "../core/engine";
import { PRESETS, type PresetName } from "../core/settings";
import type { EngineSnapshot } from "../core/types";
import { RangeControl } from "./RangeControl";
import { StatusLine } from "./StatusLine";

type ControlRailProps = {
  engine: SyncEngine;
  snapshot: EngineSnapshot;
};

export function ControlRail({ engine, snapshot }: ControlRailProps) {
  const { settings, controller } = snapshot;
  const regionReady = snapshot.region === "locked" || snapshot.region === "manual";

  return (
    <aside className="control-rail" aria-label="同步控制">
      <section className="control-section status-section">
        <div className="section-heading">
          <h2>一键自动模式</h2>
        </div>
        <StatusLine
          icon={MonitorUp}
          label={snapshot.isDesktop ? "桌面画面" : "视频源"}
          value={
            snapshot.capture === "active"
              ? "已连接"
              : snapshot.capture === "error"
                ? "错误"
                : "未连接"
          }
          state={
            snapshot.capture === "active"
              ? "ready"
              : snapshot.capture === "error"
                ? "warning"
                : "idle"
          }
        />
        <StatusLine
          icon={Crosshair}
          label="播放器区域"
          value={
            snapshot.region === "locked"
              ? `已识别 ${Math.round(snapshot.regionConfidence * 100)}%`
              : snapshot.region === "manual"
                ? "手动框选"
                : snapshot.region === "searching"
                  ? `识别中 ${Math.round(snapshot.regionProgress * 100)}%`
                  : "等待画面"
          }
          state={regionReady ? "ready" : snapshot.region === "searching" ? "warning" : "idle"}
        />
        <StatusLine
          icon={Gamepad2}
          label="Xbox 手柄"
          value={controller.connected ? controller.label : "未检测"}
          state={controller.rumbleCapable ? "ready" : controller.connected ? "warning" : "idle"}
        />
        <StatusLine
          icon={Vibrate}
          label="震动接口"
          value={
            controller.transport === "xinput"
              ? "Windows XInput"
              : controller.transport === "evdev"
                ? controller.rumbleCapable
                  ? "Linux evdev"
                  : controller.label
                : controller.transport === "gamepad-api"
                  ? controller.rumbleCapable
                    ? "浏览器 Gamepad API"
                    : "不可用"
                  : "等待设备"
          }
          state={controller.rumbleCapable ? "ready" : controller.connected ? "warning" : "idle"}
        />
        <button
          className={`master-toggle ${snapshot.power ? "enabled" : ""}`}
          type="button"
          role="switch"
          aria-checked={snapshot.power}
          onClick={() => void engine.togglePower()}
          disabled={snapshot.capture === "starting"}
        >
          <Power size={19} />
          <span>
            <strong>{snapshot.power ? "自动模式已开启" : "开启自动模式"}</strong>
            <small>
              {snapshot.power
                ? snapshot.syncing
                  ? "检测到视频，正在同步震动"
                  : snapshot.region === "searching"
                    ? "正在等待并识别视频"
                    : regionReady
                      ? "等待手柄连接"
                      : "正在启动捕获"
                : "按一次后无需继续操作"}
            </small>
          </span>
          <i>{snapshot.power ? "开" : "关"}</i>
        </button>
      </section>

      <details className="advanced-panel">
        <summary>
          <span>
            <strong>高级调节</strong>
            <small>预设已适合大多数视频</small>
          </span>
          <Gauge size={17} />
        </summary>

        <section className="control-section">
          <div className="section-heading">
            <div>
              <h2>强度预设</h2>
              <span>一键设定所有参数</span>
            </div>
            <Activity size={18} />
          </div>
          <div className="preset-row">
            {(Object.keys(PRESETS) as PresetName[]).map((name) => (
              <button
                key={name}
                className="secondary-button"
                type="button"
                onClick={() => engine.updateSettings(PRESETS[name].settings)}
              >
                {PRESETS[name].label}
              </button>
            ))}
          </div>
          <label className="mode-control">
            <span>输出模式</span>
            <select
              value={settings.outputMode}
              onChange={(event) =>
                engine.updateSettings({
                  outputMode: event.target.value as EngineSnapshot["settings"]["outputMode"],
                })
              }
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
            onChange={(threshold) => engine.updateSettings({ threshold })}
          />
          <RangeControl
            label="灵敏度"
            value={settings.sensitivity}
            min={0.5}
            max={3}
            step={0.1}
            suffix="×"
            onChange={(sensitivity) => engine.updateSettings({ sensitivity })}
          />
          {settings.outputMode === "smart" ? (
            <RangeControl
              label="节奏感"
              value={settings.rhythm}
              min={0}
              max={100}
              suffix="%"
              onChange={(rhythm) => engine.updateSettings({ rhythm })}
            />
          ) : (
            <RangeControl
              label="响应速度"
              value={settings.response}
              min={0}
              max={100}
              suffix="%"
              onChange={(response) => engine.updateSettings({ response })}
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
            onChange={(strongMotor) => engine.updateSettings({ strongMotor })}
          />
          <RangeControl
            label="弱震动马达"
            value={settings.weakMotor}
            min={0}
            max={100}
            suffix="%"
            onChange={(weakMotor) => engine.updateSettings({ weakMotor })}
          />
          <button
            className="secondary-button advanced-test-button"
            type="button"
            onClick={() => void engine.testRumble()}
          >
            <Zap size={17} /> 测试手柄震动
          </button>
        </section>
      </details>

      <section className="safety-section">
        <ShieldAlert size={18} />
        <div>
          <strong>{snapshot.isDesktop ? "一个开关，全程自动" : "安全停止"}</strong>
          <span>
            {snapshot.isDesktop
              ? "双击 ↓ 开关自动模式 · Esc 停止并释放捕获"
              : "按 Esc 或顶部停止按钮"}
          </span>
        </div>
      </section>

      {snapshot.error ? <div className="error-banner" role="alert">{snapshot.error}</div> : null}
    </aside>
  );
}
