export type DesktopCaptureSource = {
  id: string;
  name: string;
  displayId: string;
  kind: "screen" | "window";
};

export type RumbleDesktopApi = {
  isDesktop: true;
  listSources: () => Promise<DesktopCaptureSource[]>;
  selectSource: (sourceId: string) => Promise<boolean>;
  setAlwaysOnTop: (enabled: boolean) => Promise<boolean>;
  setCaptureActive: (active: boolean) => Promise<boolean>;
  clearDiagnostics: () => Promise<string>;
  writeDiagnostics: (entry: Record<string, unknown>) => Promise<boolean>;
  getXInputStatus: () => Promise<{
    available: boolean;
    controllerIndex: number;
    dllName: string;
  }>;
  xinputRumble: (
    strongMagnitude: number,
    weakMagnitude: number,
    duration: number,
  ) => Promise<{
    success: boolean;
    reason: string;
    controllerIndex: number;
    dllName?: string;
  }>;
  xinputStop: () => Promise<boolean>;
  setToggleRecognitionHandler: (callback: (() => void) | null) => void;
};

declare global {
  interface Window {
    rumbleDesktop?: RumbleDesktopApi;
  }
}

export const desktopApi = window.rumbleDesktop;
