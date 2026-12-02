// Gives the server-address page three safe calls into the app, and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  get: () => ipcRenderer.invoke('setup:get'),
  test: (url, trustSelfSigned) => ipcRenderer.invoke('setup:test', url, trustSelfSigned),
  save: (url, trustSelfSigned) => ipcRenderer.invoke('setup:save', url, trustSelfSigned),
});
