'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MAX_PER_ACCOUNT = 150;
const SCHEMES = /^(https?:|blob:|data:)/i;

function cleanItem(o) {
  if (!o || typeof o !== 'object') return null;
  const url = String(o.url || '').trim();
  if (!url || !SCHEMES.test(url)) return null;
  if (/^data:image\/svg/i.test(url)) return null;
  const kind = o.kind === 'video' ? 'video' : 'image';
  const name = String(o.name || '').trim().slice(0, 120);
  const w = Number.isFinite(Number(o.w)) ? Math.max(0, Math.round(Number(o.w))) : 0;
  const h = Number.isFinite(Number(o.h)) ? Math.max(0, Math.round(Number(o.h))) : 0;
  return { url, kind, name, w, h };
}

// Per-account media index, persisted next to accounts.json. Desktop counterpart
// of the Android MediaIndex: union on every scan so older finds survive page
// scrolls and hidden-account scans.
function createMediaIndex(file) {
  let data = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) data = raw;
  } catch {}

  const persist = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  };

  const list = (accountId) => {
    const arr = data[String(Number(accountId))];
    return Array.isArray(arr) ? arr : [];
  };

  const merge = (accountId, found) => {
    const key = String(Number(accountId));
    if (!Number.isFinite(Number(accountId)) || !Array.isArray(found) || !found.length) {
      return { added: 0, total: list(accountId).length };
    }
    let current = list(accountId).slice();
    const seen = new Set(current.map((o) => o && o.url));
    const now = Date.now();
    let added = 0;
    for (const raw of found) {
      const item = cleanItem(raw);
      if (!item || seen.has(item.url)) continue;
      seen.add(item.url);
      current.push({ ...item, t: now });
      added++;
    }
    if (current.length > MAX_PER_ACCOUNT) current = current.slice(-MAX_PER_ACCOUNT);
    if (added) {
      data[key] = current;
      persist();
    } else if (!data[key]) {
      data[key] = current;
    }
    return { added, total: current.length };
  };

  const clear = (accountId) => {
    if (accountId === undefined || accountId === null || accountId === '') {
      data = {};
      persist();
      return;
    }
    const key = String(Number(accountId));
    if (data[key]) {
      delete data[key];
      persist();
    }
  };

  const total = () => Object.keys(data).reduce((sum, key) => sum + list(key).length, 0);

  const summary = () => {
    const out = {};
    for (const key of Object.keys(data)) out[key] = list(key).length;
    return out;
  };

  return { list, merge, clear, total, summary };
}

module.exports = { createMediaIndex, cleanItem, MAX_PER_ACCOUNT };
