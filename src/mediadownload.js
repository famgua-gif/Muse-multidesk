'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const files = require('./mediafiles');

const MAX_BYTES = 1536 * 1024 * 1024; // 1.5 GB ceiling per media item
const REFERER = 'https://muse.ai/';

function defaultDir() {
  return path.join(process.env.USERPROFILE || process.env.HOME || '.', 'Downloads');
}

// Single-worker download queue. One media item at a time keeps account sessions
// and memory flat; every event carries enough context for the renderer to paint
// a row without keeping its own map of queued ids.
function createMediaDownloader({ getDir, getSession, resolveBlob, onEvent, maxBytes } = {}) {
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : MAX_BYTES;
  const dirOf = () => path.join(String(getDir ? getDir() : '') || defaultDir(), 'Muse');
  const emit = (payload) => {
    try {
      if (onEvent) onEvent(payload);
    } catch {}
  };

  const queue = [];
  let seq = 0;
  let running = false;
  let current = null;

  const normItem = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const url = String(raw.url || '').trim();
    if (!/^(https?:|blob:|data:)/i.test(url)) return null;
    return {
      id: ++seq,
      url,
      kind: raw.kind === 'video' ? 'video' : 'image',
      name: String(raw.name || '').trim().slice(0, 120),
      accountId: Number(raw.accountId) || null,
    };
  };

  async function downloadHttp(item, ses) {
    if (!ses || typeof ses.fetch !== 'function') throw new Error('Sesi akun tidak tersedia.');
    const res = await ses.fetch(item.url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      headers: {
        Referer: REFERER,
        Accept: '*/*',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0) || 0;
    if (total && total > limit) throw new Error('Media terlalu besar.');
    const mime = files.cleanMime(res.headers.get('content-type') || '') || files.mimeFromUrl(item.url);
    const cd = res.headers.get('content-disposition') || '';
    const rawName = files.nameFromDisposition(cd) || item.name || files.nameFromUrl(item.url) || '';
    const finalName = files.displayName(rawName, mime);
    const dir = dirOf();
    fs.mkdirSync(dir, { recursive: true });
    const dest = files.uniquePath(path.join(dir, finalName));
    const tmp = dest + '.part';

    let received = 0;
    let lastEmit = 0;
    const report = (extra) => {
      const now = Date.now();
      if (!extra && now - lastEmit < 160) return;
      lastEmit = now;
      emit({ phase: 'download', id: item.id, url: item.url, accountId: item.accountId, name: path.basename(dest), received, total, ...extra });
    };

    const out = fs.createWriteStream(tmp);
    try {
      const body = res.body;
      if (!body) throw new Error('Respons kosong.');
      const counter = new (require('node:stream').Transform)({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          if (received > limit) return cb(new Error('Media terlalu besar.'));
          report();
          cb(null, chunk);
        },
      });
      const src = typeof body.getReader === 'function' ? Readable.fromWeb(body) : Readable.from(body);
      await pipeline(src, counter, out);
      fs.renameSync(tmp, dest);
    } catch (e) {
      try {
        out.destroy();
      } catch {}
      try {
        fs.unlinkSync(tmp);
      } catch {}
      throw e;
    }
    return { path: dest, name: path.basename(dest), bytes: received, mime };
  }

  async function downloadData(item) {
    const parsed = files.parseDataUrl(item.url);
    if (!parsed) throw new Error('Data media tidak valid.');
    if (parsed.buffer.length > limit) throw new Error('Media terlalu besar.');
    const rawName = item.name || '';
    const finalName = files.displayName(rawName, parsed.mime);
    const dir = dirOf();
    fs.mkdirSync(dir, { recursive: true });
    const dest = files.uniquePath(path.join(dir, finalName));
    fs.writeFileSync(dest, parsed.buffer);
    return { path: dest, name: path.basename(dest), bytes: parsed.buffer.length, mime: parsed.mime };
  }

  async function downloadBlob(item) {
    if (typeof resolveBlob !== 'function') throw new Error('Pengambil blob tidak tersedia.');
    const got = await resolveBlob(item.accountId, item.url);
    if (!got || !got.ok) throw new Error((got && got.error) || 'Gagal membaca blob media.');
    const buf = Buffer.from(String(got.data || ''), 'base64');
    if (!buf.length) throw new Error('Blob kosong.');
    if (buf.length > limit) throw new Error('Media terlalu besar.');
    const mime = files.cleanMime(got.type || '') || files.mimeFromUrl(item.url) || (item.kind === 'video' ? 'video/mp4' : 'image/jpeg');
    const finalName = files.displayName(item.name || '', mime);
    const dir = dirOf();
    fs.mkdirSync(dir, { recursive: true });
    const dest = files.uniquePath(path.join(dir, finalName));
    fs.writeFileSync(dest, buf);
    return { path: dest, name: path.basename(dest), bytes: buf.length, mime };
  }

  async function processItem(item) {
    emit({ phase: 'download', id: item.id, url: item.url, accountId: item.accountId, name: item.name, status: 'start', received: 0, total: 0 });
    let out;
    if (/^data:/i.test(item.url)) out = await downloadData(item);
    else if (/^blob:/i.test(item.url)) out = await downloadBlob(item);
    else {
      const ses = getSession ? getSession(item.accountId) : null;
      out = await downloadHttp(item, ses);
    }
    emit({
      phase: 'download',
      id: item.id,
      url: item.url,
      accountId: item.accountId,
      status: 'done',
      received: out.bytes,
      total: out.bytes,
      name: out.name,
      path: out.path,
    });
    return out;
  }

  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const item = queue.shift();
      current = item;
      try {
        await processItem(item);
      } catch (e) {
        emit({
          phase: 'download',
          id: item.id,
          url: item.url,
          accountId: item.accountId,
          name: item.name,
          status: 'error',
          received: 0,
          total: 0,
          error: String(e && e.message ? e.message : e).slice(0, 200),
        });
      }
      current = null;
    }
    running = false;
  }

  const enqueue = (items) => {
    const list = Array.isArray(items) ? items : [items];
    const added = [];
    for (const raw of list) {
      const item = normItem(raw);
      if (!item) continue;
      queue.push(item);
      added.push(item.id);
    }
    if (added.length) pump().catch(() => {});
    return { queued: added.length, ids: added, pending: queue.length };
  };

  return {
    enqueue,
    dir: dirOf,
    status: () => ({ pending: queue.length, running: !!current, current: current ? { id: current.id, name: current.name, accountId: current.accountId } : null }),
  };
}

module.exports = { createMediaDownloader, MAX_BYTES };
