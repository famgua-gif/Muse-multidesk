const fs = require('node:fs');
const path = require('node:path');
const { maskProxy } = require('./proxy');

const EMPTY = () => ({ accounts: [], settings: { theme: 'system', downloads: '', noPasskey: true, loginInBrowser: true } });

// safeStorage is injected so this module can be tested outside Electron.
function createStore(file, safeStorage) {
  let state = EMPTY();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    state = { ...EMPTY(), ...raw, settings: { ...EMPTY().settings, ...(raw.settings || {}) } };
  } catch {}

  const persist = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state, null, 2));
  };

  const canEncrypt = () => {
    try {
      return !!safeStorage && safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  };

  const encrypt = (s) => (s && canEncrypt() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s || '');

  const decrypt = (s) => {
    if (!s) return '';
    if (!s.startsWith('enc:')) return s;
    try {
      return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64'));
    } catch {
      return '';
    }
  };

  const rawProxy = (acc) => decrypt(acc.proxyEnc || '') || acc.proxy || '';

  const view = (acc) => ({
    id: acc.id,
    name: acc.name,
    tag: acc.tag || '',
    avatar: acc.avatar || { type: 'text', value: (acc.name || '?').slice(0, 2) },
    proxy: maskProxy(rawProxy(acc)),
    hasProxy: !!rawProxy(acc),
    region: acc.region || 'direct',
    strict: acc.strict !== false,
  });

  const find = (id) => state.accounts.find((a) => a.id === Number(id));

  return {
    list: () => state.accounts.map(view),
    get: (id) => {
      const acc = find(id);
      return acc ? view(acc) : null;
    },
    rawProxy: (id) => {
      const acc = find(id);
      return acc ? rawProxy(acc) : '';
    },
    add(name, opts = {}) {
      const clean = String(name || 'Account').trim() || 'Account';
      const id = state.accounts.reduce((m, a) => Math.max(m, a.id), 0) + 1;
      const region = typeof opts.region === 'string' && opts.region ? opts.region.toLowerCase().slice(0, 8) : 'direct';
      const acc = { id, name: clean, tag: '', avatar: { type: 'text', value: clean.slice(0, 2) }, proxy: '', proxyEnc: '', region, strict: true };
      state.accounts.push(acc);
      persist();
      return view(acc);
    },
    update(id, patch) {
      const acc = find(id);
      if (!acc) return null;
      if (typeof patch.name === 'string' && patch.name.trim()) acc.name = patch.name.trim().slice(0, 40);
      if (typeof patch.tag === 'string') acc.tag = patch.tag.trim().slice(0, 40);
      if (patch.avatar && typeof patch.avatar.value === 'string') {
        acc.avatar = { type: patch.avatar.type === 'image' ? 'image' : 'text', value: patch.avatar.value };
      }
      if (typeof patch.region === 'string') acc.region = patch.region.toLowerCase().slice(0, 8) || 'direct';
      if (typeof patch.strict === 'boolean') acc.strict = patch.strict;
      if (typeof patch.proxy === 'string') {
        const p = patch.proxy.trim();
        // Credentials at rest go through DPAPI-backed safeStorage.
        if (p.includes('@')) {
          acc.proxyEnc = encrypt(p);
          acc.proxy = '';
        } else {
          acc.proxy = p;
          acc.proxyEnc = '';
        }
      }
      persist();
      return view(acc);
    },
    remove(id) {
      const i = state.accounts.findIndex((a) => a.id === Number(id));
      if (i < 0) return false;
      state.accounts.splice(i, 1);
      persist();
      return true;
    },
    settings: () => ({ ...state.settings }),
    setSettings(patch) {
      state.settings = { ...state.settings, ...patch };
      persist();
      return { ...state.settings };
    },
  };
}

module.exports = { createStore };
