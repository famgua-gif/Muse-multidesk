const { app, BrowserWindow, ipcMain, session, shell, dialog, nativeTheme, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const netTcp = require('node:net');
const { createStore } = require('./src/store');
const { parseProxy, maskProxy } = require('./src/proxy');

// Keep one data folder for both `npm start` and the installed exe, otherwise
// packaging (productName) would move userData and orphan existing accounts.
app.setPath('userData', path.join(app.getPath('appData'), 'muse-launcher-desktop'));

let win = null;
let store = null;
const wired = new Set();      // partitions with download handlers attached
const creds = new Map();      // partition -> { username, password } for proxy auth

const partitionOf = (id) => `persist:acc_${Number(id)}`;
const MUSE = 'https://muse.ai/';

function withTimeout(promise, ms, onTimeout) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(onTimeout?.() || new Error('timeout')), ms)),
  ]);
}

function uniquePath(file) {
  if (!fs.existsSync(file)) return file;
  const ext = path.extname(file);
  const base = file.slice(0, -ext.length);
  for (let i = 1; i < 999; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  return file;
}

function wireDownloads(id) {
  const ses = session.fromPartition(partitionOf(id));
  if (wired.has(ses)) return ses;
  wired.add(ses);
  ses.on('will-download', (_e, item) => {
    const dir = store.settings().downloads || app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
    item.setSavePath(uniquePath(path.join(dir, item.getFilename())));
  });
  return ses;
}

async function applyProxy(id) {
  const ses = wireDownloads(id);
  const raw = store.rawProxy(id);
  const p = parseProxy(raw);
  creds.delete(partitionOf(id));
  if (!p.rules) {
    await ses.setProxy({ mode: 'system' });
    return { rules: '', masked: '' };
  }
  if (p.username || p.password) creds.set(partitionOf(id), { username: p.username, password: p.password });
  else creds.delete(partitionOf(id));
  await ses.setProxy({ proxyRules: p.rules, proxyBypassRules: '<local>' });
  return { rules: p.rules, masked: maskProxy(raw) };
}

function httpJson(ses, url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = net.request({ url, session: ses, useSessionCookies: false });
    const timer = setTimeout(() => {
      try { req.abort(); } catch {}
      reject(new Error('timeout'));
    }, timeoutMs);
    req.on('response', (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        clearTimeout(timer);
        try { resolve(JSON.parse(body)); } catch { reject(new Error(`HTTP ${res.statusCode}`)); }
      });
    });
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.end();
  });
}

async function testProxy(raw) {
  const p = parseProxy(raw);
  if (!p.rules) return { ok: false, error: 'empty' };
  const part = `proxy-test-${Date.now()}`;
  const ses = session.fromPartition(part);
  const started = Date.now();
  try {
    if (p.username || p.password) creds.set(part, { username: p.username, password: p.password });
    await ses.setProxy({ proxyRules: p.rules, proxyBypassRules: '<local>' });
    const data = await withTimeout(
      httpJson(ses, 'http://ip-api.com/json/?fields=status,country,countryCode,query,message', 9500),
      10000,
    );
    if (data.status !== 'success') throw new Error(data.message || 'probe failed');
    return {
      ok: true,
      ms: Date.now() - started,
      protocol: p.rules.split('://')[0],
      ip: data.query,
      country: data.country || data.countryCode || '',
    };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    creds.delete(part);
    try { await ses.clearStorageData(); } catch {}
  }
}

// Clash-style local ports: speak HTTP CONNECT, fall back to a SOCKS5 greeting.
function probePort(port, timeout = 700) {
  return new Promise((resolve) => {
    const sock = netTcp.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeout, () => finish(null));
    sock.on('error', () => finish(null));
    sock.on('connect', () => sock.write('CONNECT 1.1.1.1:443 HTTP/1.1\r\nHost: 1.1.1.1:443\r\n\r\n'));
    sock.once('data', (buf) => {
      if (/^HTTP\/1\.[01] \d{3}/.test(buf.toString('latin1'))) return finish({ port, protocol: 'http' });
      sock.write(Buffer.from([5, 1, 0]));
      sock.once('data', (r) => finish(r[0] === 5 ? { port, protocol: 'socks5' } : null));
    });
  });
}

function bootstrap() {
  store = createStore(path.join(app.getPath('userData'), 'accounts.json'), require('electron').safeStorage);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#12131a',
    title: 'Muse Launcher',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => (win = null));
}

function desktopShortcut(id) {
  const acc = store.get(id);
  if (!acc) return { ok: false, error: 'no account' };
  const name = acc.name.replace(/[\\/:*?"<>|]/g, '_');
  const args = app.isPackaged ? [`--account=${id}`] : [app.getAppPath(), `--account=${id}`];
  const ok = shell.writeShortcutLink(path.join(app.getPath('desktop'), `${name}.lnk`), 'create', {
    target: process.execPath,
    args: args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' '),
    description: `Muse account: ${acc.name}`,
    icon: process.execPath,
    iconIndex: 0,
  });
  return { ok };
}

function registerIpc() {
  ipcMain.handle('accounts:list', () => store.list());
  ipcMain.handle('accounts:add', (_e, name) => store.add(name));
  ipcMain.handle('accounts:update', (_e, id, patch) => store.update(id, patch));
  ipcMain.handle('accounts:rawProxy', (_e, id) => store.rawProxy(id));
  ipcMain.handle('accounts:remove', async (_e, id) => {
    const ses = session.fromPartition(partitionOf(id));
    try { await ses.clearStorageData(); } catch {}
    creds.delete(partitionOf(id));
    return store.remove(id);
  });
  ipcMain.handle('accounts:activate', async (_e, id) => {
    const acc = store.get(id);
    if (!acc) return { ok: false, error: 'no account' };
    const proxy = await applyProxy(id);
    return { ok: true, partition: partitionOf(id), url: MUSE, proxy: proxy.masked || 'system', name: acc.name };
  });

  ipcMain.handle('proxy:test', (_e, raw) => testProxy(raw));
  ipcMain.handle('proxy:scan', async () => {
    const out = [];
    for (let port = 7890; port <= 7899; port++) {
      const r = await probePort(port);
      if (r) out.push(r);
    }
    return out;
  });

  ipcMain.handle('app:boot', () => {
    const arg = process.argv.find((a) => a.startsWith('--account='));
    return {
      account: arg ? Number(arg.split('=')[1]) || null : null,
      fullscreen: process.argv.includes('--fullscreen'),
    };
  });

  ipcMain.handle('win:fullscreen', (_e, on) => {
    if (!win) return false;
    win.setFullScreen(!!on);
    return win.isFullScreen();
  });

  ipcMain.handle('settings:get', () => store.settings());
  ipcMain.handle('settings:set', (_e, patch) => {
    const next = store.setSettings(patch);
    if (patch.theme) nativeTheme.themeSource = ['dark', 'light'].includes(patch.theme) ? patch.theme : 'system';
    return next;
  });

  ipcMain.handle('dialog:avatar', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Pick avatar',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    if (fs.statSync(file).size > 512 * 1024) return { error: 'max 512 KB' };
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return { value: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}` };
  });

  ipcMain.handle('dialog:downloadDir', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Download folder', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('app:shortcut', (_e, id) => desktopShortcut(id));
}

app.on('login', (event, webContents, _details, authInfo, callback) => {
  if (!authInfo.isProxy || !webContents) return;
  for (const [part, c] of creds) {
    if (!c.username && !c.password) continue;
    if (session.fromPartition(part) === webContents.session) {
      event.preventDefault();
      callback(c.username, c.password);
      return;
    }
  }
});

app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() === 'webview') {
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
  }
});

app.whenReady().then(() => {
  bootstrap();
  const theme = store.settings().theme;
  nativeTheme.themeSource = ['dark', 'light'].includes(theme) ? theme : 'system';
  // Site should see a plain Chrome UA, not Electron.
  app.userAgentFallback = app.userAgentFallback.replace(/\sElectron\/[\d.]+/, '').replace(/\smuse-launcher-desktop\/[\d.]+/i, '');
  registerIpc();
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
