"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const {
  parseInputDevices,
  pickRumbleDevice,
  scoreDevice,
  supportsRumble,
} = require("./evdevParse.cjs");

const EMPTY_SCAN_BACKOFF_MS = 1000;

let helper = null;
let chordPending = false;
let active = null;
let lastEmptyScanAt = 0;
let lastPermission = "ok";
let stdoutBuf = "";

function helperBinary() {
  const unpackedDir = __dirname.includes("app.asar")
    ? __dirname.replace("app.asar", "app.asar.unpacked")
    : __dirname;
  const candidates = [path.join(unpackedDir, "linux-ff")];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, "linux-ff"));
    candidates.push(path.join(process.resourcesPath, "app.asar.unpacked", "electron", "linux-ff"));
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function helperSource() {
  const dir = __dirname.includes("app.asar")
    ? __dirname.replace("app.asar", "app.asar.unpacked")
    : __dirname;
  return path.join(dir, "linux-ff.c");
}

function compileHelper() {
  if (__dirname.includes("app.asar") && !__dirname.includes("app.asar.unpacked")) {
    return false;
  }
  const source = helperSource();
  const out = helperBinary();
  if (!fs.existsSync(source)) return false;
  const result = spawnSync("gcc", ["-O2", "-Wall", "-o", out, source], {
    encoding: "utf8",
  });
  return result.status === 0 && fs.existsSync(out);
}

function ensureBinary() {
  const bin = helperBinary();
  if (fs.existsSync(bin)) {
    try {
      fs.chmodSync(bin, 0o755);
    } catch {
      // Packed files may be read-only; they can still be executed.
    }
    return bin;
  }
  if (compileHelper() && fs.existsSync(bin)) {
    return bin;
  }
  return "";
}

function handleLine(line) {
  if (!line) return;
  const parts = line.split("\t");
  if (parts[0] === "EVENT" && parts[1] === "CHORD") {
    chordPending = true;
    return;
  }
  if (parts[0] === "EVENT" && parts[1] === "DISCONNECT") {
    active = null;
    return;
  }
  if (parts[0] === "ERR" && parts[1] === "OPEN") {
    active = null;
    if (/denied|permission/i.test(parts[2] || "")) lastPermission = "denied";
  }
}

function spawnHelper() {
  if (helper && helper.exitCode === null && !helper.killed) return true;
  const bin = ensureBinary();
  if (!bin) return false;
  helper = spawn(bin, [], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  stdoutBuf = "";
  helper.stdout.setEncoding("utf8");
  helper.stderr.setEncoding("utf8");
  helper.stdout.on("data", (chunk) => {
    stdoutBuf += chunk;
    let index = stdoutBuf.indexOf("\n");
    while (index >= 0) {
      const line = stdoutBuf.slice(0, index).replace(/\r$/, "");
      stdoutBuf = stdoutBuf.slice(index + 1);
      handleLine(line);
      index = stdoutBuf.indexOf("\n");
    }
  });
  helper.on("exit", () => {
    helper = null;
    active = null;
  });
  return true;
}

function send(line) {
  if (!helper || !helper.stdin || !helper.stdin.writable) return false;
  try {
    helper.stdin.write(`${line}\n`);
    return true;
  } catch {
    return false;
  }
}

function readProcDevices() {
  try {
    return fs.readFileSync("/proc/bus/input/devices", "utf8");
  } catch {
    return "";
  }
}

function accessOf(devicePath) {
  try {
    fs.accessSync(devicePath, fs.constants.R_OK | fs.constants.W_OK);
    return "ok";
  } catch (error) {
    if (error && (error.code === "EACCES" || error.code === "EPERM")) return "denied";
    return "missing";
  }
}

function rankDevices(devices) {
  return devices.slice().sort((left, right) => {
    if (left.access === "ok" && right.access !== "ok") return -1;
    if (right.access === "ok" && left.access !== "ok") return 1;
    const delta = scoreDevice(right) - scoreDevice(left);
    return delta || left.eventNum - right.eventNum;
  });
}

function findController() {
  if (active && accessOf(active.path) === "ok") return active;
  if (active) {
    send("STOP");
    active = null;
  }

  const now = Date.now();
  if (now - lastEmptyScanAt < EMPTY_SCAN_BACKOFF_MS) return null;
  lastEmptyScanAt = now;

  const devices = parseInputDevices(readProcDevices()).map((device) => ({
    ...device,
    access: accessOf(device.path),
  }));
  const rumble = devices.filter(supportsRumble);
  if (!rumble.length) {
    lastPermission = "ok";
    return null;
  }

  const picked = rankDevices(rumble)[0] || pickRumbleDevice(rumble);
  lastPermission = picked.access;
  if (picked.access !== "ok") return null;
  if (!spawnHelper()) return null;
  if (!send(`OPEN ${picked.path}`)) return null;

  active = {
    path: picked.path,
    name: picked.name,
    jsIndex: picked.jsIndex,
  };
  return active;
}

function setLevels(strong, weak) {
  const device = findController();
  if (!device) return false;
  return send(`SET ${Number(strong) || 0} ${Number(weak) || 0}`);
}

function stop() {
  send("STOP");
}

function pollShoulderChord() {
  findController();
  if (!chordPending) return false;
  chordPending = false;
  return true;
}

function status() {
  const device = findController();
  const bin = ensureBinary();
  return {
    available: Boolean(device),
    controllerIndex: device && device.jsIndex >= 0 ? device.jsIndex : device ? 0 : -1,
    backend: "evdev",
    label: device
      ? device.name
      : lastPermission === "denied"
        ? "无 /dev/input 权限"
        : "",
    dllName: device ? device.path : "",
    path: device ? device.path : "",
    permission: lastPermission,
    helper: Boolean(bin),
  };
}

function shutdown() {
  stop();
  if (!helper) return;
  send("QUIT");
  try {
    helper.kill("SIGTERM");
  } catch {
    // Best-effort: the process may already have exited.
  }
  helper = null;
  active = null;
}

process.on("exit", shutdown);

module.exports = { pollShoulderChord, setLevels, status, stop, shutdown };
