import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  EV_FF,
  FF_RUMBLE,
  BTN_TL,
  BTN_TR,
  bitfieldHas,
  parseInputDevices,
  pickRumbleDevice,
  scoreDevice,
  supportsRumble,
} = require("./evdevParse.cjs");

const dir = dirname(fileURLToPath(import.meta.url));
const fixture = readFileSync(join(dir, "fixtures", "input-devices.txt"), "utf8");

describe("evdev device parser", () => {
  it("detects EV_FF and FF_RUMBLE on the Xbox pad bitfields", () => {
    expect(bitfieldHas("20001b", EV_FF)).toBe(true);
    expect(bitfieldHas("107030000 0", FF_RUMBLE)).toBe(true);
    expect(bitfieldHas("7cdb000000000000 0 0 0 0", BTN_TL)).toBe(true);
    expect(bitfieldHas("7cdb000000000000 0 0 0 0", BTN_TR)).toBe(true);
  });

  it("picks the Xbox Wireless Controller over pointer/side nodes", () => {
    const devices = parseInputDevices(fixture);
    const xbox = devices.find((device) => device.name === "Xbox Wireless Controller");
    const pointer = devices.find((device) => device.name === "LinuxXbox Virtual Pointer");
    const consumer = devices.find((device) => /Consumer Control/.test(device.name));

    expect(xbox?.path).toBe("/dev/input/event20");
    expect(xbox?.jsIndex).toBe(0);
    expect(xbox?.hasRumble).toBe(true);
    expect(xbox?.hasShoulders).toBe(true);
    expect(supportsRumble(xbox)).toBe(true);
    expect(supportsRumble(pointer)).toBe(false);
    expect(supportsRumble(consumer)).toBe(false);
    expect(scoreDevice(xbox)).toBeGreaterThan(scoreDevice(pointer || { name: "" }));
    expect(pickRumbleDevice(devices)?.name).toBe("Xbox Wireless Controller");
  });

  it("ignores mice even when they expose an event node", () => {
    const devices = parseInputDevices(fixture);
    expect(devices.some((device) => /Mouse/.test(device.name))).toBe(true);
    expect(pickRumbleDevice(devices)?.name).not.toMatch(/Mouse/);
  });
});
