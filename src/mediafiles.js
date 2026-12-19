'use strict';

const path = require('node:path');

const DISP_STAR = /filename\*=UTF-8''([^;]+)/i;
const DISP_PLAIN = /filename="?([^";]+)"?/i;
const HAS_EXT = /\.[a-z0-9]{2,5}$/i;

function sanitizeName(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim();
  if (s.startsWith('.')) s = '_' + s.slice(1);
  if (s.length > 96) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 6 ? s.slice(dot) : '';
    s = s.slice(0, 96 - ext.length) + ext;
  }
  return s;
}

function cleanMime(raw) {
  return String(raw || '').split(';')[0].trim().toLowerCase();
}

function extForMime(mime) {
  const t = cleanMime(mime);
  if (t === 'image/jpeg' || t === 'image/jpg') return 'jpg';
  if (t === 'image/png') return 'png';
  if (t === 'image/webp') return 'webp';
  if (t === 'image/gif') return 'gif';
  if (t === 'image/avif') return 'avif';
  if (t === 'image/heic') return 'heic';
  if (t === 'video/mp4') return 'mp4';
  if (t === 'video/webm') return 'webm';
  if (t === 'video/quicktime') return 'mov';
  if (t === 'video/x-matroska') return 'mkv';
  if (t === 'video/3gpp') return '3gp';
  return t.startsWith('video/') ? 'mp4' : 'jpg';
}

function mimeFromUrl(url) {
  let name = '';
  try {
    name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
  } catch {
    return '';
  }
  const low = name.toLowerCase();
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.png')) return 'image/png';
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.gif')) return 'image/gif';
  if (low.endsWith('.avif')) return 'image/avif';
  if (low.endsWith('.heic')) return 'image/heic';
  if (low.endsWith('.mp4') || low.endsWith('.m4v')) return 'video/mp4';
  if (low.endsWith('.webm')) return 'video/webm';
  if (low.endsWith('.mov')) return 'video/quicktime';
  if (low.endsWith('.mkv')) return 'video/x-matroska';
  return '';
}

function nameFromUrl(url) {
  try {
    const p = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    return p && p.length < 96 && HAS_EXT.test(p) ? p : '';
  } catch {
    return '';
  }
}

function decodeDispName(value) {
  try {
    return decodeURIComponent(String(value || '').trim());
  } catch {
    return String(value || '').trim();
  }
}

function nameFromDisposition(cd) {
  if (!cd) return '';
  const star = DISP_STAR.exec(cd);
  if (star) return decodeDispName(star[1]);
  const plain = DISP_PLAIN.exec(cd);
  if (plain) return decodeDispName(plain[1]);
  return '';
}

function displayName(raw, mime) {
  let s = sanitizeName(raw);
  if (!s) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
    s = `muse-${stamp}`;
  }
  if (!HAS_EXT.test(s)) s += '.' + extForMime(mime);
  return s;
}

function uniquePath(file) {
  if (!fsExists(file)) return file;
  const ext = path.extname(file);
  const base = file.slice(0, -ext.length || undefined);
  for (let i = 1; i < 999; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!fsExists(candidate)) return candidate;
  }
  return file;
}

function fsExists(file) {
  try {
    return require('node:fs').existsSync(file);
  } catch {
    return false;
  }
}

// data:<mime>[;base64],<payload>
function parseDataUrl(url) {
  const m = /^data:([^,]*),([\s\S]*)$/i.exec(String(url || ''));
  if (!m) return null;
  const meta = m[1] || '';
  const isBase64 = /;base64/i.test(meta);
  const mime = cleanMime(meta.replace(/;base64/i, '')) || 'application/octet-stream';
  let buffer;
  try {
    buffer = isBase64 ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8');
  } catch {
    buffer = Buffer.from(m[2], 'base64');
  }
  return { mime, buffer };
}

module.exports = {
  sanitizeName,
  cleanMime,
  extForMime,
  mimeFromUrl,
  nameFromUrl,
  nameFromDisposition,
  displayName,
  uniquePath,
  parseDataUrl,
};
