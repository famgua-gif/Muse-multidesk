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

  // An account created before regions existed has no `region` key at all. It is
  // not a user decision, it is a gap: opening it leaves from the real IP while
  // the UI says nothing. Same for an account whose region was never touched and
  // that has no manual proxy. Both are reported as needing an exit.
  const regionTouched = (acc) => acc.regionPicked === true;

  const needsExit = (acc) => {
    if (rawProxy(acc)) return false;
    // The user already decided how this account leaves. Respect it, including
    // 'direct': an account that is already signed in is fine on the real
    // connection. Only an account nobody ever chose anything for is filled in.
    if (regionTouched(acc)) return false;
    // No region at all, or 'direct' that nobody picked, means the field is a
    // gap rather than a decision.
    return !acc.region || acc.region === 'direct';
  };

  const view = (acc) => ({
    id: acc.id,
    name: acc.name,
    tag: acc.tag || '',
    avatar: acc.avatar || { type: 'text', value: (acc.name || '?').slice(0, 2) },
    proxy: maskProxy(rawProxy(acc)),
    hasProxy: !!rawProxy(acc),
    region: acc.region || 'direct',
    // True when the user made this choice by hand (a country or no proxy at all).
    // The UI uses it to tell "you chose this" apart from "the exit failed".
    regionPicked: acc.regionPicked === true,
    needsExit: needsExit(acc),
    strict: acc.strict !== false,
    // Browser the user picked for the sign-in bridge: `<browserId>|<profile>`.
    // Empty means "ask at the next Connect".
    loginBrowser: acc.loginBrowser || '',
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
      const acc = {
        id,
        name: clean,
        tag: '',
        avatar: { type: 'text', value: clean.slice(0, 2) },
        proxy: '',
        proxyEnc: '',
        region,
        // A country the user asked for is a decision, including 'direct'. An
        // auto-picked country stays replaceable if it measures dead later.
        regionPicked: opts.picked === true,
        strict: true,
        loginBrowser: '',
      };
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
      if (typeof patch.region === 'string') {
        acc.region = patch.region.toLowerCase().slice(0, 8) || 'direct';
        // Explicit choice: stop auto-filling this account later.
        acc.regionPicked = true;
      }
      if (typeof patch.strict === 'boolean') acc.strict = patch.strict;
      if (typeof patch.loginBrowser === 'string') {
        // Empty clears the memory so the next Connect asks again.
        acc.loginBrowser = patch.loginBrowser.trim().slice(0, 80);
      }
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
    // Fill in an exit for accounts that never had one, and replace a country that
    // is measured dead. `pick` is passed in so the store stays free of region
    // policy; `isBad(cc)` marks countries that cannot serve an exit right now.
    fillMissingRegions(pick, isBad) {
      const bad = typeof isBad === 'function' ? isBad : () => false;
      const done = [];
      for (const acc of state.accounts) {
        if (!needsExit(acc) && !(acc.region && !regionTouched(acc) && bad(acc.region))) continue;
        if (rawProxy(acc)) continue;
        let cc = null;
        try {
          cc = pick(acc) || null;
        } catch {
          cc = null;
        }
        if (!cc || cc === acc.region) continue;
        acc.region = String(cc).toLowerCase().slice(0, 8);
        acc.regionPicked = false;
        done.push({ id: acc.id, cc: acc.region });
      }
      if (done.length) persist();
      return done;
    },
    assignRegion(id, cc) {
      const acc = find(id);
      if (!acc) return null;
      acc.region = String(cc || '').toLowerCase().slice(0, 8) || 'direct';
      acc.regionPicked = false;
      persist();
      return view(acc);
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
