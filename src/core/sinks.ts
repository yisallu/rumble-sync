import type { RumbleDesktopApi } from "../desktop";
import { clamp } from "./math";

export type RumbleGamepad = Gamepad & {
  vibrationActuator?: {
    type?: string;
    playEffect?: (
      type: "dual-rumble",
      options: {
        duration: number;
        startDelay: number;
        strongMagnitude: number;
        weakMagnitude: number;
      },
    ) => Promise<string>;
    reset?: () => Promise<string>;
  };
};

export function findGamepad(): RumbleGamepad | null {
  const gamepads = navigator.getGamepads?.() ?? [];
  const connected = Array.from(gamepads).filter(Boolean) as RumbleGamepad[];
  return (
    connected.find((gamepad) => gamepad.mapping === "standard") ??
    connected[0] ??
    null
  );
}

export function supportsRumble(gamepad: RumbleGamepad | null) {
  return Boolean(gamepad?.vibrationActuator?.playEffect);
}

/**
 * A stateful haptic output. `setLevels` is called from the 60 Hz haptic loop
 * with absolute motor levels; implementations dedupe/rate-limit internally.
 */
export type HapticSink = {
  setLevels(strong: number, weak: number): void;
  stop(): void;
};

const LEVEL_EPSILON = 1 / 255;

/** Desktop path: main-process rumble (Windows XInput / Linux evdev) + watchdog heartbeat. */
export class XInputSink implements HapticSink {
  private lastStrong = 0;
  private lastWeak = 0;
  private lastSentAt = 0;

  constructor(private readonly api: RumbleDesktopApi) {}

  setLevels(strong: number, weak: number) {
    const nextStrong = clamp(strong, 0, 1);
    const nextWeak = clamp(weak, 0, 1);
    const now = performance.now();
    const changed =
      Math.abs(nextStrong - this.lastStrong) >= LEVEL_EPSILON ||
      Math.abs(nextWeak - this.lastWeak) >= LEVEL_EPSILON;
    const active = nextStrong > 0 || nextWeak > 0 || this.lastStrong > 0 || this.lastWeak > 0;
    // Heartbeat keeps the main-process watchdog fed while levels hold steady.
    if (!changed && (!active || now - this.lastSentAt < 250)) return;

    this.lastStrong = nextStrong;
    this.lastWeak = nextWeak;
    this.lastSentAt = now;
    void this.api.setRumble(nextStrong, nextWeak);
  }

  stop() {
    this.lastStrong = 0;
    this.lastWeak = 0;
    this.lastSentAt = performance.now();
    void this.api.stopRumble();
  }
}

/**
 * Browser path: the Gamepad API is effect-based, so continuous output is
 * emulated by re-issuing a short dual-rumble effect; each new effect replaces
 * the previous one in Chromium.
 */
export class GamepadSink implements HapticSink {
  private lastStrong = 0;
  private lastWeak = 0;
  private lastSentAt = 0;
  private active = false;

  setLevels(strong: number, weak: number) {
    const nextStrong = clamp(strong, 0, 1);
    const nextWeak = clamp(weak, 0, 1);
    const now = performance.now();

    if (nextStrong < 0.01 && nextWeak < 0.01) {
      if (this.active) this.stop();
      return;
    }

    const changed =
      Math.abs(nextStrong - this.lastStrong) >= 0.02 ||
      Math.abs(nextWeak - this.lastWeak) >= 0.02;
    if (!changed && now - this.lastSentAt < 60) return;

    const actuator = findGamepad()?.vibrationActuator;
    if (!actuator?.playEffect) return;
    this.lastStrong = nextStrong;
    this.lastWeak = nextWeak;
    this.lastSentAt = now;
    this.active = true;
    actuator
      .playEffect("dual-rumble", {
        duration: 160,
        startDelay: 0,
        strongMagnitude: nextStrong,
        weakMagnitude: nextWeak,
      })
      .catch(() => undefined);
  }

  stop() {
    this.active = false;
    this.lastStrong = 0;
    this.lastWeak = 0;
    const actuator = findGamepad()?.vibrationActuator;
    if (actuator?.reset) {
      actuator.reset().catch(() => undefined);
    } else if (actuator?.playEffect) {
      actuator
        .playEffect("dual-rumble", {
          duration: 1,
          startDelay: 0,
          strongMagnitude: 0,
          weakMagnitude: 0,
        })
        .catch(() => undefined);
    }
  }
}
