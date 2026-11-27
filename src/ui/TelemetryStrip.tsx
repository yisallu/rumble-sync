import type { SyncEngine } from "../core/engine";
import type { EngineSnapshot } from "../core/types";
import { MotionScope } from "./MotionScope";

type TelemetryStripProps = {
  engine: SyncEngine;
  snapshot: EngineSnapshot;
};

export function TelemetryStrip({ engine, snapshot }: TelemetryStripProps) {
  const { telemetry } = snapshot;
  const analyzing =
    snapshot.capture === "active" &&
    snapshot.power &&
    (snapshot.region === "locked" || snapshot.region === "manual");

  return (
    <div className="telemetry-strip">
      <div className="scope-block">
        <div className="scope-header">
          <span>运动信号 · 最近 6 秒</span>
          <span className="scope-legend">
            <i className="legend-signal" /> 速度
            <i className="legend-output" /> 输出
            <i className="legend-stroke" /> 节拍
          </span>
        </div>
        <MotionScope engine={engine} active={analyzing} />
      </div>
      <div className="meter-block">
        <span>震动输出</span>
        <div className="meter-track" aria-label={`震动输出 ${Math.round(telemetry.output * 100)}%`}>
          <i style={{ width: `${telemetry.output * 100}%` }} />
        </div>
        <strong>{Math.round(telemetry.output * 100)}%</strong>
      </div>
      <div className="telemetry-value">
        <span>动作强度</span>
        <strong>{Math.round(telemetry.intensity * 100)}%</strong>
      </div>
      <div className="telemetry-value">
        <span>节拍间隔</span>
        <strong>
          {telemetry.periodMs ? `${telemetry.periodMs} ms` : "—"}
          {telemetry.locked ? <em className="locked-tag">已锁定</em> : null}
        </strong>
      </div>
      <div className="telemetry-value">
        <span>分析帧率</span>
        <strong>{analyzing && telemetry.fps ? telemetry.fps : "—"}</strong>
      </div>
    </div>
  );
}
