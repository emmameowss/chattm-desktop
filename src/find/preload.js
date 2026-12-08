const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("findBar", {
  find: (text, options) => ipcRenderer.send("find:query", text, options),
  close: () => ipcRenderer.send("find:close"),
  onResult: (callback) => ipcRenderer.on("find:result", (event, result) => callback(result)),
  onOpen: (callback) => ipcRenderer.on("find:open", () => callback()),
});
