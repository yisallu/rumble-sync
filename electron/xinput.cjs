const koffi = require("koffi");

const XINPUT_SUCCESS = 0;
const XINPUT_GAMEPAD_LEFT_SHOULDER = 0x0100;
const XINPUT_GAMEPAD_RIGHT_SHOULDER = 0x0200;
const XINPUT_GAMEPAD_SHOULDER_CHORD =
  XINPUT_GAMEPAD_LEFT_SHOULDER | XINPUT_GAMEPAD_RIGHT_SHOULDER;
const DLL_CANDIDATES = ["xinput1_4.dll", "xinput1_3.dll", "xinput9_1_0.dll"];

const XINPUT_VIBRATION = koffi.struct("XINPUT_VIBRATION", {
  wLeftMotorSpeed: "uint16_t",
  wRightMotorSpeed: "uint16_t",
});

const XINPUT_GAMEPAD = koffi.struct("XINPUT_GAMEPAD", {
  wButtons: "uint16_t",
  bLeftTrigger: "uint8_t",
  bRightTrigger: "uint8_t",
  sThumbLX: "int16_t",
  sThumbLY: "int16_t",
  sThumbRX: "int16_t",
  sThumbRY: "int16_t",
});

const XINPUT_STATE = koffi.struct("XINPUT_STATE", {
  dwPacketNumber: "uint32_t",
  Gamepad: XINPUT_GAMEPAD,
});

function loadXInput() {
  for (const dllName of DLL_CANDIDATES) {
    try {
      const library = koffi.load(dllName);
      const setState = library.func(
        "uint32_t __stdcall XInputSetState(uint32_t dwUserIndex, _Inout_ XINPUT_VIBRATION *pVibration)",
      );
      const getState = library.func(
        "uint32_t __stdcall XInputGetState(uint32_t dwUserIndex, _Out_ XINPUT_STATE *pState)",
      );
      return { dllName, getState, setState };
    } catch {
      // Try the next Windows XInput runtime.
    }
  }
  return null;
}

const binding = loadXInput();
let activeControllerIndex = -1;
let stopTimer = null;
let shoulderChordLatched = false;

function speed(value) {
  return Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 65535);
}

function setControllerState(index, strongMagnitude, weakMagnitude) {
  if (!binding) return false;
  const result = binding.setState(index, {
    wLeftMotorSpeed: speed(strongMagnitude),
    wRightMotorSpeed: speed(weakMagnitude),
  });
  return result === XINPUT_SUCCESS;
}

function readControllerState(index) {
  if (!binding) return null;
  const state = {};
  const result = binding.getState(index, state);
  return result === XINPUT_SUCCESS ? state : null;
}

function findController() {
  if (activeControllerIndex >= 0 && readControllerState(activeControllerIndex)) {
    return activeControllerIndex;
  }
  activeControllerIndex = -1;
  for (let index = 0; index < 4; index += 1) {
    if (readControllerState(index)) {
      activeControllerIndex = index;
      return index;
    }
  }
  return -1;
}

function pollShoulderChord() {
  const controllerIndex = findController();
  const state = controllerIndex >= 0 ? readControllerState(controllerIndex) : null;
  if (!state) {
    shoulderChordLatched = false;
    return false;
  }
  const buttons = state.Gamepad?.wButtons ?? 0;
  const pressed = (buttons & XINPUT_GAMEPAD_SHOULDER_CHORD) === XINPUT_GAMEPAD_SHOULDER_CHORD;
  if (pressed && !shoulderChordLatched) {
    shoulderChordLatched = true;
    return true;
  }
  if (!pressed) shoulderChordLatched = false;
  return false;
}

function stop() {
  if (stopTimer) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
  if (activeControllerIndex >= 0) {
    setControllerState(activeControllerIndex, 0, 0);
  }
}

function rumble(strongMagnitude, weakMagnitude, duration = 70) {
  if (!binding) {
    return { success: false, reason: "xinput-dll-unavailable", controllerIndex: -1 };
  }
  let controllerIndex = activeControllerIndex;
  if (controllerIndex < 0 || !setControllerState(controllerIndex, strongMagnitude, weakMagnitude)) {
    controllerIndex = -1;
    for (let index = 0; index < 4; index += 1) {
      if (setControllerState(index, strongMagnitude, weakMagnitude)) {
        controllerIndex = index;
        activeControllerIndex = index;
        break;
      }
    }
  }
  if (controllerIndex < 0) {
    return { success: false, reason: "xinput-controller-not-found", controllerIndex: -1 };
  }

  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = setTimeout(() => {
    setControllerState(controllerIndex, 0, 0);
    stopTimer = null;
  }, Math.max(1, Number(duration) || 1));
  stopTimer.unref?.();

  return {
    success: true,
    reason: "ok",
    controllerIndex,
    dllName: binding.dllName,
  };
}

function status() {
  const controllerIndex = findController();
  return {
    available: Boolean(binding) && controllerIndex >= 0,
    controllerIndex,
    dllName: binding?.dllName ?? "",
  };
}

module.exports = { pollShoulderChord, rumble, status, stop };
