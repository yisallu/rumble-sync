const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rumbleDesktop", {
  isDesktop: true,
  listSources: () => ipcRenderer.invoke("desktop:list-sources"),
  selectSource: (sourceId) => ipcRenderer.invoke("desktop:select-source", sourceId),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke("desktop:set-always-on-top", enabled),
  setCaptureActive: (active) => ipcRenderer.invoke("desktop:set-capture-active", active),
  clearDiagnostics: () => ipcRenderer.invoke("desktop:clear-diagnostics"),
  writeDiagnostics: (entry) => ipcRenderer.invoke("desktop:write-diagnostics", entry),
  getXInputStatus: () => ipcRenderer.invoke("desktop:xinput-status"),
  xinputRumble: (strong, weak, duration) => ipcRenderer.invoke("desktop:xinput-rumble", strong, weak, duration),
  xinputStop: () => ipcRenderer.invoke("desktop:xinput-stop"),
  setToggleRecognitionHandler: (callback) => {
    ipcRenderer.removeAllListeners("desktop:toggle-recognition");
    if (typeof callback === "function") {
      ipcRenderer.on("desktop:toggle-recognition", () => callback());
    }
  },
});
