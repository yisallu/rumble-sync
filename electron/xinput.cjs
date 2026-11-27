const koffi = require("koffi");

const XINPUT_SUCCESS = 0;
const XINPUT_GAMEPAD_DPAD_DOWN = 0x0002;
const DLL_CANDIDATES = ["xinput1_4.dll", "xinput1_3.dll", "xinput9_1_0.dll"];
// Polling empty XInput slots is expensive; rescan them at most once a second.
const EMPTY_SCAN_BACKOFF_MS = 1000;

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
let activeIndex = -1;
let lastEmptyScanAt = 0;
let dpadDownLatched = false;
let dpadDownArmedAt = 0;

function readState(index) {
  if (!binding) return null;
  const state = {};
  return binding.getState(index, state) === XINPUT_SUCCESS ? state : null;
}

function findController() {
  if (activeIndex >= 0) {
    if (readState(activeIndex)) return activeIndex;
    activeIndex = -1;
  }
  const now = Date.now();
  if (now - lastEmptyScanAt < EMPTY_SCAN_BACKOFF_MS) return -1;
  lastEmptyScanAt = now;
  for (let index = 0; index < 4; index += 1) {
    if (readState(index)) {
      activeIndex = index;
      return index;
    }
  }
  return -1;
}

function toMotorSpeed(value) {
  return Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 65535);
}

function writeLevels(index, strong, weak) {
  if (!binding) return false;
  const result = binding.setState(index, {
    wLeftMotorSpeed: toMotorSpeed(strong),
    wRightMotorSpeed: toMotorSpeed(weak),
  });
  return result === XINPUT_SUCCESS;
}

/** Stateful motor levels 0..1. Returns true when a controller accepted them. */
function setLevels(strong, weak) {
  const index = findController();
  if (index < 0) return false;
  if (writeLevels(index, strong, weak)) return true;
  activeIndex = -1;
  return false;
}

function stop() {
  if (activeIndex >= 0) writeLevels(activeIndex, 0, 0);
}

/** Edge-triggered double-tap on D-pad down. */
function pollShoulderChord() {
  const index = findController();
  const state = index >= 0 ? readState(index) : null;
  if (!state) {
    dpadDownLatched = false;
    dpadDownArmedAt = 0;
    return false;
  }
  const buttons = (state.Gamepad && state.Gamepad.wButtons) || 0;
  const pressed = (buttons & XINPUT_GAMEPAD_DPAD_DOWN) === XINPUT_GAMEPAD_DPAD_DOWN;
  if (pressed && !dpadDownLatched) {
    dpadDownLatched = true;
    const now = Date.now();
    if (dpadDownArmedAt && now - dpadDownArmedAt <= 320) {
      dpadDownArmedAt = 0;
      return true;
    }
    dpadDownArmedAt = now;
    return false;
  }
  if (!pressed) dpadDownLatched = false;
  return false;
}

function status() {
  const index = findController();
  const available = Boolean(binding) && index >= 0;
  return {
    available,
    controllerIndex: index,
    backend: "xinput",
    label: available ? `XInput 手柄 P${index + 1}` : "",
    dllName: binding ? binding.dllName : "",
    permission: "ok",
    helper: Boolean(binding),
  };
}

module.exports = { pollShoulderChord, setLevels, status, stop };
