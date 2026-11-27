import type { DesktopCaptureSource } from "./core/types";

export type ControllerBackendStatus = {
  available: boolean;
  controllerIndex: number;
  backend: "xinput" | "evdev" | "none";
  label: string;
  dllName: string;
  path?: string;
  permission?: "ok" | "denied" | "missing";
  helper?: boolean;
};

/** @deprecated Use ControllerBackendStatus. Kept for the original Windows field names. */
export type XInputStatus = ControllerBackendStatus;

/** API exposed by electron/preload.cjs when running inside the desktop app. */
export type RumbleDesktopApi = {
  isDesktop: true;
  platform: string;
  displayServer: string;
  listSources: () => Promise<DesktopCaptureSource[]>;
  selectSource: (sourceId: string) => Promise<boolean>;
  setAlwaysOnTop: (enabled: boolean) => Promise<boolean>;
  setCaptureActive: (active: boolean) => Promise<boolean>;
  getControllerStatus: () => Promise<XInputStatus>;
  /** Stateful motor levels 0..1; the main process watchdog zeroes them if the renderer stalls. */
  setRumble: (strong: number, weak: number) => Promise<boolean>;
  stopRumble: () => Promise<boolean>;
  /** Double-tap D-pad down on the controller. Returns an unsubscribe function. */
  onToggleAuto: (callback: () => void) => () => void;
  clearDiagnostics: () => Promise<string>;
  writeDiagnostics: (entry: Record<string, unknown>) => void;
};

declare global {
  interface Window {
    rumbleDesktop?: RumbleDesktopApi;
  }
}

export const desktopApi: RumbleDesktopApi | undefined = window.rumbleDesktop;
