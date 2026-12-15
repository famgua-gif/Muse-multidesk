'use strict';
// Pull a live browser session (cookies + localStorage) out of a Chromium-family
// profile so the launcher can hand it to a partition.
//
// Why the launch dance instead of reading the cookie SQLite directly: Brave and
// every Chromium 127+ store write cookies under an app-bound key (value prefix
// "v20") that only the browser executable itself can unwrap, and the file is held
// exclusively while the browser runs anyway. So: copy the profile pieces to a
// scratch dir, start the real binary there with a debugging port, and let it do
// its own decryption - the DevTools protocol then hands back plaintext values.
//
// Nothing here touches the live profile. Read-only copy, scratch profile, kill.

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const PROGRAM_FILES = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);

const BROWSERS = [
  {
    id: 'brave',
    name: 'Brave',
    userData: path.join(LOCAL, 'BraveSoftware', 'Brave-Browser', 'User Data'),
    exe: [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(LOCAL, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    ],
  },
  {
    id: 'chrome',
    name: 'Chrome',
    userData: path.join(LOCAL, 'Google', 'Chrome', 'User Data'),
    exe: PROGRAM_FILES.flatMap((p) => [
      path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ]).concat(path.join(LOCAL, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  },
  {
    id: 'edge',
    name: 'Edge',
    userData: path.join(LOCAL, 'Microsoft', 'Edge', 'User Data'),
    exe: PROGRAM_FILES.flatMap((p) => [
      path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]),
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    userData: path.join(LOCAL, 'Vivaldi', 'User Data'),
    exe: PROGRAM_FILES.flatMap((p) => [path.join(p, 'Vivaldi', 'Application', 'vivaldi.exe')]),
  },
];

// Domains that carry a muse login. google.com alone is not enough: the identity
// cookie sits on accounts.google.com and the SSO handshake bounces through
// googleusercontent, so all of them travel together or none of them work.
const DEFAULT_DOMAINS = [
  'muse.ai',
  'google.com',
  'accounts.google.com',
  'googleusercontent.com',
  'googleapis.com',
  'gstatic.com',
  'youtube.com',
  'elevenlabs.io',
];
const DEFAULT_ORIGINS = [
  'https://muse.ai',
  'https://www.muse.ai',
  'https://app.muse.ai',
  'https://accounts.google.com',
  'https://elevenlabs.io',
  'https://muse.ai.elevenlabs.io',
];

const firstExisting = (list) => list.find((p) => p && fs.existsSync(p)) || null;

// Which installed browsers actually have a profile with cookies on disk.
function detectBrowsers() {
  const out = [];
  for (const b of BROWSERS) {
    const exe = firstExisting(b.exe);
    if (!exe || !fs.existsSync(b.userData)) continue;
    const profiles = [];
    for (const entry of safeReaddir(b.userData)) {
      if (!entry.isDirectory()) continue;
      const cookies = path.join(b.userData, entry.name, 'Network', 'Cookies');
      if (!fs.existsSync(cookies)) continue;
      profiles.push({ profile: entry.name, cookiesBytes: safeSize(cookies) });
    }
    if (!profiles.length) continue;
    profiles.sort((a, c) => c.cookiesBytes - a.cookiesBytes);
    out.push({ id: b.id, name: b.name, exe, userData: b.userData, profiles });
  }
  return out;
}

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function err(code, message, extra) {
  const e = new Error(message);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

const { ShadowReader, copyFile } = require('./shadowcopy');

async function copyIfExists(from, to, shadows) {
  try {
    return await copyFile(from, to, shadows);
  } catch (e) {
    if (e.code === 'LOCKED') throw err('LOCKED', 'profile is in use', { file: from, sysCode: e.sysCode });
    throw e;
  }
}

async function copyDirFiles(from, to, shadows) {
  let names;
  try {
    names = await fsp.readdir(from);
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  await fsp.mkdir(to, { recursive: true });
  for (const name of names) {
    const src = path.join(from, name);
    let st;
    try {
      st = await fsp.stat(src);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    await copyIfExists(src, path.join(to, name), shadows);
  }
}

// Copy only what the browser needs to come up with the same session: the Local
// State key ring, the cookie store, and the two storage databases.
async function stageProfile({ userData, profile, dest, shadows }) {
  await fsp.mkdir(path.join(dest, profile), { recursive: true });
  await copyIfExists(path.join(userData, 'Local State'), path.join(dest, 'Local State'), shadows);
  const srcProfile = path.join(userData, profile);
  const dstProfile = path.join(dest, profile);
  await copyIfExists(path.join(srcProfile, 'Preferences'), path.join(dstProfile, 'Preferences'), shadows);
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await copyIfExists(
      path.join(srcProfile, 'Network', 'Cookies' + suffix),
      path.join(dstProfile, 'Network', 'Cookies' + suffix),
      shadows,
    );
  }
  await copyDirFiles(path.join(srcProfile, 'Local Storage', 'leveldb'), path.join(dstProfile, 'Local Storage', 'leveldb'), shadows);
  await copyDirFiles(
    path.join(srcProfile, 'Session Storage'),
    path.join(dstProfile, 'Session Storage'),
    shadows,
  );
}

// Minimal DevTools client. Node ships a global WebSocket, so no dependency.
function devtools(wsUrl) {
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (e) {
      reject(e);
      return;
    }
    const pending = new Map();
    let seq = 0;
    let settled = false;
    const fail = (e) => {
      if (!settled) {
        settled = true;
        reject(e);
      }
    };
    ws.addEventListener('open', () => {
      settled = true;
      resolve({
        send(method, params = {}, sessionId) {
          return new Promise((ok, bad) => {
            const id = ++seq;
            pending.set(id, { ok, bad });
            const msg = { id, method, params };
            if (sessionId) msg.sessionId = sessionId;
            try {
              ws.send(JSON.stringify(msg));
            } catch (e) {
              pending.delete(id);
              bad(e);
            }
          });
        },
        close() {
          try {
            ws.close();
          } catch {}
        },
      });
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      const slot = msg.id && pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      if (msg.error) slot.bad(new Error(msg.error.message || 'devtools error'));
      else slot.ok(msg.result || {});
    });
    ws.addEventListener('error', () => fail(new Error('devtools socket failed')));
    ws.addEventListener('close', () => fail(new Error('devtools socket closed before ready')));
  });
}

function launchBrowser(exe, userDataDir, { headless = true, startUrl = 'about:blank' } = {}) {
  const args = [
    `--user-data-dir=${userDataDir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--mute-audio',
  ];
  if (headless) {
    // Harvest only. The profile is copied anyway, so anything that makes the
    // launch cheaper is free here.
    args.push(
      '--headless=new',
      '--disable-extensions',
      '--disable-component-extensions-with-background-pages',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-gpu',
    );
  } else {
    // Headed bridge: a real sign-in has to happen in this window, so it must
    // look like a browser a person just opened. Every "strip the browser down"
    // flag is a signal that this is a script, and Google reads them as one -
    // "this browser or app may not be secure" is exactly that verdict. Extensions
    // and sync stay on, and the automation flag is cleared.
    args.push(
      '--disable-blink-features=AutomationControlled',
      '--window-size=520,780',
    );
  }
  args.push(startUrl);
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(err('TIMEOUT', 'browser did not expose a debugging port'));
    }, 25000);
    function cleanup() {
      clearTimeout(timer);
      child.stderr.removeAllListeners();
    }
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      buf += chunk;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        cleanup();
        resolve({ child, wsUrl: m[1] });
      }
    });
    child.on('error', (e) => {
      cleanup();
      reject(e);
    });
    child.on('exit', (code) => {
      cleanup();
      reject(err('EXITED', `browser exited early (code ${code})`));
    });
  });
}

function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
  } catch {}
}

const domainWanted = (host, domains) => domains.some((d) => host === d || host.endsWith('.' + d));

function toElectronCookie(c) {
  const host = String(c.domain || '').replace(/^\./, '');
  if (!host) return null;
  const out = {
    url: `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`,
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  // Chromium validates the cookie prefixes when set() is called and refuses
  // anything that does not match. DevTools reports prefix cookies as domain
  // cookies even when the browser stored them host-only, so re-shape them here
  // instead of throwing the value away.
  if (out.name.startsWith('__Host-')) {
    delete out.domain;
    out.secure = true;
    out.path = '/';
    out.url = `https://${host}/`;
  } else if (out.name.startsWith('__Secure-')) {
    out.secure = true;
    out.url = `https://${host}${out.path}`;
  }
  if (typeof c.expires === 'number' && c.expires > 0) out.expirationDate = c.expires;
  const map = { None: 'no_restriction', Lax: 'lax', Strict: 'strict' };
  if (c.sameSite && map[c.sameSite]) out.sameSite = map[c.sameSite];
  // SameSite=None is only accepted together with Secure.
  if (out.sameSite === 'no_restriction') out.secure = true;
  return out;
}

// Full harvest. Resolves with {browser, profile, userAgent, cookies, storage}.
// cookies are already in the shape session.cookies.set() wants.
async function harvest({
  browserId,
  profile,
  domains = DEFAULT_DOMAINS,
  origins = DEFAULT_ORIGINS,
  keepScratch = false,
} = {}) {
  const browsers = detectBrowsers();
  const target = browserId ? browsers.find((b) => b.id === browserId) : browsers[0];
  if (!target) throw err('NO_BROWSER', 'no Chromium browser with a profile found');

  const chosen = profile || (target.profiles[0] && target.profiles[0].profile);
  if (!chosen) throw err('NO_PROFILE', `${target.name} has no profile with cookies`);

  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'muse-sync-'));
  const userDataDir = path.join(scratch, 'profile');
  const shadows = new ShadowReader();
  let child = null;
  let client = null;
  try {
    await stageProfile({ userData: target.userData, profile: chosen, dest: userDataDir, shadows });
    const started = await launchBrowser(target.exe, userDataDir);
    child = started.child;
    client = await devtools(started.wsUrl);

    const version = await client.send('Browser.getVersion').catch(() => ({ product: '' }));
    let cookies = [];
    try {
      const res = await client.send('Storage.getCookies');
      const raw = res.cookies || [];
      if (process.env.MUSE_DEBUG) console.log('[sync] raw cookies', raw.length, raw.slice(0, 5).map((c) => `${c.domain}${c.name}:${String(c.value).length}`));
      cookies = domains ? raw.filter((c) => domainWanted(String(c.domain || ''), domains)) : raw;
    } catch (e) {
      if (process.env.MUSE_DEBUG) console.log('[sync] getCookies failed', e.message);
      /* Storage domain missing on very old builds - nothing to import */
    }

    const storage = {};
    for (const origin of origins) {
      try {
        const res = await client.send('Storage.getDOMStorageItems', {
          storageId: { origin, isLocalStorage: true },
        });
        const entries = {};
        for (const pair of res.entries || []) {
          if (Array.isArray(pair) && pair.length === 2) entries[pair[0]] = pair[1];
        }
        if (Object.keys(entries).length) storage[origin] = entries;
      } catch {
        /* origin never used in that profile */
      }
    }

    return {
      browser: target.id,
      browserName: target.name,
      profile: chosen,
      userAgent: String(version.product || '').replace(/^HeadlessChrome/, 'Chrome'),
      harvestedAt: new Date().toISOString(),
      cookies: cookies.map(toElectronCookie).filter(Boolean),
      storage,
    };
  } finally {
    if (client) client.close();
    if (child) killTree(child);
    shadows.dispose();
    if (!keepScratch) {
      for (let i = 0; i < 4; i++) {
        try {
          await fsp.rm(scratch, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    }
  }
}

module.exports = {
  detectBrowsers,
  harvest,
  toElectronCookie,
  launchBrowser,
  devtools,
  killTree,
  stageProfile,
  DEFAULT_DOMAINS,
  DEFAULT_ORIGINS,
  BROWSERS,
};
