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
  hapticActuators?: Array<{
    pulse?: (value: number, duration: number) => Promise<boolean>;
  }>;
};

export function findGamepad() {
  const gamepads = navigator.getGamepads?.() ?? [];
  const connected = Array.from(gamepads).filter(Boolean) as RumbleGamepad[];
  return (
    connected.find((gamepad) => gamepad.mapping === "standard") ??
    connected[0] ??
    null
  );
}

export function supportsRumble(gamepad: RumbleGamepad | null) {
  return Boolean(
    gamepad?.vibrationActuator?.playEffect || gamepad?.hapticActuators?.[0]?.pulse,
  );
}

export async function rumble(
  gamepad: RumbleGamepad | null,
  strongMagnitude: number,
  weakMagnitude: number,
  duration = 70,
) {
  if (desktopApi) {
    const result = await desktopApi.xinputRumble(
      strongMagnitude,
      weakMagnitude,
      duration,
    );
    return result.success;
  }
  if (!gamepad) return false;
  if (gamepad.vibrationActuator?.playEffect) {
    await gamepad.vibrationActuator.playEffect("dual-rumble", {
      duration,
      startDelay: 0,
      strongMagnitude,
      weakMagnitude,
    });
    return true;
  }

  const actuator = gamepad.hapticActuators?.[0];
  if (actuator?.pulse) {
    await actuator.pulse(Math.max(strongMagnitude, weakMagnitude), duration);
    return true;
  }
  return false;
}

export async function stopRumble(gamepad: RumbleGamepad | null) {
  if (desktopApi) {
    await desktopApi.xinputStop();
    return;
  }
  if (!gamepad) return;
  if (gamepad.vibrationActuator?.reset) {
    await gamepad.vibrationActuator.reset();
    return;
  }
  await rumble(gamepad, 0, 0, 1);
}
import { desktopApi } from "./desktop";
