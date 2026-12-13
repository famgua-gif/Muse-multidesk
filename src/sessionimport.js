'use strict';
// Move a harvested browser session into one muse partition.
//
// Two halves, because Electron keeps them in different places:
//   cookies      -> session.cookies.set(), persisted by Chromium per partition
//   localStorage -> cannot be written from main; gets seeded by the per-account
//                   preload script on the first navigation to that origin
//
// Snapshots live one file per account so account A and account B can carry
// different Google identities without stomping on each other.

const fs = require('node:fs');
const path = require('node:path');

const dirOf = (userData) => path.join(userData, 'synced');
const fileOf = (userData, id) => path.join(dirOf(userData), `acc_${Number(id)}.json`);

function load(userData, id) {
  try {
    const raw = fs.readFileSync(fileOf(userData, id), 'utf8');
    const snap = JSON.parse(raw);
    if (!snap || !Array.isArray(snap.cookies)) return null;
    return snap;
  } catch {
    return null;
  }
}

function save(userData, id, snap) {
  fs.mkdirSync(dirOf(userData), { recursive: true });
  const tmp = `${fileOf(userData, id)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snap, null, 2));
  fs.renameSync(tmp, fileOf(userData, id));
  return fileOf(userData, id);
}

function remove(userData, id) {
  try {
    fs.rmSync(fileOf(userData, id), { force: true });
    return true;
  } catch {
    return false;
  }
}

// Snapshots are small and only metadata matters to the UI, so hand the renderer
// a shape without every cookie value in it.
function summary(snap) {
  if (!snap) return null;
  const byDomain = new Map();
  for (const c of snap.cookies || []) {
    const d = String(c.domain || '').replace(/^\./, '');
    byDomain.set(d, (byDomain.get(d) || 0) + 1);
  }
  return {
    browser: snap.browser || null,
    browserName: snap.browserName || null,
    profile: snap.profile || null,
    harvestedAt: snap.harvestedAt || null,
    userAgent: snap.userAgent || null,
    cookies: (snap.cookies || []).length,
    domains: [...byDomain].map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count),
    origins: Object.keys(snap.storage || {}),
  };
}

// Cookies that Chromium refuses (bad prefix, already expired, host-only mismatch)
// must not sink the whole import - they are counted and reported instead.
async function importCookies(ses, cookies) {
  let set = 0;
  const failed = [];
  for (const c of cookies || []) {
    try {
      await ses.cookies.set(c);
      set++;
    } catch (e) {
      failed.push({ name: c.name, domain: c.domain, error: e.message });
    }
  }
  return { set, failed: failed.length, errors: failed.slice(0, 10) };
}

// Full handoff. Returns a report the UI can show, never throws on a single bad
// cookie.
async function apply(userData, id, ses, snap) {
  const report = {
    ok: false,
    cookies: { set: 0, failed: 0, errors: [] },
    storage: { origins: [] },
    snapshot: null,
  };
  if (!snap) {
    report.error = 'Belum ada sesi browser yang tersimpan untuk akun ini.';
    return report;
  }
  report.cookies = await importCookies(ses, snap.cookies);
  report.storage.origins = Object.keys(snap.storage || {});
  save(userData, id, snap);
  report.snapshot = summary(snap);
  report.ok = report.cookies.set > 0 || report.storage.origins.length > 0;
  if (!report.ok) report.error = 'Tidak ada cookie atau storage yang bisa dipakai dari sesi itu.';
  return report;
}

// The preload only needs the localStorage half.
function storageOf(snap) {
  return (snap && snap.storage) || null;
}

module.exports = { load, save, remove, summary, apply, importCookies, storageOf, fileOf };
