const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  list: () => ipcRenderer.invoke('accounts:list'),
  add: (name, region) => ipcRenderer.invoke('accounts:add', name, region),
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

  regions: () => ipcRenderer.invoke('region:list'),
  poolStatus: () => ipcRenderer.invoke('pool:status'),
  poolRefresh: (cc) => ipcRenderer.invoke('pool:refresh', cc),
  diag: (id) => ipcRenderer.invoke('region:diag', id),
  seedInfo: () => ipcRenderer.invoke('proxy:seedInfo'),
  seedOpen: () => ipcRenderer.invoke('proxy:seedOpen'),
  seedReload: () => ipcRenderer.invoke('proxy:seedReload'),

  coreStatus: () => ipcRenderer.invoke('proxy:coreStatus'),  coreReload: () => ipcRenderer.invoke('proxy:coreReload'),
  coreVerify: (cc) => ipcRenderer.invoke('proxy:coreVerify', cc),
  coreStop: (cc) => ipcRenderer.invoke('proxy:coreStop', cc),
  snapshot: (id) => ipcRenderer.invoke('state:snapshot', id),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),

  syncDetect: () => ipcRenderer.invoke('sync:detect'),
  syncStatus: (id) => ipcRenderer.invoke('sync:status', id),
  syncHarvest: (id, opts) => ipcRenderer.invoke('sync:harvest', id, opts),
  syncClear: (id) => ipcRenderer.invoke('sync:clear', id),
  onSyncProgress: (fn) => {
    const handler = (_e, payload) => {
      try {
        fn(payload);
      } catch {}
    };
    ipcRenderer.on('sync:progress', handler);
    return () => ipcRenderer.removeListener('sync:progress', handler);
  },

  // Sign-in bridge: main asks which browser to use, renderer answers.
  bridgeChoose: (payload) => ipcRenderer.invoke('bridge:choose', payload),
  onBridgePick: (fn) => {
    const handler = (_e, payload) => {
      try {
        fn(payload);
      } catch {}
    };
    ipcRenderer.on('bridge:pick', handler);
    return () => ipcRenderer.removeListener('bridge:pick', handler);
  },
  onPoolProgress: (fn) => {
    const handler = (_e, payload) => {
      try {
        fn(payload);
      } catch {}
    };
    ipcRenderer.on('pool:progress', handler);
    return () => ipcRenderer.removeListener('pool:progress', handler);
  },

  updateState: () => ipcRenderer.invoke('update:state'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdate: (fn) => {
    const handler = (_e, payload) => {
      try {
        fn(payload);
      } catch {}
    };
    ipcRenderer.on('update:state', handler);
    return () => ipcRenderer.removeListener('update:state', handler);
  },

  // Media center (scan across accounts, download queue)
  mediaList: () => ipcRenderer.invoke('media:list'),
  mediaDir: () => ipcRenderer.invoke('media:dir'),
  mediaClear: (id) => ipcRenderer.invoke('media:clear', id),
  mediaView: (id, wcId) => ipcRenderer.invoke('media:view', id, wcId),
  mediaScanPage: (id) => ipcRenderer.invoke('media:scanPage', id),
  mediaScanAll: (ids) => ipcRenderer.invoke('media:scanAll', ids),
  mediaDownload: (items) => ipcRenderer.invoke('media:download', items),
  mediaStatus: () => ipcRenderer.invoke('media:status'),
  mediaOpenDir: () => ipcRenderer.invoke('media:openDir'),
  onMediaProgress: (fn) => {
    const handler = (_e, payload) => {
      try {
        fn(payload);
      } catch {}
    };
    ipcRenderer.on('media:progress', handler);
    return () => ipcRenderer.removeListener('media:progress', handler);
  },
});
