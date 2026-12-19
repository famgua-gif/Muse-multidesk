const { app, BrowserWindow, ipcMain, session, shell, dialog, nativeTheme, net, webContents } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const netTcp = require('node:net');
const { createStore } = require('./src/store');
const { parseProxy, maskProxy } = require('./src/proxy');
const { createLocalProxy, dial } = require('./src/localproxy');
const { ProxyPool } = require('./src/proxypool');
const { traceExit } = require('./src/probe');
const { CoreHub } = require('./src/subhub');
const { regionOf, regionList, pickSignupRegion } = require('./src/regions');
const { writePreload } = require('./src/fingerprint');
const browsersync = require('./src/browsersync');
const loginbridge = require('./src/loginbridge');
const loginurl = require('./src/loginurl');
const authcookies = require('./src/authcookies');
const airoom = require('./src/airoom');
const sync = require('./src/sessionimport');
const { createUpdater } = require('./src/updater');
const { createMediaIndex } = require('./src/mediaindex');
const { createMediaDownloader } = require('./src/mediadownload');
const { MEDIA_SCAN_JS, MEDIA_SCAN_SCROLL_JS, blobGrabJs } = require('./src/mediascan');

// Keep one data folder for both `npm start` and the installed exe, otherwise
// packaging (productName) would move userData and orphan existing accounts.
app.setPath('userData', path.join(app.getPath('appData'), 'muse-launcher-desktop'));

let win = null;
let store = null;
let pool = null;
let core = null;               // subscription-backed exits (one sing-box core per country)
let updater = null;            // GitHub release feed, see src/updater.js
let mediaIndex = null;         // per-account media index, see src/mediaindex.js
let mediaDl = null;            // single-worker media download queue
const mediaViews = new Map();  // account id -> webview webContents id (for blob grabs)
let coreReady = null;          // resolves when the first subscription parse finishes
const wired = new Set();      // partitions with download handlers attached
const creds = new Map();      // partition -> { username, password } for proxy auth
const locals = new Map();     // account id -> { proxy, ready, stats }
const APPLIED = new Map();    // partition -> applied signature so we don't reinstall handlers

const partitionOf = (id) => `persist:acc_${Number(id)}`;
const MUSE = 'https://muse.ai/';
const preloadsDir = () => path.join(app.getPath('userData'), 'preloads');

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

// One local SOCKS5 endpoint per account. It is the single choke point: when the
// country pool has nothing alive it answers "no route" instead of letting
// Chromium quietly use the real connection.
async function ensureLocal(id, cc, useCore) {
  const key = Number(id);
  const existing = locals.get(key);
  if (existing && existing.cc === cc && existing.useCore === !!useCore) return existing;

  if (existing) {
    try { await existing.proxy.close(); } catch {}
    locals.delete(key);
  }

  const rec = { cc, proxy: null, dropped: 0, useCore: !!useCore, lastPick: null, failures: [] };

  const resolveUpstream = () => {
    if (!cc) return { type: 'direct' };
    // Core exit first: a subscription config that already answered from this
    // country is far steadier than a scraped free proxy, and it is already
    // pinned in that country's selector by the time we get here.
    if (rec.useCore && core) {
      const c = core.core(cc);
      if (c && c.running) return c.up;
      // Core died since applyProxy: fail closed on the account rather than
      // silently egressing from the real connection.
      rec.dropped++;
      return { type: 'none', label: `core ${cc} down` };
    }
    const up = pool.pick(cc);
    if (!up) {
      rec.dropped++;
      return { type: 'none', label: `no ${cc} exit` };
    }
    rec.lastPick = up;
    return up;
  };

  rec.proxy = await createLocalProxy({
    port: 0,
    resolveUpstream,
    // A tunnel that fails to dial is rot, not bad luck: drop that exit from the
    // pool so the next request does not pay for the same dead handshake.
    onEvent: (ev) => {
      if (ev && ev.ok === false && !ev.blocked && ev.upstream && ev.upstream.includes('://')) {
        rec.failures.push(ev.upstream);
        if (rec.failures.length > 12) rec.failures.shift();
        if (!rec.useCore) pool.markDead(cc, String(ev.upstream).replace(/^[a-z0-9]+:\/\//, ''));
      }
    },
  });
  locals.set(key, rec);
  return rec;
}

function closeLocal(id) {
  const rec = locals.get(Number(id));
  if (!rec) return;
  locals.delete(Number(id));
  try { rec.proxy.close(); } catch {}
}

// Language/timezone have to match the exit country, otherwise a German IP with
// Asia/Jakarta timezone is a louder signal than the IP ever was.
async function applyFingerprint(id, region) {
  const ses = wireDownloads(id);
  const part = partitionOf(id);
  // The preload carries the region patch *and* any synced localStorage, so it is
  // regenerated on every activation instead of being cached under a signature.
  // writePreload diffs the content itself, so a no-op rewrite costs nothing.
  try {
    const snap = sync.load(app.getPath('userData'), id);
    const file = writePreload(preloadsDir(), part, region, sync.storageOf(snap));
    if (file) ses.setPreloads([file]);
  } catch {}

  const sig = `${part}:${region.id}`;
  if (APPLIED.get(part) === sig) return;
  APPLIED.set(part, sig);

  // Accept-Language is set on every request, including subresources.
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders;
    h['Accept-Language'] = region.acceptLanguage;
    cb({ requestHeaders: h });
  });
}

// A core exit that answered a real TLS probe a minute ago does not need a second
// 25-second interrogation every time the account is opened. The local proxy still
// owns the socket, so a stale hit costs one dropped connection, not a bad exit.
const CORE_TTL = 5 * 60 * 1000;
const coreHits = new Map(); // cc -> { ip, at }
const bootedAt = Date.now();

async function applyProxy(id) {
  const ses = wireDownloads(id);
  let acc = store.get(id);
  // An account nobody ever chose anything for was leaving from the real IP while
  // the UI said nothing. It gets a country now. An account where the user picked
  // "no proxy" is NOT one of those: needsExit is false and it stays as it is.
  if (acc && acc.needsExit) {
    const picked = pickRegion({ skipUnstable: true });
    if (picked && picked.id) acc = store.assignRegion(id, picked.id) || acc;
  }
  const region = regionOf(acc?.region);
  await applyFingerprint(id, region);

  if (!region.cc) {
    closeLocal(id);
    const raw = store.rawProxy(id);
    const p = parseProxy(raw);
    creds.delete(partitionOf(id));
    if (!p.rules) {
      // 'direct' and not 'system': "pakai IP sendiri" has to mean the real
      // connection, not whatever proxy the OS happens to be configured with.
      await ses.setProxy({ mode: 'direct' });
      // Sockets opened through the previous proxy stay in the pool and survive
      // setProxy. Reusing one after its upstream is gone fails midway through
      // the handshake, which surfaces as a bogus certificate error. Drop them.
      ses.closeAllConnections();
      return { rules: '', masked: '', region };
    }
    if (p.username || p.password) creds.set(partitionOf(id), { username: p.username, password: p.password });
    await ses.setProxy({ proxyRules: p.rules, proxyBypassRules: '<local>' });
    ses.closeAllConnections();
    return { rules: p.rules, masked: maskProxy(raw), region };
  }

  // Region mode ignores the manual field: the pool owns the exit.
  //
  // Subscription core first. A core exit has already answered a real TLS request
  // from that country (core.verify reads the country back out of Cloudflare through
  // the tunnel), so it is proven rather than hoped. The scraped free pool is the
  // fallback, and only when the core has nothing usable for this country.
  let coreHit = null;
  if (core) {
    // Fresh launch: let the first parse land, but keep the click responsive.
    if (coreReady && !core.ready) {
      await Promise.race([coreReady, new Promise((r) => setTimeout(r, 4000))]);
    }
    const cached = coreHits.get(region.cc);
    if (cached && Date.now() - cached.at < CORE_TTL) {
      coreHit = { ip: cached.ip };
    } else if (core.count(region.cc)) {
      coreHit = await core
        .verify(region.cc, { tries: 6, timeout: 6000, deadline: Date.now() + 12000 })
        .catch(() => null);
      if (coreHit && coreHit.ip) coreHits.set(region.cc, { ip: coreHit.ip, at: Date.now() });
      else coreHits.delete(region.cc);
    }
  }

  if (!coreHit) {
    if (!pool.fresh(region.cc) && !pool.entries(region.cc).length) {
      await refreshRegionWithin(region.cc, 9000);
    }
    // Nothing on either side: refuse in words instead of letting Chromium leave
    // from the real connection.
    if (!pool.entries(region.cc).length) {
      return {
        rules: '',
        masked: '',
        region,
        blocked: 1,
        ok: false,
        error: `Tidak ada exit ${region.cc} yang hidup sekarang. Coba lagi sebentar, atau pakai proxy sendiri di proxies.txt.`,
      };
    }
  }

  // A pool entry that answered a probe ten minutes ago can still be dead now.
  // Handing Chromium a port before checking it means the account opens "with a
  // proxy" and then every request is refused - which is exactly what "belum ada
  // proxy" looks like from the outside. So the tunnel is proven before it is used.
  let rec = null;
  let coreIp = null;
  // A core exit was just proven end to end by core.verify (real TLS from that
  // country), so the loopback hop does not need a second interrogation. A pool
  // entry was only proven by a scrape, so it does.
  const needVerify = !coreHit;
  for (let attempt = 1; attempt <= 3; attempt++) {
    rec = await ensureLocal(id, region.cc, Boolean(coreHit));
    if (!needVerify) {
      coreIp = coreHit.ip;
      break;
    }
    const verdict = await verifyTunnel(rec, region.cc, attempt === 1 ? 7000 : 5000);
    if (verdict.ok) {
      coreIp = verdict.ip || null;
      break;
    }
    // Nothing behind this port: tear it down and try the next candidate.
    if (rec.lastPick) {
      pool.markDead(region.cc, `${rec.lastPick.host}:${rec.lastPick.port}`);
    }
    closeLocal(id);
    rec = null;
    if (attempt < 3) await new Promise((r) => setTimeout(r, 400));
  }

  if (!rec) {
    // Last chance: pull a fresh batch for this country before giving up.
    await refreshRegionWithin(region.cc, 9000);
    rec = await ensureLocal(id, region.cc, false);
    const verdict = await verifyTunnel(rec, region.cc, 6000);
    if (!verdict.ok) {
      closeLocal(id);
      coreHits.delete(region.cc);
      return {
        rules: '',
        masked: '',
        region,
        blocked: 1,
        ok: false,
        error: `Exit ${region.cc} tidak ada yang hidup sekarang (${pool.entries(region.cc).length} kandidat tersisa). Ganti negara akun ini, atau taruh proxy sendiri di proxies.txt.`,
      };
    }
    coreIp = verdict.ip || null;
  }

  await ses.setProxy({
    proxyRules: `socks5://127.0.0.1:${rec.proxy.port}`,
    proxyBypassRules: '<-loopback>',
  });
  // Same reason as above: the exit changed, so every socket bound to the old one
  // has to die. This is why switching region used to need a reload.
  ses.closeAllConnections();
  return {
    rules: `socks5://127.0.0.1:${rec.proxy.port}`,
    masked: `${region.label} via ${coreHit ? 'core' : 'pool'} ${coreIp || ''}`.trim(),
    region,
    blocked: rec.dropped,
    source: coreHit ? 'core' : 'pool',
    exitIp: coreIp,
    ok: true,
  };
}

// Prove the loopback port carries a connection that really leaves from `cc`.
// Same tlsGetVia + Cloudflare trace the pool uses, so the verdict means the same
// thing whether the upstream is a core or a scraped proxy.
async function verifyTunnel(rec, cc, timeout) {
  if (!rec || !rec.proxy) return { ok: false };
  const up = { type: 'socks5', host: '127.0.0.1', port: rec.proxy.port, label: `local:${rec.proxy.port}` };
  const started = Date.now();
  const r = await traceExit(up, timeout).catch(() => null);
  const ms = Date.now() - started;
  if (!r) return { ok: false, ms };
  return { ok: String(r.cc).toUpperCase() === String(cc).toUpperCase(), ip: r.ip, cc: r.cc, ms };
}

// Raw HTTP GET through a given upstream, used for the region self-check. Going
// through the same dial() the local proxy uses means the answer reflects the
// real path, not a second parallel request.
function getViaProxy(up, host, pathname, timeout = 9000) {
  return new Promise((resolve) => {
    let settled = false;
    let sock = null;
    const done = (v) => {
      if (settled) return;
      settled = true;
      try { sock && sock.destroy(); } catch {}
      resolve(v);
    };
    const timer = setTimeout(() => done(''), timeout);
    dial(up, host, 80)
      .then((s) => {
        sock = s;
        let body = '';
        s.setEncoding('latin1');
        s.on('data', (c) => {
          body += c;
          if (body.length > 16384) done(body);
        });
        s.on('end', () => { clearTimeout(timer); done(body); });
        s.on('error', () => { clearTimeout(timer); done(''); });
        s.write(`GET ${pathname} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: curl/8\r\nAccept: application/json\r\nConnection: close\r\n\r\n`);
      })
      .catch(() => { clearTimeout(timer); done(''); });
  });
}

function jsonOf(raw) {
  const i = String(raw).indexOf('\r\n\r\n');
  if (i < 0) return null;
  try {
    return JSON.parse(String(raw).slice(i + 4).trim());
  } catch {
    return null;
  }
}

async function runDiag(id) {
  const acc = store.get(id);
  if (!acc) return { ok: false, error: 'no account' };
  const region = regionOf(acc.region);
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: String(detail ?? '') });

  add('region', true, region.cc ? `${region.label} (${region.cc})` : 'direct');

  if (!region.cc) {
    add('exit ip', true, 'system connection');
    add('timezone', true, `${Intl.DateTimeFormat().resolvedOptions().timeZone} (auto)`);
    add('locale', true, region.locale);
    return { ok: true, region: region.id, checks };
  }

  add('pool', pool.entries(region.cc).length > 0, `${pool.entries(region.cc).length} verified ${region.cc} exit(s)`);

  const up = pool.pick(region.cc);
  if (!up) {
    add('exit ip', false, `no live ${region.cc} exit - connections will be refused, not leaked`);
  } else {
    const started = Date.now();
    const raw = await getViaProxy(up, 'ip-api.com', '/json/?fields=status,countryCode,query,city,isp');
    const j = jsonOf(raw);
    if (!j || j.status !== 'success') {
      add('exit ip', false, 'probe failed through ' + up.label);
    } else {
      const match = String(j.countryCode || '').toUpperCase() === region.cc;
      add('exit ip', match, `${j.query} Â· ${j.countryCode} Â· ${j.isp || '?'} Â· ${Date.now() - started}ms`);
    }
  }

  add('timezone', true, `${region.timezone} (patched in renderer)`);
  add('locale', true, `${region.locale} Â· ${region.acceptLanguage}`);
  add('webrtc', true, 'force-webrtc-ip-handling-policy=disable_non_proxied_udp');

  return { ok: checks.every((c) => c.pass), region: region.id, checks };
}

// Region refresh runs from three places (activate, manual button, keeper).
// One flight per country, everything else waits on the same promise.
const inflight = new Map();
function refreshRegion(cc, onProgress) {
  const country = String(cc).toUpperCase();
  if (inflight.has(country)) return inflight.get(country);
  const p = pool
    .refresh(country, { onProgress })
    .catch((e) => ({ country, error: e.message, verified: 0, entries: [] }))
    .finally(() => inflight.delete(country));
  inflight.set(country, p);
  return p;
}

// Activating an account must not sit on a full country refresh: scraping 80 hosts
// can take a minute, and the click has to answer sooner than that. The refresh
// keeps running in the background and the caller retries.
function refreshRegionWithin(cc, ms) {
  return Promise.race([
    refreshRegion(cc).catch(() => null),
    new Promise((r) => setTimeout(r, ms)),
  ]);
}

function regionsInUse() {
  const set = new Set();
  for (const acc of store.list()) {
    if (acc.region && acc.region !== 'direct') set.add(acc.region.toUpperCase());
  }
  return [...set];
}

// New accounts get a random country, weighted by what actually has a live exit.
function pickRegion(opts = {}) {
  const used = new Map();
  for (const acc of store.list()) {
    if (!acc.region || acc.region === 'direct') continue;
    used.set(acc.region.toLowerCase(), (used.get(acc.region.toLowerCase()) || 0) + 1);
  }
  return pickSignupRegion({
    entries: (cc) => pool.entries(cc).length,
    fresh: (cc) => pool.fresh(cc),
    // A country backed by subscription configs can still serve an account even
    // when the free pool has nothing scraped for it.
    seeded: (cc) => pool.seedsFor(cc).length + (core ? core.count(cc) : 0),
    used: (id) => used.get(String(id).toLowerCase()) || 0,
    // Auto-assignment must never hand an account a country measured dead right
    // now; that produces an account that refuses to open.
    skipUnstable: !!opts.skipUnstable,
  });
}

// Countries that measured no exit at all. Auto-fill avoids them.
function deadCountry(cc) {
  const r = regionOf(cc);
  return !!(r && r.unstable);
}

// Free exits rot fast, so top up whatever the accounts actually use while the
// app sits idle. Sequential and spaced out, because ip-api's free tier bites.
let keeperTimer = null;
async function poolKeeper() {
  const targets = regionsInUse().filter((cc) => !pool.fresh(cc));
  for (const cc of targets) {
    if (!regionsInUse().includes(cc)) continue;
    await refreshRegion(cc);
    await new Promise((r) => setTimeout(r, 4000));
  }
}

function startPoolKeeper() {
  if (keeperTimer) return;
  keeperTimer = setInterval(() => {
    poolKeeper().catch(() => {});
  }, 4 * 60 * 1000);
  setTimeout(() => poolKeeper().catch(() => {}), 15000);
}

function stateSnapshot(id) {
  const status = pool.status();
  const proxies = {};
  for (const [accId, rec] of locals) {
    const s = rec.proxy.stats();
    proxies[accId] = {
      cc: rec.cc,
      port: rec.proxy.port,
      dropped: rec.dropped,
      conns: s.conns,
      ok: s.ok,
      failed: s.failed,
      blocked: s.blocked,
      bytesUp: s.up,
      bytesDown: s.down,
    };
  }
  const accounts = store.list().map((a) => ({
    id: a.id,
    name: a.name,
    region: a.region,
    proxyField: a.hasProxy,
  }));
  return {
    at: new Date().toISOString(),
    app: app.getVersion(),
    selected: Number(id) || null,
    accounts,
    pool: status,
    locals: proxies,
    inflight: [...inflight.keys()],
    webrtc: 'force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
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
  if (process.env.MUSE_DEBUG_RENDER) {
    win.webContents.on('console-message', (_e, level, message, line, source) => {
      console.log(`[renderer:${level}] ${source}:${line} ${message}`);
    });
    win.webContents.on('preload-error', (_e, p, err) => console.log('[preload-error]', p, err.message));
  }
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

// Bundled seeds + the user's own file, reported per country so Settings can show
// which of the signup countries actually has an exit to hand out right now.
function seedInfo() {
  const own = path.join(app.getPath('userData'), 'proxies.txt');
  const bundled = path.join(__dirname, 'proxies.seed.txt');
  const countLines = (file) => {
    try {
      return fs
        .readFileSync(file, 'utf8')
        .split(/[\r\n]+/)
        .filter((l) => l.trim() && !l.trim().startsWith('#')).length;
    } catch {
      return 0;
    }
  };
  const seeds = pool.seedSummary();
  const status = pool.status();
  const coreStatus = core ? core.status() : null;
  const corePer = coreStatus ? coreStatus.perCC : {};
  const rows = regionList()
    .filter((r) => r.signup)
    .map((r) => {
      const b = status[r.cc] || null;
      return {
        cc: r.cc,
        label: r.label,
        thin: !!r.thin,
        seeds: seeds[r.cc] || 0,
        live: b ? b.count : 0,
        fresh: !!(b && b.fresh),
        stale: !!(b && b.stale),
        // Configs the subscription core holds for this country. Present here does
        // not mean verified yet; only a live trace promotes one to an exit.
        configs: corePer[r.cc] || 0,
      };
    });
  return {
    own,
    bundled,
    ownLines: countLines(own),
    bundledLines: countLines(bundled),
    rows,
    core: coreStatus
      ? {
        ready: coreStatus.ready,
        countries: coreStatus.countries,
        configs: coreStatus.configs,
        running: coreStatus.cores.filter((c) => c.running).length,
        verified: coreStatus.cores.filter((c) => c.verified).length,
      }
      : null,
  };
}

function ensureOwnSeedFile() {
  const own = path.join(app.getPath('userData'), 'proxies.txt');
  if (fs.existsSync(own)) return own;
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(
    own,
    [
      '# Muse Launcher - your own exits',
      '#',
      '# One per line:  <CC> <host:port> [socks5|socks4|http]',
      '# Example:',
      '#   DE 203.0.113.10:1080 socks5',
      '#   US 198.51.100.7:8080 http',
      '#',
      '# These are tried before anything scraped, and they survive app updates.',
      '# Paid proxies belong here: free ones rot, a paid one keeps a country alive.',
      '',
    ].join('\n'),
  );
  return own;
}

/* ---------- media center (scan + download) ---------- */

function mediaDir() {
  const base = (store && store.settings().downloads) || app.getPath('downloads');
  return path.join(base, 'Muse');
}

function broadcastMedia(payload) {
  try {
    if (win && !win.isDestroyed()) win.webContents.send('media:progress', payload);
  } catch {}
}

function activeViewWc(accountId) {
  const wid = mediaViews.get(Number(accountId));
  if (!wid) return null;
  const wc = webContents.fromId(wid);
  return wc && !wc.isDestroyed() ? wc : null;
}

async function grabBlob(accountId, url) {
  const wc = activeViewWc(accountId);
  if (!wc) return { ok: false, error: 'Buka akun ini di tab Akun dulu untuk mengunduh media blob.' };
  try {
    return await withTimeout(wc.executeJavaScript(blobGrabJs(url), true), 120000, () => ({ ok: false, error: 'timeout' }));
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 160) };
  }
}

// Open the account's real partition in a hidden window, scroll its media list,
// and merge whatever mounts into the index. Proxy setup runs first so a scan
// never leaves from the real connection on an account nobody opened yet.
async function scanHiddenAccount(id) {
  const acc = store && store.get(id);
  if (!acc) return { accountId: id, added: 0, total: 0, error: 'Akun tidak ditemukan.' };
  let proxy = null;
  try {
    proxy = await applyProxy(id);
  } catch (e) {
    proxy = { ok: false, error: (e && e.message) || String(e) };
  }
  if (proxy && proxy.ok === false) {
    return { accountId: id, added: 0, total: mediaIndex.list(id).length, error: proxy.error || 'Exit belum siap.' };
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hidden = new BrowserWindow({
    show: false,
    width: 1280,
    height: 860,
    skipTaskbar: true,
    backgroundColor: '#12131a',
    webPreferences: {
      partition: partitionOf(id),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  try {
    hidden.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  } catch {}
  try {
    const loaded = new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        resolve(v);
      };
      hidden.webContents.once('did-finish-load', () => finish(true));
      hidden.webContents.once('did-fail-load', (_e, code) => {
        if (code !== -3) finish(false);
      });
      setTimeout(() => finish(false), 32000);
    });
    await hidden.loadURL(MUSE).catch(() => {});
    await loaded;
    await sleep(3500);
    const found = await withTimeout(
      hidden.webContents.executeJavaScript(MEDIA_SCAN_SCROLL_JS, true),
      45000,
      () => new Error('Scan terlalu lama.')
    );
    const res = mediaIndex.merge(id, Array.isArray(found) ? found : []);
    return {
      accountId: id,
      added: res.added,
      total: res.total,
      found: Array.isArray(found) ? found.length : 0,
    };
  } catch (e) {
    return {
      accountId: id,
      added: 0,
      total: mediaIndex.list(id).length,
      error: String((e && e.message) || e).slice(0, 180),
    };
  } finally {
    try {
      if (!hidden.isDestroyed()) hidden.destroy();
    } catch {}
  }
}

function mediaListPayload() {
  const accounts = store.list();
  const items = [];
  const rows = [];
  for (const a of accounts) {
    const list = mediaIndex.list(a.id);
    rows.push({ id: a.id, name: a.name, count: list.length });
    for (const m of list) items.push({ ...m, accountId: a.id, accountName: a.name });
  }
  return { items, accounts: rows, total: items.length, dir: mediaDir() };
}

function registerIpc() {
  ipcMain.handle('accounts:list', () => {
    // Legacy accounts (created before regions) get a country on first refresh,
    // so they can never sit there pretending to be proxied. Wait for the
    // subscription configs before choosing, otherwise the pick is blind and can
    // land on a country with nothing behind it.
    const ready = core ? core.ready : true;
    if (ready || Date.now() - bootedAt > 20000) {
      try {
        store.fillMissingRegions(
          () => {
            const r = pickRegion({ skipUnstable: true });
            return r && r.id ? r.id : null;
          },
          deadCountry,
        );
      } catch {}
    }
    return store.list();
  });
  ipcMain.handle('accounts:add', async (_e, name, region) => {
    const want = String(region || '').toLowerCase();
    const auto = !want || want === 'auto';
    const chosen = auto ? pickRegion({ skipUnstable: true }) : regionOf(want);
    // `picked` distinguishes "the user asked for this country" (or for no proxy
    // at all) from "we chose it for them". Only the second is replaceable.
    const acc = store.add(name, { region: chosen.id, picked: !auto });
    // A brand new country has no verified exit yet; fill it in the background so
    // the first open is not a hard refusal.
    if (chosen.cc) refreshRegion(chosen.cc).catch(() => {});
    return { ...acc, regionLabel: chosen.label, picked: chosen.id };
  });
  ipcMain.handle('accounts:update', (_e, id, patch) => store.update(id, patch));
  ipcMain.handle('accounts:rawProxy', (_e, id) => store.rawProxy(id));
  ipcMain.handle('accounts:remove', async (_e, id) => {
    const ses = session.fromPartition(partitionOf(id));
    try { await ses.clearStorageData(); } catch {}
    creds.delete(partitionOf(id));
    APPLIED.delete(partitionOf(id));
    closeLocal(id);
    return store.remove(id);
  });
  ipcMain.handle('accounts:activate', async (_e, id) => {
    const acc = store.get(id);
    if (!acc) return { ok: false, error: 'no account' };
    const proxy = await applyProxy(id);
    // applyProxy already refused in words when neither the core nor the pool had
    // anything for this country, so trust it instead of asking the pool again.
    if (proxy.ok === false) return { ok: false, error: proxy.error };
    return {
      ok: true,
      partition: partitionOf(id),
      url: MUSE,
      proxy: proxy.masked || 'system',
      region: proxy.region ? proxy.region.id : 'direct',
      source: proxy.source || 'manual',
      exitIp: proxy.exitIp || null,
      blocked: proxy.blocked || 0,
      name: acc.name,
    };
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

  // Subscription core surface. Nothing here is on the startup path; the renderer
  // asks for it when it wants to show what the core is doing.
  ipcMain.handle('proxy:coreStatus', () => (core ? core.status() : null));
  ipcMain.handle('proxy:coreReload', async () => {
    if (!core) return null;
    try {
      await core.load(true);
    } catch (e) {
      return { error: e.message, ...core.status() };
    }
    return core.status();
  });
  ipcMain.handle('proxy:coreVerify', async (_e, cc) => {
    if (!core) return null;
    return core.verify(String(cc || '').toUpperCase(), {
      tries: 10,
      timeout: 8000,
      deadline: Date.now() + 25000,
    }).catch(() => null);
  });
  ipcMain.handle('proxy:coreStop', (_e, cc) => {
    if (!core) return null;
    if (cc) core.stop(cc);
    else core.stopAll();
    return core.status();
  });

  ipcMain.handle('region:list', () => regionList());

  ipcMain.handle('pool:status', () => {
    const status = pool.status();
    const accounts = store.list();
    for (const acc of accounts) {
      if (!acc.region || acc.region === 'direct') continue;
      const rec = locals.get(Number(acc.id));
      status[acc.region] = status[acc.region] || { count: 0, fresh: false, ageMs: 0 };
      status[acc.region].active = !!rec;
      if (rec) status[acc.region].dropped = rec.dropped;
    }
    return status;
  });

  ipcMain.handle('pool:refresh', async (e, cc) => {
    const send = (p) => {
      try { e.sender.send('pool:progress', p); } catch {}
    };
    return refreshRegion(cc, send);
  });

  ipcMain.handle('region:diag', (_e, id) => runDiag(id));

  // â”€â”€ browser session sync â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Read a real browser's session through the DevTools protocol and hand the
  // cookies to one partition. The user's browser is never modified: the profile
  // is copied out first (via a shadow snapshot when a running browser holds the
  // cookie store open), and the copy is thrown away.
  ipcMain.handle('sync:detect', () => browsersync.detectBrowsers());

  ipcMain.handle('sync:status', (_e, id) => sync.summary(sync.load(app.getPath('userData'), id)));

  ipcMain.handle('sync:harvest', async (e, id, opts = {}) => {
    const acc = store.get(id);
    if (!acc) return { ok: false, error: 'Akun tidak ditemukan.' };
    const send = (p) => {
      try { e.sender.send('sync:progress', p); } catch {}
    };
    try {
      send({ stage: 'stage', text: 'Menyalin profil browserâ€¦' });
      const snap = await browsersync.harvest({
        browserId: opts.browserId,
        profile: opts.profile,
      });
      send({ stage: 'import', text: `${snap.cookies.length} cookie terbaca, memasangâ€¦` });
      const ses = wireDownloads(id);
      const report = await sync.apply(app.getPath('userData'), id, ses, snap);
      // The partition already had a cookie jar; make the next load use the new one.
      try { await ses.cookies.flushStore(); } catch {}
      applyFingerprint(id, regionOf(acc.region)).catch(() => {});
      send({ stage: 'done', text: 'Selesai.' });
      return { ...report, reload: true };
    } catch (err) {
      const map = {
        NO_BROWSER: 'Tidak ada browser Chromium terpasang yang punya profil.',
        NO_PROFILE: 'Browser itu tidak punya profil berisi cookie.',
        LOCKED: 'Profil browser terkunci dan snapshot volume tidak bisa dibaca. Jalankan launcher sebagai admin, atau tutup browser lalu ulangi.',
        TIMEOUT: 'Browser tidak menyalakan port debug dalam waktu 25 detik.',
        EXITED: 'Browser uji keluar sebelum siap.',
      };
      return {
        ok: false,
        error: map[err.code] || err.message,
        code: err.code || 'ERR',
      };
    }
  });

  ipcMain.handle('sync:clear', async (_e, id) => {
    const ses = wireDownloads(id);
    try {
      const all = await ses.cookies.get({});
      for (const c of all) {
        try {
          await ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${String(c.domain).replace(/^\./, '')}${c.path || '/'}`, c.name);
        } catch {}
      }
    } catch {}
    sync.remove(app.getPath('userData'), id);
    // Drop the seeded localStorage half from the generated preload too.
    const acc = store.get(id);
    if (acc) applyFingerprint(id, regionOf(acc.region)).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle('proxy:seedInfo', () => seedInfo());
  ipcMain.handle('proxy:seedOpen', async () => {
    const own = ensureOwnSeedFile();
    const err = await shell.openPath(own);
    return { ok: !err, path: own, error: err || '' };
  });
  ipcMain.handle('proxy:seedReload', () => {
    pool.loadSeeds();
    return seedInfo();
  });

  ipcMain.handle('state:snapshot', (_e, id) => stateSnapshot(id));

  ipcMain.handle('clipboard:write', (_e, text) => {
    require('electron').clipboard.writeText(String(text || ''));
    return true;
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

  /* ---------- media center IPC ---------- */
  ipcMain.handle('media:list', () => mediaListPayload());
  ipcMain.handle('media:dir', () => mediaDir());
  ipcMain.handle('media:clear', (_e, id) => {
    if (id === undefined || id === null || id === '') mediaIndex.clear();
    else mediaIndex.clear(id);
    return mediaListPayload();
  });
  ipcMain.handle('media:view', (_e, id, wcId) => {
    const key = Number(id);
    const wid = Number(wcId) || 0;
    if (!key) return false;
    if (wid) mediaViews.set(key, wid);
    else if (mediaViews.get(key) === wid || !wid) mediaViews.delete(key);
    return true;
  });
  ipcMain.handle('media:scanPage', async (_e, id) => {
    const wc = activeViewWc(id);
    if (!wc) return { ok: false, error: 'Buka akun ini dulu di tab Akun.' };
    try {
      const found = await withTimeout(
        wc.executeJavaScript(MEDIA_SCAN_JS, true),
        15000,
        () => new Error('Halaman tidak menjawab.')
      );
      const res = mediaIndex.merge(id, Array.isArray(found) ? found : []);
      return { ok: true, added: res.added, total: res.total, items: mediaIndex.list(id) };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e).slice(0, 180) };
    }
  });
  ipcMain.handle('media:scanAll', async (e, ids) => {
    const accounts = store.list();
    const want =
      Array.isArray(ids) && ids.length
        ? accounts.filter((a) => ids.map(Number).includes(Number(a.id))).map((a) => a.id)
        : accounts.map((a) => a.id);
    const results = [];
    const send = (p) => {
      try {
        e.sender.send('media:progress', p);
      } catch {}
    };
    for (let i = 0; i < want.length; i++) {
      const accountId = want[i];
      send({ phase: 'scan', status: 'start', accountId, index: i, total: want.length });
      const r = await scanHiddenAccount(accountId);
      results.push(r);
      send({ phase: 'scan', status: 'done', ...r, index: i, total: want.length });
    }
    return { ok: true, results, ...mediaListPayload() };
  });
  ipcMain.handle('media:download', (_e, items) => mediaDl.enqueue(items));
  ipcMain.handle('media:status', () => (mediaDl ? mediaDl.status() : null));
  ipcMain.handle('media:openDir', async () => {
    const dir = mediaDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {}
    const err = await shell.openPath(dir);
    return { ok: !err, path: dir, error: err || '' };
  });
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

// Muse opens its connection page with window.open and treats a null handle as a
// blocked pop-up. Handing the URL to the system browser produced exactly that:
// the page never got a handle, so it showed its own "allow pop-ups" toast even
// though a browser tab did open. The only shape that works is a real child
// window owned by the app, and it has to be allowed for any http(s) URL - the
// connection page for an integration is served from that integration's domain,
// not from muse.ai, so an allowlist kept denying it.
const popupLogFile = () => path.join(app.getPath('userData'), 'popuplog.txt');

function popupLog(line) {
  try {
    const file = popupLogFile();
    if (fs.existsSync(file) && fs.statSync(file).size > 128 * 1024) fs.writeFileSync(file, '');
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

ipcMain.on('popup:passkey-blocked', (_e, what) => {
  popupLog(`passkey ${what} suppressed -> password path`);
});

// Muse does not hand the final URL to window.open. It opens about:blank, keeps
// the handle, then writes into it or navigates it. Rejecting anything that is not
// http(s) therefore denies the one call that must succeed, window.open returns
// null, and the app prints its own "allow pop-ups" toast. Allow the blank/blob
// cases too; log the verdict so the next failure is readable instead of guessed.
const POPUP_OK = /^(https?:\/\/|about:blank$|about:srcdoc$|blob:|data:text\/html)/i;

// Windows will not use the platform authenticator for an unsigned exe, so a
// page that asks for a passkey gets the native "insert your security key"
// dialog instead of Windows Hello or a password. popup-preload.js neutralises
// the page's WebAuthn surface so Google falls back to password. Off switch for
// accounts that really do need a security key.
function passkeyDisabled() {
  try {
    return store.settings().noPasskey !== false;
  } catch {
    return true;
  }
}

// Google refuses its own sign-in flow inside an embedded browser - "this browser
// or app may not be secure" - and that is a provider-side decision, so no patch
// above it gets a chance to run. The only shape that works is signing in inside a
// real browser the user already has, then pulling the cookies into the account
// partition with "Sinkron dari browser". Muse keeps its session in `hatch_sess`,
// so the browser login transfers cleanly.
// Host detection and the "where does the bridge land" rule live in src/loginurl.
const isLoginUrl = loginurl.isLoginUrl;
const isAuthPopupUrl = loginurl.isAuthPopupUrl;
const returnUrl = loginurl.returnUrl;

function loginInBrowser() {
  try {
    return store.settings().loginInBrowser !== false;
  } catch {
    return true;
  }
}

// A login is finished when the *provider* minted its own session cookie, not
// when any cookie changed. A brand new browser profile collects two or three
// analytics cookies the moment the sign-in page loads, so counting any change
// ended the wait before the user had typed a single character - and imported a
// jar with no session in it. The names that actually carry a session live in
// src/authcookies, taken from a real signed-in jar.
const isSessionCookie = authcookies.isAuthCookie;
const sessionSignature = authcookies.signature;

// Which account owns this partition's session. The bridge needs it to seed the
// right cookie jar and to remember the browser pick per account.
function accountIdOfSession(ses) {
  try {
    for (const acc of store.list()) {
      if (session.fromPartition(partitionOf(acc.id)) === ses) return acc.id;
    }
  } catch {}
  return null;
}

// AI-room participants have no account row; their browser pick is remembered
// per partition in a small JSON file next to the account store.
const airoomBrowsersFile = () => path.join(app.getPath('userData'), 'airoom-browsers.json');

// Which browser the user is actually signed in with is not something the
// launcher can guess: the browser holding the Facebook/Google session is rarely
// the first one found on disk, and picking wrong means the provider answers the
// bridge with its own wall. So the choice is asked once, at the moment Connect
// needs a browser, and then remembered on the account - the next Connect goes
// straight through.
const pickWaiters = new Map();

function parseBrowserRef(ref) {
  const [browserId, ...rest] = String(ref || '').split('|');
  const profile = rest.join('|');
  if (!browserId || !profile) return null;
  return { browserId, profile };
}

// Resolve `<id>|<profile>` against what is installed right now. A remembered
// browser that was uninstalled (or a renamed profile) simply fails here and the
// picker asks again instead of launching something that is not there.
function browserRef(ref, found) {
  const want = parseBrowserRef(ref);
  if (!want) return null;
  const browser = (found || []).find((b) => b.id === want.browserId);
  if (!browser) return null;
  const profile = (browser.profiles || []).find((p) => p.profile === want.profile);
  if (!profile) return null;
  return { browser, profile: profile.profile };
}

function askLoginBrowser(acc, found) {
  return new Promise((resolve) => {
    const host = win && !win.isDestroyed() ? win : null;
    if (!host) return resolve(null);
    const requestId = `pick_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const timer = setTimeout(() => {
      if (!pickWaiters.has(requestId)) return;
      pickWaiters.delete(requestId);
      popupLog(`bridge picker timeout acc=${acc ? acc.id : '-'}`);
      resolve(null);
    }, 90000);
    pickWaiters.set(requestId, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
    });
    try {
      host.webContents.send('bridge:pick', {
        requestId,
        accountId: acc ? acc.id : null,
        accountName: acc ? acc.name : '',
        browsers: (found || []).map((b) => ({
          id: b.id,
          name: b.name,
          profiles: (b.profiles || []).map((p) => ({
            profile: p.profile,
            cookiesBytes: p.cookiesBytes,
          })),
        })),
      });
      // The picker lives in the launcher window; a minimised or covered window
      // would leave the user looking at a stalled Connect.
      if (host.isMinimized()) host.restore();
      host.show();
      host.focus();
    } catch {
      pickWaiters.delete(requestId);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

ipcMain.handle('bridge:choose', (_e, payload = {}) => {
  const requestId = String(payload.requestId || '');
  const waiter = pickWaiters.get(requestId);
  if (!waiter) return { ok: false, error: 'request sudah tidak aktif' };
  pickWaiters.delete(requestId);
  waiter.resolve(
    payload.cancel
      ? null
      : {
          browserId: String(payload.browserId || ''),
          profile: String(payload.profile || ''),
          remember: payload.remember !== false,
        }
  );
  return { ok: true };
});

const bridges = new Map(); // bridge key -> bridge handle ("acc:<id>" / "ai:<partition>")
// A page that fires Connect three times opens three windows before the first
// one has even started. This holds the account while the launch is in flight so
// the duplicates die there instead of racing each other for the profile folder.
const bridgeStarting = new Set();

// Runs the sign-in in a real browser with this account's cookies already in it,
// then pulls the jar back. The game is that Google trusts Brave/Chrome and the
// OAuth callback still lands on the same muse account, because the account's
// `hatch_sess` went into the bridge profile before the page opened.
//
// The browser is the user's own call. The one that can finish the login is the
// one they are already signed in with, and that is not something this process
// can read off disk - a folder with a big cookie file says nothing about who is
// logged in. So Connect asks once, the answer is remembered on the account, and
// every Connect after that goes straight through.
//
// Resolves with the browser name once the window is up, or null when the user
// backed out of the picker.
async function startBridgeLogin(sesObj, idpUrl, fromUrl) {
  const url = returnUrl(idpUrl, fromUrl);
  const aiKey = airoom.isSession(sesObj) ? airoom.partitionKey(sesObj) : '';
  const accId = aiKey ? null : accountIdOfSession(sesObj);
  if (accId === null && !aiKey) {
    shell.openExternal(url).catch(() => {});
    popupLog('bridge no account -> system browser');
    return 'system browser';
  }
  const bridgeKey = aiKey ? `ai:${aiKey}` : `acc:${accId}`;
  const tag = aiKey ? `ai=${aiKey}` : `acc=${accId}`;

  // A page that pushes Connect twice, or opens a popup that redirects once
  // more, would otherwise launch two browsers on the same profile - and the
  // second launch rebuilds the folder under the window the first one is using.
  // A window opened seconds ago is that duplicate; an older one belongs to an
  // earlier Connect and gets replaced.
  const previous = bridges.get(bridgeKey);
  if (previous && !previous.isClosed() && Date.now() - (previous.startedAt || 0) < 20000) {
    popupLog(`bridge already open ${tag} ${previous.browserName} - duplicate ignored`);
    return previous.browserName;
  }
  if (previous) {
    try {
      previous.close();
    } catch {}
    bridges.delete(bridgeKey);
  }
  if (bridgeStarting.has(bridgeKey)) {
    popupLog(`bridge starting ${tag} - duplicate ignored`);
    return null;
  }

  const found = browsersync.detectBrowsers();
  if (!found.length) {
    shell.openExternal(url).catch(() => {});
    popupLog('bridge none -> system browser');
    return 'system browser';
  }

  const acc = aiKey ? null : store.get(accId);
  // Held from the first ask until the window exists, so a page that fires
  // Connect again while the picker is open does not stack a second one.
  bridgeStarting.add(bridgeKey);

  const remembered = aiKey ? airoom.getPref(airoomBrowsersFile(), aiKey) : acc && acc.loginBrowser;
  let picked = browserRef(remembered, found);
  if (picked) {
    popupLog(`bridge remembered ${picked.browser.name}/${picked.profile} ${tag}`);
  } else {
    const answer = await askLoginBrowser(acc, found);
    if (!answer) {
      bridgeStarting.delete(bridgeKey);
      popupLog(`bridge picker cancelled ${tag}`);
      return null;
    }
    picked = browserRef(`${answer.browserId}|${answer.profile}`, found);
    if (!picked) {
      const first = found[0];
      const best = (first.profiles && first.profiles[0]) || null;
      picked = { browser: first, profile: best ? best.profile : null };
    }
    if (answer.remember && picked.profile) {
      const ref = `${picked.browser.id}|${picked.profile}`;
      try {
        if (aiKey) airoom.setPref(airoomBrowsersFile(), aiKey, ref);
        else store.update(accId, { loginBrowser: ref });
      } catch {}
    }
  }

  const domains = aiKey ? airoom.DOMAINS : browsersync.DEFAULT_DOMAINS;
  const origins = aiKey ? airoom.ORIGINS : browsersync.DEFAULT_ORIGINS;
  const sigOf = (jar) => (aiKey ? airoom.signature(jar) : sessionSignature(jar));

  let cookies = [];
  try {
    const raw = await sesObj.cookies.get({});
    cookies = raw.filter((c) => {
      const host = String(c.domain || '').replace(/^\./, '');
      return domains.some((d) => host === d || host.endsWith('.' + d));
    });
  } catch {}

  // One profile per account/partition and browser, not one per browser: a
  // shared profile would let an earlier session answer for the next one, and
  // switching the remembered browser must not reuse the old folder either.
  const profileDir = path.join(
    app.getPath('userData'),
    'bridge',
    picked.browser.id,
    aiKey || `acc_${accId}`
  );
  // The chosen profile is the seed. It is the one the user actually signs in
  // with, so it carries the history Google wants and whatever provider session
  // is still alive.
  const seedProfile =
    picked.profile ||
    (picked.browser.profiles && picked.browser.profiles[0] ? picked.browser.profiles[0].profile : null);
  let bridge;
  try {
    bridge = await loginbridge.open({
      browserId: picked.browser.id,
      profileDir,
      url,
      cookies,
      seed: seedProfile ? { userData: picked.browser.userData, profile: seedProfile } : null,
      ...(aiKey ? { domains, origins } : {}),
    });
  } catch (e) {
    bridgeStarting.delete(bridgeKey);
    throw e;
  }
  bridges.set(bridgeKey, bridge);
  bridgeStarting.delete(bridgeKey);
  popupLog(
    `bridge ${picked.browser.name}/${picked.profile} ${tag} injected=${bridge.injected}/${bridge.requested} seeded=${bridge.seeded} session_at_start=${aiKey ? `${cookies.length} cookies` : authcookies.namesOf(cookies).join(',') || 'none'} profile=${profileDir}`
  );
  // A bridge that carries no session will be sent to the provider's sign-in
  // page, and those pages ask Google, which refuses. Say it here rather than in
  // a screenshot from the user.
  if (!bridge.injected) popupLog(`bridge WARN no cookie landed in the profile ${tag}`);

  // Watch for the rest of the window's life, not until the first pull. A login
  // can land late (a password, then 2FA, then an OAuth consent), and a second
  // integration can be connected from the same window - both only arrive after
  // the first one. The signature of the session cookies is what gets compared,
  // so a poll that finds nothing new costs one DevTools call and no write.
  let lastSig = sigOf(cookies);
  let pulls = 0;
  let flagged = '';
  const timer = setInterval(async () => {
    if (bridge.isClosed()) {
      clearInterval(timer);
      if (bridges.get(bridgeKey) === bridge) bridges.delete(bridgeKey);
      if (!pulls) {
        popupLog(`bridge closed with no session ${tag}`);
      } else {
        popupLog(`bridge closed after ${pulls} pull(s) ${tag}`);
      }
      return;
    }
    // Google answers an OAuth request it does not trust with its own wall page.
    // That is a provider verdict, not a slow login, so waiting longer changes
    // nothing.
    if (!flagged) {
      const where = await bridge.url();
      if (/accounts\.google\./i.test(where) && /reject|may not be secure|signin\/rejected/i.test(where)) {
        flagged = 'rejected';
        popupLog(`bridge google rejected ${tag} ${where.slice(0, 200)}`);
      }
    }
    let snap;
    try {
      snap = await bridge.snapshot();
    } catch {
      return;
    }
    const sig = sigOf(snap.cookies);
    if (!sig || sig === lastSig) return;
    lastSig = sig;
    try {
      let report;
      if (aiKey) {
        report = { cookies: await sync.importCookies(sesObj, snap.cookies), storage: { origins: [] } };
      } else {
        report = await sync.apply(app.getPath('userData'), accId, sesObj, snap);
      }
      try {
        await sesObj.cookies.flushStore();
      } catch {}
      if (!aiKey) {
        const acc = store.get(accId);
        applyFingerprint(accId, regionOf(acc && acc.region)).catch(() => {});
      }
      const landed = report && report.cookies ? report.cookies.set : 0;
      const failed = report && report.cookies ? report.cookies.failed : 0;
      pulls++;
      popupLog(
        `bridge re-pulled ${tag} #${pulls} landed=${landed} failed=${failed} session=${aiKey ? `${(snap.cookies || []).length} cookies` : authcookies.namesOf(snap.cookies).join(',')}`
      );
      if (aiKey) {
        // AI-room webviews are guest contents with no window, so BrowserWindow
        // iteration would miss the page that has to reload.
        for (const w of webContents.getAllWebContents()) {
          if (w.isDestroyed()) continue;
          if (w.session !== sesObj) continue;
          if (!/^https?:\/\//i.test(w.getURL() || '')) continue;
          w.reload();
        }
      } else {
        // The page that started the flow is the one holding the account session;
        // the signpost popup shares the session but is not a muse page.
        for (const w of BrowserWindow.getAllWindows()) {
          if (w.isDestroyed()) continue;
          if (w.webContents.session !== sesObj) continue;
          if (!/^https?:\/\//i.test(w.webContents.getURL() || '')) continue;
          w.webContents.reload();
          break;
        }
      }
    } catch (e) {
      popupLog(`bridge apply failed ${e.message}`);
      // Let the next poll retry the same jar instead of swallowing the change.
      lastSig = '';
    }
  }, 4000);

  return picked.browser.name;
}

function popupHandler(wc) {
  // Muse account partitions and AI-room provider partitions both hand sign-in
  // to a real browser. AI-room participants carry no account row, so the
  // partition name is the key; account lookups stay as they were.
  const isAccountSession = () => {
    try {
      return accountIdOfSession(wc.session) !== null;
    } catch {
      return false;
    }
  };
  const isAiRoom = () => {
    try {
      return airoom.isSession(wc.session);
    } catch {
      return false;
    }
  };
  const canBridge = () => (isAccountSession() || isAiRoom()) && loginInBrowser();
  // Hands off to a real browser when a sign-in page is about to load. Some
  // providers open the popup straight on the IdP, others open a plain window and
  // navigate it later, and a server redirect can land on the IdP too - so all
  // three entry points go through handoff().
  //
  // No window is created for these: the popup that used to be built here was
  // dead weight that stacked behind the browser and had to be closed again, so
  // the flow now goes picker -> browser with nothing in between.
  function handoff(targetUrl) {
    const fromUrl = wc.getURL();
    popupLog(`bridge login request ${String(targetUrl).slice(0, 200)} from ${String(fromUrl).slice(0, 160)}`);
    startBridgeLogin(wc.session, targetUrl, fromUrl).catch((e) =>
      popupLog(`bridge failed ${e.message}`)
    );
  }

  wc.setWindowOpenHandler(({ url, disposition, frameName }) => {
    const allowed = POPUP_OK.test(url);
    popupLog(`open ${disposition} frame=${frameName || '-'} ${allowed ? 'ALLOW' : 'DENY'} ${String(url).slice(0, 300)}`);
    if (!allowed) return { action: 'deny' };
    // A sign-in window inside the app never finishes: Google refuses that flow
    // here, so the window would only sit on a wall page next to the browser
    // window that can actually complete it. No throwaway window - go straight
    // to the browser. The provider's Firebase handler is the window's first
    // URL, before the redirect to Google, so it is the same handoff.
    if (canBridge() && (isLoginUrl(url) || isAuthPopupUrl(url))) {
      handoff(url);
      return { action: 'deny' };
    }
    return {
      action: 'allow',
      outlivesOpener: false,
      overrideBrowserWindowOptions: {
        width: 560,
        height: 780,
        minWidth: 360,
        minHeight: 240,
        autoHideMenuBar: true,
        backgroundColor: '#12131a',
        ...(passkeyDisabled() ? { webPreferences: { preload: path.join(__dirname, 'popup-preload.js') } } : {}),
      },
    };
  });
  wc.on('did-create-window', (child) => {
    child.setMenuBarVisibility(false);
    const cc = child.webContents;
    let moved = false;
    popupLog(`created ${cc.getURL() || '(pending)'}`);

    // The provider keeps the handle and drives the window itself, so an IdP URL
    // usually arrives as a navigation (or a redirect) rather than window.open.
    // Either way the window is useless once the browser takes over, so it is
    // closed instead of left behind holding a dead page.
    const intercept = (e, u) => {
      if (!canBridge() || !(isLoginUrl(u) || isAuthPopupUrl(u))) return;
      e.preventDefault();
      if (moved) return;
      moved = true;
      handoff(u);
      setImmediate(() => {
        if (!child.isDestroyed()) child.close();
      });
    };
    cc.on('did-navigate', (_e, u) => popupLog(`navigate ${String(u).slice(0, 300)}`));
    cc.on('did-fail-load', (_e, code, desc, u) => popupLog(`fail ${code} ${desc} ${String(u).slice(0, 200)}`));
    cc.on('render-process-gone', (_e, d) => popupLog(`child gone ${d.reason}`));
    cc.on('will-navigate', intercept);
    cc.on('will-redirect', intercept);

    child.on('closed', () => popupLog('closed'));
    popupHandler(cc);
  });
}

// AI-room webviews often navigate the main frame straight to the IdP instead
// of opening a popup. Only their `persist:airoom_*` partitions are intercepted:
// account pages keep their own in-app sign-in flow.
function attachAiRoomMainHandoff(wc) {
  const intercept = (e, u) => {
    let ai = false;
    try {
      ai = airoom.isSession(wc.session);
    } catch {}
    if (!ai || !loginInBrowser() || !(isLoginUrl(u) || isAuthPopupUrl(u))) return;
    e.preventDefault();
    const fromUrl = wc.getURL();
    popupLog(`bridge ai-room nav ${String(u).slice(0, 200)} from ${String(fromUrl).slice(0, 160)}`);
    startBridgeLogin(wc.session, u, fromUrl).catch((e2) =>
      popupLog(`bridge failed ${e2.message}`)
    );
  };
  wc.on('will-navigate', intercept);
  wc.on('will-redirect', intercept);
}

app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() !== 'webview') return;
  popupHandler(wc);
  attachAiRoomMainHandoff(wc);
});

// A dead upstream socket must never surface as a crash dialog. Chromium already
// shows its own load error for the page; the app should keep running and let the
// pool refill. Anything else is a bug worth seeing, so it still logs loudly.
process.on('uncaughtException', (err) => {
  const msg = String(err && err.message ? err.message : err);
  const socketNoise = /ECONNRESET|EPIPE|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket hang up/i.test(msg);
  if (socketNoise) {
    try { console.warn('[net]', msg); } catch {}
    return;
  }
  try { console.error('[fatal]', err && err.stack ? err.stack : msg); } catch {}
  try {
    if (win && !win.isDestroyed()) {
      dialog.showMessageBox(win, { type: 'error', title: 'Muse Launcher', message: msg, detail: String(err && err.stack || '') });
    }
  } catch {}
});

// sing-box is spawned, so it cannot live inside app.asar. electron-builder unpacks
// tools/singbox into app.asar.unpacked, and __dirname still points at app.asar.
function corePathOf() {
  const exe = process.platform === 'win32' ? 'sing-box.exe' : 'sing-box';
  const direct = path.join(__dirname, 'tools', 'singbox', exe);
  if (fs.existsSync(direct)) return direct;
  if (__dirname.includes('app.asar')) {
    const unpacked = path.join(
      __dirname.replace('app.asar', 'app.asar.unpacked'),
      'tools',
      'singbox',
      exe,
    );
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return direct;
}

app.whenReady().then(() => {
  bootstrap();
  pool = new ProxyPool(path.join(app.getPath('userData'), 'proxypool.json'), {
    seedFiles: [path.join(__dirname, 'proxies.seed.txt'), path.join(app.getPath('userData'), 'proxies.txt')],
  });
  // Subscription exits live in userData so a packaged app can read/write them,
  // and the bundled binary is resolved relative to the app root.
  core = new CoreHub({
    corePath: corePathOf(),
    dataDir: path.join(app.getPath('userData'), 'core'),
    cacheFile: path.join(app.getPath('userData'), 'subs.txt'),
    log: (m) => { if (process.env.MUSE_DEBUG) console.log('[core]', m); },
  });
  // Never block startup on a 1 MB download. The first account that needs a core
  // exit waits on this promise instead, with a ceiling so an offline launch still
  // reaches the pool.
  coreReady = core.load().catch((e) => { console.warn('[core] load failed', e.message); });
  const theme = store.settings().theme;
  nativeTheme.themeSource = ['dark', 'light'].includes(theme) ? theme : 'system';
  // Site should see a plain Chrome UA, not Electron.
  app.userAgentFallback = app.userAgentFallback.replace(/\sElectron\/[\d.]+/, '').replace(/\smuse-launcher-desktop\/[\d.]+/i, '');
  registerIpc();
  // Update feed is checked after the window settles; a slow or offline GitHub
  // must never delay the first paint.
  updater = createUpdater({
    send: (channel, payload) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send(channel, payload);
      }
    },
  });
  mediaIndex = createMediaIndex(path.join(app.getPath('userData'), 'media.json'));
  mediaDl = createMediaDownloader({
    getDir: () => (store.settings().downloads || app.getPath('downloads')),
    getSession: (id) => (id ? wireDownloads(Number(id)) : null),
    resolveBlob: (id, url) => grabBlob(id, url),
    onEvent: (payload) => broadcastMedia(payload),
  });
  updater.start();
  createWindow();
  startPoolKeeper();
  app.on('activate', () => { if (!win) createWindow(); });
});

// WebRTC can hand the real address to the page even when HTTP goes through a
// proxy. Chromium's own policy switch is the correct lever, not monkeypatching
// RTCPeerConnection in a preload.
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');

app.on('before-quit', () => {
  if (keeperTimer) clearInterval(keeperTimer);
  keeperTimer = null;
  // Stop the recheck timer so a quit during a download does not schedule work.
  if (updater) updater.stop();
  for (const id of [...locals.keys()]) closeLocal(id);
  // Sign-in bridges are separate browser processes; none should outlive the app.
  for (const bridge of [...bridges.values()]) {
    try { bridge.close(); } catch {}
  }
  bridges.clear();
  // Every country core is a separate process; none of them should outlive the app.
  if (core) {
    try { core.stopAll(); } catch {}
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
