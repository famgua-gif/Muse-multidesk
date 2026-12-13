const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  list: () => ipcRenderer.invoke('accounts:list'),
  add: (name) => ipcRenderer.invoke('accounts:add', name),
  update: (id, patch) => ipcRenderer.invoke('accounts:update', id, patch),
  rawProxy: (id) => ipcRenderer.invoke('accounts:rawProxy', id),
  remove: (id) => ipcRenderer.invoke('accounts:remove', id),
  activate: (id) => ipcRenderer.invoke('accounts:activate', id),
  testProxy: (raw) => ipcRenderer.invoke('proxy:test', raw),
  scanProxy: () => ipcRenderer.invoke('proxy:scan'),
  fullscreen: (on) => ipcRenderer.invoke('win:fullscreen', on),
  settings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  pickAvatar: () => ipcRenderer.invoke('dialog:avatar'),
  pickDownloadDir: () => ipcRenderer.invoke('dialog:downloadDir'),
  shortcut: (id) => ipcRenderer.invoke('app:shortcut', id),
  boot: () => ipcRenderer.invoke('app:boot'),
});
