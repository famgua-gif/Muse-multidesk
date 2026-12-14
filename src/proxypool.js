'use strict';
// Country proxy pool. Pulls free lists that are already filtered by country,
// drops the dead ones, confirms the real exit country through the proxy itself,
// and hands the survivors to the local proxy as rotating upstreams.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const http = require('node:http');
const { dial } = require('./localproxy');
const { traceExit } = require('./probe');

const TTL_MS = 40 * 60 * 1000; // a free proxy rarely outlives this, but a good one beats one retry cycle
const MAX_VERIFY = 26; // trace has no quota, so the old 14 was leaving hits on the floor
const VERIFY_GAP = 120;

function fetchText(url, timeout = 9000) {
  return new Promise((resolve) => {
    const lib = url.startsWith('https:') ? https : http;
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    try {
      const req = lib.get(
        url,
        { headers: { 'user-agent': 'Mozilla/5.0', accept: '*/*' }, timeout },
        (res) => {
          if (res.statusCode >= 400) {
            res.resume();
            return done('');
          }
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (body += d));
          res.on('end', () => done(body));
        },
      );
      req.on('timeout', () => {
        req.destroy();
        done('');
      });
      req.on('error', () => done(''));
    } catch {
      done('');
    }
  });
}

const reHostPort = /(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})/;

function scrapeHostPorts(text) {
  const out = [];
  for (const line of String(text).split(/[\r\n]+/)) {
    const m = reHostPort.exec(line);
    if (m) out.push(`${m[1]}:${m[2]}`);
  }
  return out;
}

const SOURCES = [
  {
    name: 'proxyscrape',
    async list(cc) {
      const url =
        'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies' +
        `&country=${cc.toLowerCase()}&protocol=http,socks5&proxy_format=ipport&format=text`;
      return scrapeHostPorts(await fetchText(url));
    },
  },
  {
    name: 'geonode',
    async list(cc) {
      const url =
        'https://proxylist.geonode.com/api/proxy-list?limit=200&page=1' +
        `&sort_by=lastChecked&sort_type=desc&country=${cc}&protocols=http%2Csocks5`;
      const text = await fetchText(url);
      try {
        const j = JSON.parse(text);
        return (j.data || []).map((d) => `${d.ip}:${d.port}`);
      } catch {
        return [];
      }
    },
  },
  {
    name: 'proxifly',
    async list(cc) {
      const url = `https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/countries/${cc}/data.txt`;
      return scrapeHostPorts(await fetchText(url));
    },
  },
  {
    // Whole-world list with the country baked into each line, so one fetch
    // covers every country at once. Depth here is what makes a country usable.
    name: 'monosans',
    async list(cc) {
      const text = await fetchText(
        'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies_geolocation/all.txt',
      );
      const want = String(cc).toUpperCase();
      const out = [];
      for (const line of String(text).split(/[\r\n]+/)) {
        if (!line.includes(want)) continue;
        const m = reHostPort.exec(line);
        if (m && /"country"\s*:\s*"?[A-Z]{2}/.test(line) && new RegExp(`"country"\\s*:\\s*"?${want}"?`).test(line)) {
          out.push(`${m[1]}:${m[2]}`);
        }
      }
      return out;
    },
  },
  {
    name: 'proxy-list.download',
    async list(cc) {
      const [socks, httpList] = await Promise.all([
        fetchText(`https://www.proxy-list.download/api/v1/get?type=socks5&country=${cc}`),
        fetchText(`https://www.proxy-list.download/api/v1/get?type=http&country=${cc}`),
      ]);
      return [...scrapeHostPorts(socks), ...scrapeHostPorts(httpList)];
    },
  },
  {
    name: 'proxy-list.download-socks4',
    async list(cc) {
      return scrapeHostPorts(await fetchText(`https://www.proxy-list.download/api/v1/get?type=socks4&country=${cc}`));
    },
  },
];

function tcpAlive(host, port, timeout = 2500) {
  return new Promise((resolve) => {
    const sock = require('node:net').connect({ host, port });
    const done = (ok) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeout, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function httpGetVia(up, host, pathname, timeout = 9000) {
  return new Promise((resolve) => {
    let sock;
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      try {
        sock && sock.destroy();
      } catch {}
      resolve(v);
    };
    const timer = setTimeout(() => done(''), timeout);
    dial(up, host, 80)
      .then((s) => {
        sock = s;
        s.setTimeout(timeout, () => done(''));
        let body = '';
        s.on('data', (c) => (body += c.toString('latin1')));
        s.on('end', () => {
          clearTimeout(timer);
          done(body);
        });
        s.on('error', () => done(''));
        s.write(
          `GET ${pathname} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: curl/8\r\nAccept: application/json\r\nConnection: close\r\n\r\n`,
        );
      })
      .catch(() => {
        clearTimeout(timer);
        done('');
      });
  });
}

function jsonBody(raw) {
  const i = String(raw).indexOf('\r\n\r\n');
  if (i < 0) return null;
  try {
    return JSON.parse(String(raw).slice(i + 4).trim());
  } catch {
    return null;
  }
}

// Confirms protocol + exit country in one shot. Trace first (no quota, one
// request per protocol); ip-api only as a backstop when trace is unreachable.
async function inspect(hp, cc) {
  const [host, portStr] = hp.split(':');
  const port = Number(portStr);
  for (const type of ['socks5', 'http']) {
    const up = { type, host, port, label: `${type}://${host}:${port}` };
    const started = Date.now();
    const t = await traceExit(up, 8000);
    if (t) {
      return {
        hp,
        proto: type,
        ip: t.ip,
        cc: t.cc,
        ms: Date.now() - started,
        match: t.cc === String(cc).toUpperCase(),
      };
    }
    const raw = await httpGetVia(up, 'ip-api.com', '/json/?fields=status,countryCode,query', 7000);
    const j = jsonBody(raw);
    if (j && j.status === 'success' && j.countryCode) {
      return {
        hp,
        proto: type,
        ip: j.query,
        cc: j.countryCode.toUpperCase(),
        ms: Date.now() - started,
        match: j.countryCode.toUpperCase() === String(cc).toUpperCase(),
      };
    }
  }
  return null;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        out[i] = await fn(items[i], i);
      } catch {
        out[i] = null;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ProxyPool {
  constructor(file, opts = {}) {
    this.file = file;
    this.seedFiles = (opts.seedFiles || []).filter(Boolean);
    this.seeds = {}; // CC -> [{ hp, proto }]
    this.data = { cc: {}, updated: 0 }; // cc -> { at, entries: [] }
    this.cursor = new Map();
    this.load();
    this.loadSeeds();
  }

  // Seed lines: `CC host:port [socks5|socks4|http]`, `#` starts a comment.
  // These are checked before anything scraped, because they are the ones that
  // are supposed to still be there tomorrow.
  loadSeeds() {
    this.seeds = {};
    for (const file of this.seedFiles) {
      let text = '';
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const rawLine of text.split(/[\r\n]+/)) {
        const line = rawLine.replace(/#.*$/, '').trim();
        if (!line) continue;
        const parts = line.split(/\s+/);
        if (parts.length < 2) continue;
        const cc = parts[0].toUpperCase();
        if (!/^[A-Z]{2}$/.test(cc)) continue;
        const m = reHostPort.exec(parts[1]);
        if (!m) continue;
        const proto = /^(socks5|socks4|http)$/i.test(parts[2] || '') ? parts[2].toLowerCase() : 'socks5';
        (this.seeds[cc] = this.seeds[cc] || []).push({ hp: `${m[1]}:${m[2]}`, proto });
      }
    }
  }

  seedsFor(cc) {
    return this.seeds[String(cc).toUpperCase()] || [];
  }

  seedSummary() {
    return Object.fromEntries(Object.entries(this.seeds).map(([cc, list]) => [cc, list.length]));
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object' && raw.cc) this.data = raw;
    } catch {}
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch {}
  }

  entries(cc) {
    const bucket = this.data.cc[String(cc).toUpperCase()];
    return bucket && Array.isArray(bucket.entries) ? bucket.entries : [];
  }

  fresh(cc) {
    const bucket = this.data.cc[String(cc).toUpperCase()];
    return !!bucket && Date.now() - bucket.at < TTL_MS;
  }

  status() {
    const out = {};
    for (const [cc, bucket] of Object.entries(this.data.cc)) {
      out[cc] = {
        count: (bucket.entries || []).filter((e) => e && e.cc === cc).length,
        at: bucket.at,
        ageMs: Date.now() - bucket.at,
        fresh: Date.now() - bucket.at < TTL_MS,
        stale: !!bucket.stale,
        lastTry: bucket.lastTry || null,
      };
    }
    return out;
  }

  // Rotating pick: latency-sorted with a moving cursor so one slow node does
  // not sink every request.
  pick(cc) {
    const list = this.entries(cc).filter((e) => e && e.cc === String(cc).toUpperCase());
    if (!list.length) return null;
    list.sort((a, b) => a.ms - b.ms);
    const i = (this.cursor.get(cc) || 0) % list.length;
    this.cursor.set(cc, i + 1);
    const e = list[i];
    return { type: e.proto, host: e.hp.split(':')[0], port: Number(e.hp.split(':')[1]), label: `${e.proto}://${e.hp}`, cc: e.cc };
  }

  async refresh(cc, opts = {}) {
    const country = String(cc).toUpperCase();
    const progress = opts.onProgress || (() => {});
    // Re-read seeds every pass so editing proxies.txt takes effect without a restart.
    this.loadSeeds();
    progress({ phase: 'fetch', country, seeds: this.seedsFor(country).length });

    const lists = await Promise.allSettled(SOURCES.map((s) => s.list(country)));
    const seen = new Set();
    const candidates = [];

    // Seeds first: they are the only candidates with a reason to still be alive.
    for (const s of this.seedsFor(country)) {
      if (seen.has(s.hp)) continue;
      seen.add(s.hp);
      candidates.push(s.hp);
    }
    const seedCount = candidates.length;

    lists.forEach((r) => {
      if (r.status !== 'fulfilled') return;
      for (const hp of r.value) if (!seen.has(hp)) {
        seen.add(hp);
        candidates.push(hp);
      }
    });
    progress({ phase: 'fetched', country, candidates: candidates.length, seeds: seedCount });
    if (!candidates.length) return this.keep(country, { candidates: 0, alive: 0 }, progress);

    // Cheap liveness gate first, so the expensive check only sees real sockets.
    const alive = [];
    await mapLimit(candidates.slice(0, 700), 60, async (hp, i) => {
      const [h, p] = hp.split(':');
      if (await tcpAlive(h, Number(p), 2200)) alive[i] = hp;
    });
    const aliveList = alive.filter(Boolean);
    progress({ phase: 'alive', country, alive: aliveList.length, seeds: seedCount });

    const verified = [];
    const budget = Math.min(aliveList.length, opts.verify || MAX_VERIFY);
    const workers = 6;
    let cursor = 0;
    await Promise.all(
      new Array(Math.min(workers, budget)).fill(0).map(async () => {
        for (;;) {
          const i = cursor++;
          if (i >= budget) return;
          const r = await inspect(aliveList[i], country);
          if (r && r.match) verified.push(r);
          progress({ phase: 'verify', country, done: verified.length, seen: i + 1, total: budget });
          await sleep(VERIFY_GAP);
        }
      }),
    );

    const entries = verified
      .sort((a, b) => a.ms - b.ms)
      .map((v) => ({ hp: v.hp, proto: v.proto, ms: v.ms, cc: v.cc, ip: v.ip, at: Date.now() }));

    // Anything that survived from the old bucket and still answers keeps its
    // place; a refresh that finds two new exits must not delete five old ones.
    if (!entries.length) {
      return this.keep(country, { candidates: candidates.length, alive: aliveList.length }, progress);
    }

    const byHp = new Map(entries.map((e) => [e.hp, e]));
    for (const e of this.entries(country)) {
      if (e && e.cc === country && !byHp.has(e.hp)) byHp.set(e.hp, e);
    }
    const merged = [...byHp.values()].sort((a, b) => a.ms - b.ms);

    this.data.cc[country] = { at: Date.now(), entries: merged };
    this.save();
    return {
      country,
      candidates: candidates.length,
      alive: aliveList.length,
      verified: entries.length,
      kept: merged.length - entries.length,
      entries: merged,
    };
  }

  // An exit that the tunnel could not carry anything through is not an exit.
  // Removing it here means the next pick does not serve another dead socket.
  markDead(cc, hp) {
    const country = String(cc).toUpperCase();
    const bucket = this.data.cc[country];
    if (!bucket || !Array.isArray(bucket.entries)) return 0;
    const before = bucket.entries.length;
    bucket.entries = bucket.entries.filter((e) => e && e.hp !== hp);
    if (bucket.entries.length !== before) {
      bucket.at = Date.now();
      this.save();
    }
    return bucket.entries.length;
  }

  // A refresh that finds nothing is usually the network or a rate limit, not
  // proof the old exits died. Keep them and mark stale so the UI can say so.
  keep(country, info, progress) {
    const prev = this.entries(country);
    this.data.cc[country] = {
      at: prev.length ? Date.now() : Date.now(),
      entries: prev,
      stale: prev.length > 0,
      lastTry: { candidates: info.candidates || 0, alive: info.alive || 0, at: Date.now() },
    };
    this.save();
    if (progress) progress({ phase: 'empty', country, kept: prev.length });
    return {
      country,
      candidates: info.candidates || 0,
      alive: info.alive || 0,
      verified: 0,
      kept: prev.length,
      entries: prev,
    };
  }
}

module.exports = { ProxyPool, TTL_MS };
