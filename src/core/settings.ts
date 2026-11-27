import { clamp } from "./math";
import type { Settings } from "./types";

const STORAGE_KEY = "rumble-sync.settings.v2";

export const DEFAULT_SETTINGS: Settings = {
  outputMode: "smart",
  threshold: 9,
  sensitivity: 1.5,
  response: 68,
  rhythm: 72,
  strongMotor: 88,
  weakMotor: 52,
};

export type PresetName = "gentle" | "standard" | "intense";

export const PRESETS: Record<PresetName, { label: string; settings: Settings }> = {
  gentle: {
    label: "轻柔",
    settings: {
      outputMode: "smart",
      threshold: 12,
      sensitivity: 1.1,
      response: 55,
      rhythm: 55,
      strongMotor: 62,
      weakMotor: 40,
    },
  },
  standard: {
    label: "标准",
    settings: { ...DEFAULT_SETTINGS },
  },
  intense: {
    label: "强劲",
    settings: {
      outputMode: "smart",
      threshold: 6,
      sensitivity: 2.1,
      response: 80,
      rhythm: 85,
      strongMotor: 100,
      weakMotor: 78,
    },
  },
};

export function sanitizeSettings(raw: Partial<Settings> | null | undefined): Settings {
  const base = DEFAULT_SETTINGS;
  if (!raw || typeof raw !== "object") return { ...base };
  return {
    outputMode: raw.outputMode === "continuous" ? "continuous" : "smart",
    threshold: clamp(Number(raw.threshold ?? base.threshold) || 0, 0, 30),
    sensitivity: clamp(Number(raw.sensitivity ?? base.sensitivity) || 0, 0.5, 3),
    response: clamp(Number(raw.response ?? base.response) || 0, 0, 100),
    rhythm: clamp(Number(raw.rhythm ?? base.rhythm) || 0, 0, 100),
    strongMotor: clamp(Number(raw.strongMotor ?? base.strongMotor) || 0, 0, 100),
    weakMotor: clamp(Number(raw.weakMotor ?? base.weakMotor) || 0, 0, 100),
  };
}

export function loadSettings(): Settings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return sanitizeSettings(JSON.parse(raw) as Partial<Settings>);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage may be unavailable (private mode); settings just won't persist.
  }
}
