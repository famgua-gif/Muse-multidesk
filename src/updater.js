// Auto-update from GitHub releases.
//
// electron-builder writes `app-update.yml` into resources/ from build.publish,
// so a packaged build already knows where to look. Two builds cannot use this:
// the portable exe (no install location to replace) and `npm start` (no
// app-update.yml at all). Both report themselves as unsupported instead of
// throwing once per check.
const { app, ipcMain } = require('electron');

const CHECK_DELAY = 8000; // let the window settle before touching the network
const RECHECK_EVERY = 6 * 60 * 60 * 1000;

const createUpdater = ({ send } = {}) => {
  let autoUpdater = null;
  let state = { status: 'idle', current: app.getVersion(), version: '', percent: 0, message: '' };
  let timer = null;
  let recheck = null;

  const publish = (patch) => {
    state = { ...state, ...patch };
    if (process.env.MUSE_DEBUG) console.log('[update]', state.status, state.version || '', state.message || '');
    try {
      if (send) send('update:state', state);
    } catch {}
    return state;
  };

  // The portable target runs straight from a temp folder; there is no
  // installation for an updater to write into.
  const unsupportedReason = () => {
    if (process.env.PORTABLE_EXECUTABLE_FILE) return 'portable';
    if (!app.isPackaged) return 'dev';
    return '';
  };

  const load = () => {
    if (autoUpdater) return autoUpdater;
    try {
      ({ autoUpdater } = require('electron-updater'));
    } catch (e) {
      return null;
    }
    autoUpdater.autoDownload = false; // the user asks for the bytes
    autoUpdater.autoInstallOnAppQuit = true; // ...and for the restart
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = {
      info: (m) => { if (process.env.MUSE_DEBUG) console.log('[update]', m); },
      warn: (m) => { if (process.env.MUSE_DEBUG) console.warn('[update]', m); },
      error: (m) => { if (process.env.MUSE_DEBUG) console.error('[update]', m); },
      debug: () => {},
    };

    autoUpdater.on('checking-for-update', () => publish({ status: 'checking', message: '' }));
    autoUpdater.on('update-available', (info) => publish({
      status: 'available',
      version: String(info && info.version || ''),
      message: '',
    }));
    autoUpdater.on('update-not-available', () => publish({ status: 'current', version: '', percent: 0 }));
    autoUpdater.on('download-progress', (p) => publish({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Number(p && p.percent) || 0)),
    }));
    autoUpdater.on('update-downloaded', (info) => publish({
      status: 'ready',
      version: String(info && info.version || ''),
      percent: 100,
    }));
    // A failed check is not an app failure: offline, GitHub down, rate limited.
    autoUpdater.on('error', (err) => publish({
      status: 'error',
      message: String(err && err.message ? err.message : err).slice(0, 200),
    }));
    return autoUpdater;
  };

  const check = async () => {
    const reason = unsupportedReason();
    if (reason) return publish({ status: 'unsupported', message: reason });
    const up = load();
    if (!up) return publish({ status: 'unsupported', message: 'module' });
    if (state.status === 'downloading' || state.status === 'ready') return state;
    try {
      await up.checkForUpdates();
    } catch (e) {
      publish({ status: 'error', message: String(e && e.message ? e.message : e).slice(0, 200) });
    }
    return state;
  };

  const download = async () => {
    if (state.status !== 'available') return state;
    const up = load();
    if (!up) return publish({ status: 'unsupported', message: 'module' });
    try {
      publish({ status: 'downloading', percent: 0 });
      await up.downloadUpdate();
    } catch (e) {
      publish({ status: 'error', message: String(e && e.message ? e.message : e).slice(0, 200) });
    }
    return state;
  };

  const install = () => {
    if (state.status !== 'ready') return state;
    const up = load();
    if (!up) return state;
    // isSilent=false shows the NSIS progress window; isForceRunAfter brings the
    // app back up so the user is not left staring at a closed window.
    setImmediate(() => {
      try {
        up.quitAndInstall(false, true);
      } catch {}
    });
    return state;
  };

  const register = () => {
    ipcMain.handle('update:state', () => state);
    ipcMain.handle('update:check', () => check());
    ipcMain.handle('update:download', () => download());
    ipcMain.handle('update:install', () => install());
  };

  const start = () => {
    // Handlers go up either way: the renderer still asks for state on a portable
    // build, it just gets 'unsupported' back instead of an unhandled channel.
    register();
    const reason = unsupportedReason();
    if (reason) {
      publish({ status: 'unsupported', message: reason });
      return;
    }
    timer = setTimeout(() => { check().catch(() => {}); }, CHECK_DELAY);
    recheck = setInterval(() => {
      if (state.status === 'idle' || state.status === 'current' || state.status === 'error') {
        check().catch(() => {});
      }
    }, RECHECK_EVERY);
  };

  const stop = () => {
    if (timer) clearTimeout(timer);
    if (recheck) clearInterval(recheck);
    timer = null;
    recheck = null;
  };

  return { start, stop, check, download, install, state: () => state };
};

module.exports = { createUpdater };
