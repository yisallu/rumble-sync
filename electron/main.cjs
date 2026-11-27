const path = require("node:path");
const fs = require("node:fs");
const controller = require("./controller.cjs");
const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  powerSaveBlocker,
  session,
  shell,
} = require("electron");

if (process.platform === "linux") {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("enable-features", "WebRTCPipeWireCapturer");
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    app.commandLine.appendSwitch("no-sandbox");
  }
}

const CHORD_POLL_MS = 50;
const WATCHDOG_POLL_MS = 250;
// If the renderer stops feeding levels (crash, hang, reload) the motors are
// zeroed after this long — the hardware must never keep buzzing on its own.
const WATCHDOG_TIMEOUT_MS = 600;

let selectedSourceId = "";
let cachedSources = [];
let powerSaveBlockerId = null;
let diagnosticsPath = "";
let chordTimer = null;
let watchdogTimer = null;
let rumbleActive = false;
let lastRumbleAt = 0;

function writeDiagnostic(entry) {
  if (!diagnosticsPath) return;
  try {
    fs.appendFileSync(
      diagnosticsPath,
      `${JSON.stringify({ mainTime: Date.now(), ...entry })}\n`,
      "utf8",
    );
  } catch {
    // Diagnostics must never break the app.
  }
}

function mapSources(sources) {
  return sources.map((source) => ({
    id: source.id,
    name: source.name,
    displayId: source.display_id || "",
    kind: source.id.startsWith("screen:") ? "screen" : "window",
  }));
}

async function getRawSources() {
  // On Linux/PipeWire this call is the system picker and returns only the
  // source the user just chose. Never call it twice for one capture start.
  const sources = await desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
  cachedSources = sources;
  return sources;
}

async function listSources(options = {}) {
  if (options.cached && cachedSources.length) return mapSources(cachedSources);
  const sources = await getRawSources();
  return mapSources(sources);
}

function registerDesktopCapture() {
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return (
      permission === "media" ||
      permission === "display-capture" ||
      permission === "fullscreen" ||
      permission === "clipboard-read" ||
      permission === "clipboard-sanitized-write"
    );
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(
      permission === "media" ||
        permission === "display-capture" ||
        permission === "fullscreen" ||
        permission === "clipboard-read" ||
        permission === "clipboard-sanitized-write",
    );
  });
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      // PipeWire's picker lives in getSources(). Call it at most once per
      // capture session and reuse the chosen source for getDisplayMedia.
      let selected =
        cachedSources.find((source) => source.id === selectedSourceId) ||
        cachedSources.find((source) => source.id.startsWith("screen:")) ||
        cachedSources[0];
      if (!selected) {
        const sources = await getRawSources();
        selected =
          sources.find((source) => source.id === selectedSourceId) || sources[0];
      }
      callback(selected ? { video: selected } : {});
    } catch (error) {
      writeDiagnostic({
        source: "main",
        event: "display-media-handler-error",
        error: error instanceof Error ? error.message : String(error),
      });
      callback({});
    }
  });
}

function stopRumble() {
  rumbleActive = false;
  controller.stop();
}

function appIconPath() {
  const candidates = [
    path.join(__dirname, "..", "assets", "rumble-sync.png"),
    path.join(process.resourcesPath || "", "assets", "rumble-sync.png"),
    path.join(__dirname, "rumble-sync.png"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 650,
    backgroundColor: "#f2f3f5",
    autoHideMenuBar: true,
    show: false,
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  window.once("ready-to-show", () => window.show());
  window.webContents.setBackgroundThrottling(false);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173";
  if (!app.isPackaged) {
    void window.loadURL(devUrl);
  } else {
    void window.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

function startControllerChordPolling() {
  if (chordTimer) return;
  chordTimer = setInterval(() => {
    if (!controller.pollShoulderChord()) return;
    writeDiagnostic({ source: "main", event: "dpad-down-double-toggle" });
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send("desktop:toggle-auto");
    }
  }, CHORD_POLL_MS);
  if (chordTimer.unref) chordTimer.unref();
}

function startRumbleWatchdog() {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(() => {
    if (rumbleActive && Date.now() - lastRumbleAt > WATCHDOG_TIMEOUT_MS) {
      writeDiagnostic({ source: "main", event: "rumble-watchdog-stop" });
      stopRumble();
    }
  }, WATCHDOG_POLL_MS);
  if (watchdogTimer.unref) watchdogTimer.unref();
}

function registerIpcHandlers() {
  ipcMain.handle("desktop:list-sources", (_event, options) => listSources(options || {}));
  ipcMain.handle("desktop:select-source", (_event, sourceId) => {
    selectedSourceId = String(sourceId || "");
    return true;
  });
  ipcMain.handle("desktop:set-always-on-top", (event, enabled) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return false;
    window.setAlwaysOnTop(Boolean(enabled), "floating");
    return window.isAlwaysOnTop();
  });
  ipcMain.handle("desktop:set-capture-active", (_event, active) => {
    if (active && powerSaveBlockerId === null) {
      powerSaveBlockerId = powerSaveBlocker.start("prevent-app-suspension");
    } else if (!active && powerSaveBlockerId !== null) {
      if (powerSaveBlocker.isStarted(powerSaveBlockerId)) {
        powerSaveBlocker.stop(powerSaveBlockerId);
      }
      powerSaveBlockerId = null;
    }
    return powerSaveBlockerId !== null;
  });
  ipcMain.handle("desktop:controller-status", () => controller.status());
  ipcMain.handle("desktop:set-rumble", (_event, strong, weak) => {
    lastRumbleAt = Date.now();
    const accepted = controller.setLevels(strong, weak);
    rumbleActive = accepted && (Number(strong) > 0 || Number(weak) > 0);
    return accepted;
  });
  ipcMain.handle("desktop:stop-rumble", () => {
    stopRumble();
    return true;
  });
  ipcMain.handle("desktop:clear-diagnostics", () => {
    try {
      fs.writeFileSync(diagnosticsPath, "", "utf8");
    } catch {
      // Ignore: diagnostics are best-effort.
    }
    return diagnosticsPath;
  });
  ipcMain.on("desktop:write-diagnostics", (_event, entry) => {
    writeDiagnostic({ source: "renderer", ...entry });
  });
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.whenReady().then(() => {
    app.setAppUserModelId("com.rumblesync.desktop");
    diagnosticsPath = path.join(app.getPath("temp"), "rumble-sync-diagnostics.jsonl");
    registerDesktopCapture();
    registerIpcHandlers();
    startControllerChordPolling();
    startRumbleWatchdog();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.on("before-quit", () => stopRumble());

  app.on("window-all-closed", () => {
    stopRumble();
    if (chordTimer) {
      clearInterval(chordTimer);
      chordTimer = null;
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (process.platform !== "darwin") app.quit();
  });
}
