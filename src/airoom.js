'use strict';
// Helpers for AI-room webview partitions (`persist:airoom_*`).
//
// AI participants sign in through the same real-browser bridge as Muse
// accounts, but they carry no launcher account id and their providers use a
// different cookie set. These helpers keep the partition detection, cookie
// filter, change fingerprint and remembered-browser prefs in one place.
const fs = require('node:fs');
const path = require('node:path');
const { NEVER } = require('./authcookies');

const DOMAINS = [
  'google.com',
  'googleusercontent.com',
  'googleapis.com',
  'gstatic.com',
  'chatgpt.com',
  'openai.com',
  'claude.ai',
  'anthropic.com',
  'deepseek.com',
];

const ORIGINS = [
  'https://accounts.google.com',
  'https://chatgpt.com',
  'https://chat.openai.com',
  'https://auth.openai.com',
  'https://claude.ai',
  'https://console.anthropic.com',
  'https://gemini.google.com',
  'https://aistudio.google.com',
  'https://chat.deepseek.com',
  'https://platform.deepseek.com',
];

function partitionKey(ses) {
  try {
    return path.basename(String((ses && ses.storagePath) || ''));
  } catch {
    return '';
  }
}

function isSession(ses) {
  return /^airoom/i.test(partitionKey(ses));
}

// The account bridge waits for a provider-named session cookie. AI providers
// do not share one naming scheme, so any non-noise cookie change counts; the
// bridge starts from a seeded real profile, so the first pull simply copies
// that browser's existing Google/provider session into the partition.
function signature(cookies) {
  const parts = [];
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || !c.name || typeof c.value !== 'string' || !c.value) continue;
    if (NEVER.test(c.name)) continue;
    const host = String(c.domain || '').replace(/^\./, '').toLowerCase();
    if (!host) continue;
    parts.push(`${host}|${c.name}|${c.value}`);
  }
  parts.sort();
  return parts.join('\n');
}

function readPrefs(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function getPref(file, key) {
  const value = readPrefs(file)[key];
  return typeof value === 'string' ? value : '';
}

function setPref(file, key, value) {
  const prefs = readPrefs(file);
  prefs[key] = String(value);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(prefs, null, 2));
  } catch {}
}

module.exports = { DOMAINS, ORIGINS, partitionKey, isSession, signature, getPref, setPref };
