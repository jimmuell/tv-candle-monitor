// electron/button-preload.js
// Tiny IPC surface for the floating button window. Mirrors the panel preload
// pattern: no node access in the renderer, only this whitelist.

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  click: () => ipcRenderer.invoke("button:click"),
  dragStart: (offset) => ipcRenderer.invoke("button:drag-start", offset),
  dragMove: () => ipcRenderer.invoke("button:drag-move"),
  dragEnd: () => ipcRenderer.invoke("button:drag-end"),
  onSetIndicator: (fn) => {
    const handler = (_e, payload) => fn(payload);
    ipcRenderer.on("button:set-indicator", handler);
    return () => ipcRenderer.removeListener("button:set-indicator", handler);
  },
  onSetActive: (fn) => {
    const handler = (_e, payload) => fn(payload);
    ipcRenderer.on("button:set-active", handler);
    return () => ipcRenderer.removeListener("button:set-active", handler);
  },
});
