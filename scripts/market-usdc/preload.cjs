const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("agenc", {
  timeline: true,
  marketState: () => ipcRenderer.invoke("agenc:market:state"),
  marketCall: (method, params) => ipcRenderer.invoke("agenc:market:call", method, params),
  marketJobDoors: async () => null,
  marketJobWorker: async () => null,
  onMarketState: () => () => {},
  onMarketEvent: () => () => {},
});
