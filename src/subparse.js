'use strict';
// Parse share-link configs (vless / ss / vmess) into sing-box outbounds.
// Everything here is pure: no I/O, no network. Callers decide what to keep.

const b64 = (s) => {
  const t = String(s).trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = t.length % 4 ? '='.repeat(4 - (t.length % 4)) : '';
  return Buffer.from(t + pad, 'base64').toString('utf8');
};

// Real ISO 3166-1 alpha-2 set. The fragment text is free-form and Russian, so a
// bare two-letter token is usually a word ("VL", "TY", "GG"), not a country.
// Only tokens in this set are trusted as a fallback when there is no flag emoji.
const ISO2 = new Set(
  ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
    + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM '
    + 'FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT '
    + 'JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN '
    + 'MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PR PS PT PW '
    + 'PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM '
    + 'TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' '),
);

const FLAG_RE = /([\u{1F1E6}-\u{1F1FF}]{2})/u;
const flagToCC = (ch) => {
  const a = ch.codePointAt(0) - 0x1f1e6;
  const b = ch.codePointAt(2) - 0x1f1e6;
  if (a < 0 || a > 25 || b < 0 || b > 25) return null;
  return String.fromCharCode(65 + a) + String.fromCharCode(65 + b);
};

// Country comes from the fragment: flag emoji first (authoritative), then a
// two-letter token that is a real ISO code. Returns uppercase ISO2 or '??'.
function countryOf(name) {
  if (!name) return '??';
  const dec = (() => {
    try { return decodeURIComponent(name); } catch { return name; }
  })();
  const f = dec.match(FLAG_RE);
  if (f) {
    const cc = flagToCC(f[1]);
    if (cc) return cc;
  }
  const tokens = dec.match(/\b[A-Za-z]{2}\b/g) || [];
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const up = tokens[i].toUpperCase();
    if (ISO2.has(up)) return up;
  }
  return '??';
}

const qs = (s) => {
  const o = {};
  if (!s) return o;
  for (const part of s.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i);
    const v = i < 0 ? '' : part.slice(i + 1);
    try { o[decodeURIComponent(k)] = decodeURIComponent(v); } catch { o[k] = v; }
  }
  return o;
};

const num = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 && n < 65536 ? n : d;
};

// sing-box accepts a fixed set of AEAD ciphers. Published links freely use
// aliases ("chacha20-poly1305") that sing-box rejects by name, and one rejected
// outbound aborts the entire process, so normalise known aliases and drop the rest.
const SS_OK = new Set([
  'none',
  'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm',
  'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
]);
const SS_ALIAS = new Map([
  ['chacha20-poly1305', 'chacha20-ietf-poly1305'],
  ['chacha20', 'chacha20-ietf-poly1305'],
  ['xchacha20-poly1305', 'xchacha20-ietf-poly1305'],
  ['aead_aes_128_gcm', 'aes-128-gcm'],
  ['aead_aes_256_gcm', 'aes-256-gcm'],
  ['aes128gcm', 'aes-128-gcm'],
  ['aes256gcm', 'aes-256-gcm'],
]);
function ssMethod(m) {
  const s = String(m || '').toLowerCase().trim();
  const a = SS_ALIAS.get(s) || s;
  return SS_OK.has(a) ? a : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// sing-box has a fixed fingerprint list; links carry values it rejects ("unsafe").
const FP_OK = new Set(['chrome', 'firefox', 'edge', 'safari', '360', 'qq', 'ios', 'android', 'random', 'randomized']);
const fp = (v) => {
  const s = String(v || '').toLowerCase().trim();
  return FP_OK.has(s) ? s : 'chrome';
};

function buildTransport(q) {
  const type = (q.type || q.net || 'tcp').toLowerCase();
  const host = q.host || q.obfsParam || '';
  if (type === 'ws') {
    const t = { type: 'ws', path: q.path || '/' };
    const h = {};
    if (host) h.Host = host;
    if (Object.keys(h).length) t.headers = h;
    return t;
  }
  if (type === 'grpc') return { type: 'grpc', service_name: q.serviceName || q.path || '' };
  if (type === 'http' || type === 'h2') {
    const t = { type: 'http', path: q.path || '/' };
    if (host) t.host = host.split(',').map((s) => s.trim()).filter(Boolean);
    return t;
  }
  if (type === 'httpupgrade') {
    const t = { type: 'httpupgrade', path: q.path || '/' };
    if (host) t.host = host;
    return t;
  }
  return null;
}

function tlsOf(q, fallbackSni) {
  const sec = (q.security || q.tls || '').toLowerCase();
  const sni = q.sni || q.peer || q.host || fallbackSni || '';
  const alpn = (q.alpn || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (sec === 'reality') {
    if (!q.pbk) return null;
    const tls = {
      enabled: true,
      server_name: sni || undefined,
      // sing-box refuses a reality outbound without a uTLS fingerprint, and a lot
      // of published links omit fp. chrome is the safe default the servers expect.
      utls: { enabled: true, fingerprint: fp(q.fp) },
      reality: { enabled: true, public_key: q.pbk, short_id: q.sid || '' },
    };
    return tls;
  }
  if (sec === 'tls' || sec === 'xtls') {
    const tls = { enabled: true, server_name: sni || undefined };
    if (q.fp) tls.utls = { enabled: true, fingerprint: fp(q.fp) };
    if (q.allowInsecure === '1' || q.insecure === '1') tls.insecure = true;
    if (alpn.length) tls.alpn = alpn;
    return tls;
  }
  return null;
}

function parseVless(u, tag) {
  // vless://uuid@host:port?params#name
  const body = u.slice('vless://'.length);
  const at = body.lastIndexOf('@');
  if (at < 0) return null;
  const uuid = body.slice(0, at);
  const rest = body.slice(at + 1);
  const hash = rest.indexOf('#');
  const beforeHash = hash < 0 ? rest : rest.slice(0, hash);
  const qm = beforeHash.indexOf('?');
  const hostPort = qm < 0 ? beforeHash : beforeHash.slice(0, qm);
  const q = qs(qm < 0 ? '' : beforeHash.slice(qm + 1));
  const c = hostPort.lastIndexOf(':');
  if (c < 0) return null;
  const server = hostPort.slice(0, c).replace(/^\[|\]$/g, '');
  const port = num(hostPort.slice(c + 1), 0);
  if (!server || !port || !uuid) return null;
  const out = { type: 'vless', tag, server, server_port: port, uuid };
  // Only the one flow sing-box implements; links also publish suffixes it rejects.
  if (q.flow === 'xtls-rprx-vision') out.flow = q.flow;
  const tls = tlsOf(q, null);
  if (tls) out.tls = tls;
  const tr = buildTransport(q);
  if (tr) out.transport = tr;
  return out;
}

function parseSs(u, tag) {
  // SIP002: ss://b64(method:password)@host:port#name
  // legacy: ss://b64(method:password@host:port)#name
  const body = u.slice('ss://'.length);
  const hash = body.indexOf('#');
  const beforeHash = hash < 0 ? body : body.slice(0, hash);
  let creds = null;
  let hostPort = null;
  const at = beforeHash.lastIndexOf('@');
  if (at >= 0) {
    creds = beforeHash.slice(0, at);
    hostPort = beforeHash.slice(at + 1);
    if (creds.includes(':')) {
      try { creds = decodeURIComponent(creds); } catch { /* raw */ }
    } else {
      creds = b64(creds);
    }
  } else {
    const dec = b64(beforeHash);
    const c = dec.lastIndexOf('@');
    if (c < 0) return null;
    creds = dec.slice(0, c);
    hostPort = dec.slice(c + 1);
  }
  const qm = hostPort.indexOf('?');
  if (qm >= 0) hostPort = hostPort.slice(0, qm);
  const ci = creds.indexOf(':');
  if (ci < 0) return null;
  const rawMethod = creds.slice(0, ci).trim();
  const password = creds.slice(ci + 1);
  const c = hostPort.lastIndexOf(':');
  if (c < 0) return null;
  const server = hostPort.slice(0, c).replace(/^\[|\]$/g, '');
  const port = num(hostPort.slice(c + 1), 0);
  const method = ssMethod(rawMethod);
  if (!server || !port || !method) return null;
  return { type: 'shadowsocks', tag, server, server_port: port, method, password };
}

function parseVmess(u, tag) {
  // vmess://b64(json)
  const dec = b64(u.slice('vmess://'.length));
  let j;
  try { j = JSON.parse(dec); } catch { return null; }
  const server = String(j.add || '').trim();
  const port = num(j.port, 0);
  const uuid = String(j.id || '').trim();
  if (!server || !port || !uuid) return null;
  const out = {
    type: 'vmess',
    tag,
    server,
    server_port: port,
    uuid,
    alter_id: num(j.aid, 0) || 0,
    security: (j.scy || j.security || 'auto').toLowerCase(),
  };
  const net = String(j.net || 'tcp').toLowerCase();
  const q = {
    type: net,
    path: j.path || '/',
    host: j.host || '',
    serviceName: j.path || '',
  };
  const tr = buildTransport(q);
  if (tr) out.transport = tr;
  const tlsMode = String(j.tls || '').toLowerCase();
  if (tlsMode === 'tls' || tlsMode === 'reality') {
    const t = { enabled: true, server_name: j.sni || j.host || server };
    if (j.fp) t.utls = { enabled: true, fingerprint: fp(j.fp) };
    if (j.alpn) t.alpn = String(j.alpn).split(',').map((s) => s.trim()).filter(Boolean);
    out.tls = t;
  }
  return out;
}

// One line -> { out, cc, scheme } or null.
function parseLine(line) {
  const u = String(line || '').trim();
  if (!u || u.startsWith('#') || u.startsWith('//')) return null;
  const scheme = (u.match(/^([a-z0-9]+):\/\//i) || [])[1];
  if (!scheme) return null;
  let name = '';
  const h = u.indexOf('#');
  if (h >= 0) {
    try { name = decodeURIComponent(u.slice(h + 1)); } catch { name = u.slice(h + 1); }
  }
  const cc = countryOf(name || u);
  const tag = `c_${cc}_${hash(u).toString(36)}`;
  let out = null;
  try {
    if (scheme === 'vless') out = parseVless(u, tag);
    else if (scheme === 'ss') out = parseSs(u, tag);
    else if (scheme === 'vmess') out = parseVmess(u, tag);
    else return null;
  } catch {
    return null;
  }
  if (!out) return null;
  return { out, cc, scheme, name };
}

function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Parse a whole subscription body. Dedupes by server:port+identity.
function parseSub(text, opts = {}) {
  const limitPerCC = opts.limitPerCC || 120;
  const onlyCC = opts.onlyCC ? new Set([].concat(opts.onlyCC).map((c) => c.toUpperCase())) : null;
  const seen = new Set();
  const byCC = new Map();
  const stats = { lines: 0, kept: 0, dropped: 0, cc: {} };
  for (const line of String(text || '').split(/\r?\n/)) {
    stats.lines += 1;
    const r = parseLine(line);
    if (!r) { stats.dropped += 1; continue; }
    if (onlyCC && !onlyCC.has(r.cc)) continue;
    const key = `${r.out.type}|${r.out.server}|${r.out.server_port}|${r.out.uuid || r.out.password || ''}`;
    if (seen.has(key)) { stats.dropped += 1; continue; }
    seen.add(key);
    const list = byCC.get(r.cc) || [];
    if (list.length >= limitPerCC) continue;
    list.push(r);
    byCC.set(r.cc, list);
    stats.kept += 1;
  }
  for (const [cc, list] of byCC) stats.cc[cc] = list.length;
  return { byCC, stats };
}

module.exports = { parseLine, parseSub, countryOf, flagToCC };
