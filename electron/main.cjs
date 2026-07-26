const path = require("node:path");
const fs = require("node:fs");
const xinput = require("./xinput.cjs");
const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  powerSaveBlocker,
  session,
  shell,
} = require("electron");

let selectedSourceId = "";
let powerSaveBlockerId = null;
let diagnosticsPath = "";
let controllerHotkeyTimer = null;

function writeDiagnostic(entry) {
  if (!diagnosticsPath) return false;
  fs.appendFileSync(
    diagnosticsPath,
    `${JSON.stringify({ mainTime: Date.now(), ...entry })}\n`,
    "utf8",
  );
  return true;
}

async function getRawSources() {
  return desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
}

async function listSources() {
  const sources = await getRawSources();
  return sources.map((source) => ({
    id: source.id,
    name: source.name,
    displayId: source.display_id || "",
    kind: source.id.startsWith("screen:") ? "screen" : "window",
  }));
}

function registerDesktopCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      try {
        const sources = await getRawSources();
        const selected =
          sources.find((source) => source.id === selectedSourceId) ||
          sources.find((source) => source.id.startsWith("screen:")) ||
          sources[0];
        callback(selected ? { video: selected } : {});
      } catch {
        callback({});
      }
    },
    { useSystemPicker: false },
  );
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
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  window.once("ready-to-show", () => window.show());
  window.on("focus", () => writeDiagnostic({ source: "main", event: "focus" }));
  window.on("blur", () => writeDiagnostic({ source: "main", event: "blur" }));
  window.on("minimize", () => writeDiagnostic({ source: "main", event: "minimize" }));
  window.on("restore", () => writeDiagnostic({ source: "main", event: "restore" }));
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

function startControllerHotkeys() {
  if (controllerHotkeyTimer) return;
  controllerHotkeyTimer = setInterval(() => {
    if (!xinput.pollShoulderChord()) return;
    writeDiagnostic({ source: "main", event: "lb-rb-toggle" });
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send("desktop:toggle-recognition");
    }
  }, 40);
  controllerHotkeyTimer.unref?.();
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.whenReady().then(() => {
    app.setAppUserModelId("com.rumblesync.desktop");
    diagnosticsPath = path.join(app.getPath("temp"), "rumble-sync-diagnostics.jsonl");
    registerDesktopCapture();
    startControllerHotkeys();

    ipcMain.handle("desktop:list-sources", () => listSources());
    ipcMain.handle("desktop:select-source", async (_event, sourceId) => {
      const sources = await getRawSources();
      if (!sources.some((source) => source.id === sourceId)) return false;
      selectedSourceId = sourceId;
      return true;
    });
    ipcMain.handle("desktop:set-always-on-top", (event, enabled) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      window?.setAlwaysOnTop(Boolean(enabled), "floating");
      return window?.isAlwaysOnTop() ?? false;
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
    ipcMain.handle("desktop:clear-diagnostics", () => {
      fs.writeFileSync(diagnosticsPath, "", "utf8");
      return diagnosticsPath;
    });
    ipcMain.handle("desktop:write-diagnostics", (_event, entry) => {
      return writeDiagnostic({ source: "renderer", ...entry });
    });
    ipcMain.handle("desktop:xinput-status", () => xinput.status());
    ipcMain.handle("desktop:xinput-rumble", (_event, strong, weak, duration) => {
      const result = xinput.rumble(strong, weak, duration);
      writeDiagnostic({ source: "main", event: "xinput-rumble", ...result });
      return result;
    });
    ipcMain.handle("desktop:xinput-stop", () => {
      xinput.stop();
      writeDiagnostic({ source: "main", event: "xinput-stop" });
      return true;
    });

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

  app.on("window-all-closed", () => {
    xinput.stop();
    if (controllerHotkeyTimer) {
      clearInterval(controllerHotkeyTimer);
      controllerHotkeyTimer = null;
    }
    if (process.platform !== "darwin") app.quit();
  });
}
