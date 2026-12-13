'use strict';
// Subscription-backed exits, one core per country.
//
// localproxy.js speaks SOCKS5/SOCKS4/HTTP, so a raw vless:// / vmess:// / ss://
// link is useless to it directly. This module closes that gap: for each country
// the launcher actually needs, one sing-box process holds that country's configs
// as outbounds and exposes a single local SOCKS5 port. Flipping between configs
// happens at runtime through the Clash API, so failover costs one HTTP PUT instead
// of a process restart.
//
// One core per country, not one global core: the selector is process-wide, so a
// shared core would make two accounts in different countries fight over the same
// exit. Per-country cores stay static and independent.
//
// Nothing here guesses. A country only reports an exit after probe.traceExit has
// read the country back out of Cloudflare through the live tunnel, so a success
// means the tunnel carried a real TLS request and the exit really is where it
// claims to be.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const { parseSub } = require('./subparse');
const { traceExit } = require('./probe');

const DEFAULT_SOURCES = [
  'https://raw.githubusercontent.com/histeenn/VLESS-PO-GRIBI/main/deploy/sub.txt',
];

const CACHE_TTL_MS = 6 * 3600 * 1000;
const VERIFIED_TTL_MS = 30 * 60 * 1000;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function httpCall(port, method, p, body, timeout = 4000) {
  return new Promise((resolve) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: p,
        timeout,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': payload.length }
          : {},
      },
      (res) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { d += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: d }));
      },
    );
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    req.on('error', (e) => resolve({ status: 0, body: String(e.message) }));
    if (payload) req.write(payload);
    req.end();
  });
}

function waitPort(port, timeout = 15000) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve) => {
    const attempt = () => {
      const s = net.connect({ host: '127.0.0.1', port });
      s.on('error', () => { s.destroy(); retry(); });
      s.once('connect', () => { s.destroy(); resolve(true); });
    };
    const retry = () => {
      if (Date.now() > deadline) return resolve(false);
      setTimeout(attempt, 120);
    };
    attempt();
  });
}

// `sing-box check` fails on the first outbound it refuses and names its index.
// Public subscriptions carry configs the core rejects (unknown cipher, bad uTLS
// fingerprint, unsupported flow); rather than trusting every field we let the core
// list them, drop exactly those, and retry. Bounded so a broken feed cannot spin.
function validate(corePath, cfgFile) {
  try {
    const r = spawnSync(corePath, ['check', '-c', cfgFile], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    if (r.status === 0) return { ok: true };
    const msg = `${r.stderr || ''}${r.stdout || ''}`.trim();
    const m = msg.match(/outbound\[(\d+)\]/);
    return { ok: false, bad: m ? Number(m[1]) - 1 : -1, msg: msg.split('\n').filter(Boolean).pop() || '' };
  } catch (e) {
    return { ok: false, bad: -1, msg: e.message };
  }
}

function buildConfig(outs, socksPort, apiPort) {
  return {
    log: { level: 'warn', timestamp: true },
    inbounds: [{ type: 'socks', tag: 'in', listen: '127.0.0.1', listen_port: socksPort }],
    outbounds: [
      {
        type: 'selector',
        tag: 'pick',
        outbounds: ['DIRECT'].concat(outs.map((o) => o.tag)),
        default: 'DIRECT',
        interrupt_exist_connections: true,
      },
    ].concat(outs, [{ type: 'direct', tag: 'DIRECT' }]),
    route: { rules: [], final: 'pick' },
    experimental: {
      clash_api: { external_controller: `127.0.0.1:${apiPort}`, default_mode: 'rule' },
    },
  };
}

class CountryCore {
  constructor(cc, entries, opts) {
    this.cc = cc;
    this.entries = entries.slice();
    this.corePath = opts.corePath;
    this.dataDir = opts.dataDir;
    this.log = opts.log || (() => {});
    this.proc = null;
    this.socksPort = 0;
    this.apiPort = 0;
    this.current = 'DIRECT';
    this.verified = null;
    this.cursor = 0;
    // Tags whose TCP endpoint timed out. A dead server stays dead for the rest of
    // the session; re-probing it every open only burns five seconds per click.
    this.dead = new Set();
  }

  get up() {
    if (!this.socksPort) return { type: 'direct', label: 'direct' };
    return { type: 'socks5', host: '127.0.0.1', port: this.socksPort, user: '', pass: '', label: 'core' };
  }

  get upUrl() {
    return this.socksPort ? `socks5://127.0.0.1:${this.socksPort}` : null;
  }

  get running() {
    return Boolean(this.proc && this.socksPort);
  }

  get tags() {
    return this.entries.map((e) => e.out.tag);
  }

  async start() {
    if (this.running) return true;
    if (!this.corePath || !fs.existsSync(this.corePath)) {
      this.log(`core[${this.cc}]: missing ${this.corePath || '(no path)'}`);
      return false;
    }
    if (!this.entries.length) return false;

    this.socksPort = await freePort();
    this.apiPort = await freePort();
    const cfgFile = path.join(this.dataDir, `core-${this.cc.toLowerCase()}.json`);
    await fsp.mkdir(this.dataDir, { recursive: true });

    let dropped = 0;
    for (let round = 0; round < 60; round += 1) {
      const cfg = buildConfig(this.entries.map((e) => e.out), this.socksPort, this.apiPort);
      await fsp.writeFile(cfgFile, JSON.stringify(cfg), 'utf8');
      const v = validate(this.corePath, cfgFile);
      if (v.ok) break;
      if (v.bad < 0 || v.bad >= this.entries.length) {
        this.log(`core[${this.cc}]: check failed without index: ${v.msg}`);
        break;
      }
      const [gone] = this.entries.splice(v.bad, 1);
      if (gone) {
        dropped += 1;
        this.log(`core[${this.cc}]: dropped ${gone.out.tag} (${v.msg})`);
      }
      if (!this.entries.length) break;
    }
    if (dropped) this.log(`core[${this.cc}]: ${dropped} unusable configs dropped, ${this.entries.length} left`);
    if (!this.entries.length) return false;

    const tag = `core[${this.cc}]`;
    const child = spawn(this.corePath, ['run', '-c', cfgFile], {
      cwd: path.dirname(this.corePath),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = child;
    let lastErr = '';
    child.stdout.on('data', (d) => { if (process.env.MUSE_DEBUG) this.log(`${tag}: ${String(d).trim()}`); });
    child.stderr.on('data', (d) => {
      lastErr = String(d).trim();
      if (process.env.MUSE_DEBUG) this.log(`${tag}!: ${lastErr}`);
    });
    const dead = (why) => {
      this.log(`${tag}: stopped ${why}${lastErr ? ` (${lastErr.split('\n').pop()})` : ''}`);
      this.proc = null;
      this.socksPort = 0;
      this.verified = null;
    };
    child.on('exit', (code) => dead(`exit ${code}`));
    child.on('error', (e) => dead(`spawn ${e.message}`));

    if (!(await waitPort(this.socksPort, 15000))) {
      this.log(`${tag}: socks port never opened`);
      this.stop();
      return false;
    }
    this.log(`${tag}: up socks=${this.socksPort} api=${this.apiPort} (${this.entries.length} configs)`);
    return true;
  }

  async select(tag) {
    if (!this.running || !tag) return false;
    if (tag === this.current) return true;
    const r = await httpCall(this.apiPort, 'PUT', '/proxies/pick', { name: tag });
    if (r.status === 204 || r.status === 200) {
      this.current = tag;
      return true;
    }
    return false;
  }

  async check(timeout = 9000) {
    if (!this.running) return null;
    return traceExit(this.up, timeout);
  }

  /**
   * Walk the country's configs until an exit that answers from `this.cc` is found.
   * `keep` pins the working config in the selector. Returns { tag, ip, cc, ms } or null.
   */
  async verify(opts = {}) {
    if (!(await this.start())) return null;
    const fresh = this.verified && Date.now() - this.verified.at < VERIFIED_TTL_MS;
    if (fresh && opts.reuse !== false) {
      const again = await this.check(opts.timeout || 9000);
      if (again && again.cc === this.cc) {
        this.verified = { tag: this.current, ip: again.ip, ms: again.ms, at: Date.now() };
        return { tag: this.current, ...again };
      }
      this.verified = null;
    }
    const tries = Math.max(1, Math.min(opts.tries || 8, this.entries.length));
    const timeout = opts.timeout || 7000;
    const n = this.entries.length;

    // Order: untried-alive entries first (round-robin from the cursor), then the
    // ones that already timed out. A dead endpoint is only retried when there is
    // nothing left, so one bad night in a country does not block every later open.
    const order = [];
    for (let i = 0; i < n; i += 1) order.push((this.cursor + i) % n);
    const alive = order.filter((idx) => !this.dead.has(this.entries[idx].out.tag));
    const known = order.filter((idx) => this.dead.has(this.entries[idx].out.tag));
    const queue = alive.concat(known);

    for (let i = 0; i < Math.min(tries, queue.length); i += 1) {
      if (opts.deadline && Date.now() > opts.deadline) break;
      const idx = queue[i];
      const tag = this.entries[idx].out.tag;
      if (!(await this.select(tag))) continue;
      const r = await this.check(timeout);
      if (r && r.cc === this.cc) {
        this.cursor = (idx + 1) % n;
        this.verified = { tag, ip: r.ip, ms: r.ms, at: Date.now() };
        this.log(`core[${this.cc}]: verified ${r.ip} via ${tag} (${r.ms}ms)`);
        return { tag, ...r };
      }
      // Nothing came back at all: the endpoint is unreachable, remember it. A
      // wrong-country answer still means the tunnel works, so it is not dead.
      if (!r) this.dead.add(tag);
    }
    this.log(
      `core[${this.cc}]: no config answered from ${this.cc} after ${Math.min(tries, queue.length)} tries ` +
        `(${this.dead.size}/${n} known dead)`,
    );
    return null;
  }

  status() {
    return {
      cc: this.cc,
      running: this.running,
      socksPort: this.socksPort,
      apiPort: this.apiPort,
      current: this.current,
      configs: this.entries.length,
      dead: this.dead.size,
      verified: this.verified
        ? { tag: this.verified.tag, ip: this.verified.ip, ms: this.verified.ms, age: Date.now() - this.verified.at }
        : null,
    };
  }

  stop() {
    if (!this.proc) return;
    try { this.proc.kill(); } catch { /* already gone */ }
    this.proc = null;
    this.socksPort = 0;
    this.current = 'DIRECT';
    this.verified = null;
  }
}

class CoreHub {
  constructor(opts = {}) {
    this.corePath = opts.corePath || null;
    this.dataDir = opts.dataDir || path.join(os.tmpdir(), 'muse-core');
    this.cacheFile = opts.cacheFile || path.join(os.tmpdir(), 'muse-sub-cache.txt');
    this.sources = opts.sources || DEFAULT_SOURCES;
    this.limitPerCC = opts.limitPerCC || 80;
    this.log = opts.log || (() => {});
    this.byCC = new Map();
    this.cores = new Map();
    this.loadedAt = 0;
    this.stats = null;
  }

  get ready() {
    return this.byCC.size > 0;
  }

  async fetchSubs(force = false) {
    if (!force && this.cacheFile) {
      try {
        const st = await fsp.stat(this.cacheFile);
        if (Date.now() - st.mtimeMs < CACHE_TTL_MS) {
          const txt = await fsp.readFile(this.cacheFile, 'utf8');
          if (txt.length > 1000) return txt;
        }
      } catch { /* no cache yet */ }
    }
    let best = '';
    for (const src of this.sources) {
      try {
        const r = await fetch(src, { headers: { 'user-agent': 'muse-launcher' } });
        if (!r.ok) continue;
        const t = await r.text();
        if (t.length > best.length) best = t;
      } catch { /* next source */ }
    }
    if (!best) {
      try { return await fsp.readFile(this.cacheFile, 'utf8'); } catch { return ''; }
    }
    try {
      await fsp.mkdir(path.dirname(this.cacheFile), { recursive: true });
      await fsp.writeFile(this.cacheFile, best, 'utf8');
    } catch { /* cache is a nicety */ }
    return best;
  }

  async load(force = false) {
    const body = await this.fetchSubs(force);
    const { byCC, stats } = parseSub(body, { limitPerCC: this.limitPerCC });
    byCC.delete('??');
    this.byCC = byCC;
    this.stats = stats;
    this.loadedAt = Date.now();
    this.log(`sub: ${stats.kept} configs across ${byCC.size} countries`);
    return { stats, countries: this.countries() };
  }

  countries() {
    return [...this.byCC.keys()].sort();
  }

  count(cc) {
    const l = this.byCC.get(String(cc || '').toUpperCase());
    return l ? l.length : 0;
  }

  core(cc) {
    const key = String(cc || '').toUpperCase();
    const list = this.byCC.get(key);
    if (!list || !list.length) return null;
    let c = this.cores.get(key);
    if (!c) {
      c = new CountryCore(key, list, { corePath: this.corePath, dataDir: this.dataDir, log: this.log });
      this.cores.set(key, c);
    }
    return c;
  }

  // Start (or reuse) the country core and return its socks5 URL, or null.
  async exitUrl(cc) {
    const c = this.core(cc);
    if (!c) return null;
    if (!(await c.start())) return null;
    return c.upUrl;
  }

  // Verified exit descriptor: { tag, ip, cc, ms, url } or null.
  async verify(cc, opts = {}) {
    const c = this.core(cc);
    if (!c) return null;
    const r = await c.verify(opts);
    if (!r) return null;
    return { ...r, url: c.upUrl };
  }

  status() {
    return {
      ready: this.ready,
      configs: this.stats ? this.stats.kept : 0,
      countries: this.byCC.size,
      loadedAt: this.loadedAt,
      perCC: Object.fromEntries([...this.byCC].map(([k, v]) => [k, v.length])),
      cores: [...this.cores.values()].map((c) => c.status()),
    };
  }

  stop(cc) {
    const c = this.cores.get(String(cc || '').toUpperCase());
    if (c) c.stop();
  }

  stopAll() {
    for (const c of this.cores.values()) c.stop();
    this.cores.clear();
  }
}

module.exports = { CoreHub, CountryCore, buildConfig, DEFAULT_SOURCES };
