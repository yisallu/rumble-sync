const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rumbleDesktop", {
  isDesktop: true,
  platform: process.platform,
  displayServer:
    process.platform === "linux" ? process.env.XDG_SESSION_TYPE || "unknown" : process.platform,
  listSources: () => ipcRenderer.invoke("desktop:list-sources"),
  selectSource: (sourceId) => ipcRenderer.invoke("desktop:select-source", sourceId),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke("desktop:set-always-on-top", enabled),
  setCaptureActive: (active) => ipcRenderer.invoke("desktop:set-capture-active", active),
  getControllerStatus: () => ipcRenderer.invoke("desktop:controller-status"),
  setRumble: (strong, weak) => ipcRenderer.invoke("desktop:set-rumble", strong, weak),
  stopRumble: () => ipcRenderer.invoke("desktop:stop-rumble"),
  clearDiagnostics: () => ipcRenderer.invoke("desktop:clear-diagnostics"),
  writeDiagnostics: (entry) => ipcRenderer.send("desktop:write-diagnostics", entry),
  onToggleAuto: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = () => callback();
    ipcRenderer.on("desktop:toggle-auto", listener);
    return () => ipcRenderer.removeListener("desktop:toggle-auto", listener);
  },
});
