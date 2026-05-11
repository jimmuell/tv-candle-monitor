// electron/preload.js
// Bridges IPC into the renderer behind a small, typed surface.

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  getState: () => ipcRenderer.invoke("app:get-state"),
  startMonitor: () => ipcRenderer.invoke("monitor:start"),
  stopMonitor: () => ipcRenderer.invoke("monitor:stop"),
  startSession: (args = {}) => ipcRenderer.invoke("session:start", args),
  stopSession: () => ipcRenderer.invoke("session:stop"),
  resumeSession: () => ipcRenderer.invoke("session:resume"),
  sessionInfo: () => ipcRenderer.invoke("session:info"),
  openTrade: (args) => ipcRenderer.invoke("trade:open", args),
  closeTrade: (args) => ipcRenderer.invoke("trade:close", args),
  evaluateTrade: (id) => ipcRenderer.invoke("trade:evaluate", { id }),
  setAlwaysOnTop: (v) => ipcRenderer.invoke("window:set-always-on-top", v),
  minimize: () => ipcRenderer.invoke("window:minimize"),
  close: () => ipcRenderer.invoke("window:close"),
  on: (channel, fn) => {
    const valid = [
      "monitor:status", "monitor:snapshot", "monitor:close", "monitor:event",
      "monitor:skipped", "monitor:error", "session:status",
    ];
    if (!valid.includes(channel)) return () => {};
    const handler = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
