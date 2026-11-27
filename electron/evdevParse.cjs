"use strict";

const EV_FF = 0x15;
const FF_RUMBLE = 0x50;
const FF_PERIODIC = 0x51;
const BTN_TL = 0x136;
const BTN_TR = 0x137;

function nativeWordBits() {
  return process.arch === "ia32" || process.arch === "arm" ? 32n : 64n;
}

/** /proc/bus/input/devices prints bitfields high-word-first as native longs. */
function parseBitfield(hexField, wordBits = nativeWordBits()) {
  if (!hexField) return 0n;
  const parts = String(hexField).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 0n;
  let value = 0n;
  for (const part of parts) {
    value = (value << wordBits) | BigInt(`0x${part}`);
  }
  return value;
}

function bitfieldHas(hexField, bit, wordBits = nativeWordBits()) {
  return ((parseBitfield(hexField, wordBits) >> BigInt(bit)) & 1n) === 1n;
}

function parseInputDevices(text) {
  const blocks = String(text || "")
    .trim()
    .split(/\n\s*\n/);
  const devices = [];
  for (const block of blocks) {
    if (!block.trim()) continue;
    const name = (block.match(/^N: Name="(.*)"\s*$/m) || [])[1] || "";
    const handlers = (block.match(/^H: Handlers=(.*)$/m) || [])[1] || "";
    const phys = (block.match(/^P: Phys=(.*)$/m) || [])[1] || "";
    const uniq = (block.match(/^U: Uniq=(.*)$/m) || [])[1] || "";
    const ev = (block.match(/^B: EV=(.*)$/m) || [])[1] || "";
    const key = (block.match(/^B: KEY=(.*)$/m) || [])[1] || "";
    const ff = (block.match(/^B: FF=(.*)$/m) || [])[1] || "";
    const eventMatch = handlers.match(/\bevent(\d+)\b/);
    const jsMatch = handlers.match(/\bjs(\d+)\b/);
    if (!eventMatch) continue;
    const eventNum = Number(eventMatch[1]);
    devices.push({
      name,
      phys,
      uniq,
      handlers: handlers.trim(),
      eventNum,
      path: `/dev/input/event${eventNum}`,
      jsIndex: jsMatch ? Number(jsMatch[1]) : -1,
      ev,
      key,
      ff,
      hasEvFf: bitfieldHas(ev, EV_FF),
      hasRumble: Boolean(ff) && bitfieldHas(ff, FF_RUMBLE),
      hasPeriodic: Boolean(ff) && bitfieldHas(ff, FF_PERIODIC),
      hasShoulders: bitfieldHas(key, BTN_TL) && bitfieldHas(key, BTN_TR),
    });
  }
  return devices;
}

function isSideNode(name) {
  return /consumer control|keyboard|mouse|headset|avrcp/i.test(name || "");
}

function supportsRumble(device) {
  if (!device || isSideNode(device.name)) return false;
  if (!device.hasEvFf) return false;
  if (device.ff) return device.hasRumble || device.hasPeriodic;
  return device.jsIndex >= 0;
}

function scoreDevice(device) {
  let score = 0;
  if (device.hasRumble) score += 100;
  if (device.hasShoulders) score += 40;
  if (device.jsIndex >= 0) score += 30;
  if (/xbox|x-box|microsoft/i.test(device.name)) score += 50;
  if (/dualshock|dualsense|playstation|wireless controller/i.test(device.name)) score += 20;
  if (isSideNode(device.name)) score -= 200;
  return score;
}

function pickRumbleDevice(devices) {
  const candidates = (devices || [])
    .filter(supportsRumble)
    .slice()
    .sort((left, right) => {
      const delta = scoreDevice(right) - scoreDevice(left);
      return delta || left.eventNum - right.eventNum;
    });
  return candidates[0] || null;
}

module.exports = {
  EV_FF,
  FF_RUMBLE,
  FF_PERIODIC,
  BTN_TL,
  BTN_TR,
  nativeWordBits,
  parseBitfield,
  bitfieldHas,
  parseInputDevices,
  isSideNode,
  supportsRumble,
  scoreDevice,
  pickRumbleDevice,
};
