'use strict';
// Sign-in bridge.
//
// Google refuses its own sign-in flow inside an embedded browser ("this browser
// or app may not be secure") and no page-side patch gets a chance to run, so the
// only shape that works is a real installed browser. But a real browser starts
// empty, and the OAuth callback has to land on the same muse account the app is
// holding - otherwise the integration attaches to the wrong account.
//
// So: launch the installed browser headed on its own throwaway profile, push the
// account's cookies into it over DevTools, let the user sign in there, then pull
// the cookie jar back. The user's own browser profile is never touched.
const fsp = require('node:fs/promises');

const {
  detectBrowsers,
  launchBrowser,
  devtools,
  killTree,
  toElectronCookie,
  DEFAULT_DOMAINS,
  DEFAULT_ORIGINS,
} = require('./browsersync');

const SAMESITE_OUT = { no_restriction: 'None', lax: 'Lax', strict: 'Strict' };

function toCdpCookie(c) {
  if (!c || !c.name || typeof c.value !== 'string') return null;
  const name = String(c.name);
  const out = {
    name,
    value: c.value,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  if (c.expirationDate) out.expires = Math.floor(Number(c.expirationDate));
  const ss = SAMESITE_OUT[String(c.sameSite || '').toLowerCase()];
  if (ss) out.sameSite = ss;
  // __Host- cookies refuse a Domain attribute; they can only be set against a
  // URL with path=/ and Secure.
  if (/^__Host-/i.test(name)) {
    const host = String(c.domain || '').replace(/^\./, '');
    if (!host) return null;
    out.url = `https://${host}${out.path}`;
    delete out.domain;
    out.path = '/';
    out.secure = true;
  } else {
    out.domain = String(c.domain || '');
    if (!out.domain) return null;
  }
  return out;
}

const domainWanted = (host, domains) =>
  domains.some((d) => host === d || host.endsWith('.' + d));

async function open({ browserId, profileDir, url, cookies = [], domains = DEFAULT_DOMAINS }) {
  const found = detectBrowsers();
  const target = browserId ? found.find((b) => b.id === browserId) : found[0];
  if (!target) throw new Error('no installed Chromium browser to sign in with');

  await fsp.mkdir(profileDir, { recursive: true });
  const started = await launchBrowser(target.exe, profileDir, { headless: false });
  const client = await devtools(started.wsUrl);

  let dead = false;
  started.child.on('exit', () => {
    dead = true;
  });
  started.child.on('error', () => {
    dead = true;
  });

  const close = () => {
    if (dead) return;
    dead = true;
    try {
      client.close();
    } catch {}
    killTree(started.child);
  };

  if (cookies.length) {
    const payload = cookies.map(toCdpCookie).filter(Boolean);
    if (payload.length) {
      try {
        await client.send('Storage.setCookies', { cookies: payload });
      } catch {
        /* the profile is usable without them; the callback just needs a login */
      }
    }
  }

  try {
    await client.send('Target.createTarget', { url });
  } catch {
    await client.send('Target.createTarget', { url: 'about:blank' });
  }

  return {
    browser: target.id,
    browserName: target.name,
    isClosed: () => dead,
    close,
    async snapshot() {
      const res = await client.send('Storage.getCookies');
      const raw = res.cookies || [];
      const cookies = raw
        .filter((c) => domainWanted(String(c.domain || ''), domains))
        .map(toElectronCookie)
        .filter(Boolean);
      const storage = {};
      for (const origin of DEFAULT_ORIGINS) {
        try {
          const items = await client.send('Storage.getDOMStorageItems', {
            storageId: { origin, isLocalStorage: true },
          });
          const entries = {};
          for (const pair of items.entries || []) {
            if (Array.isArray(pair) && pair.length === 2) entries[pair[0]] = pair[1];
          }
          if (Object.keys(entries).length) storage[origin] = entries;
        } catch {}
      }
      return {
        browser: target.id,
        browserName: target.name,
        profile: 'bridge',
        harvestedAt: new Date().toISOString(),
        cookies,
        storage,
      };
    },
  };
}

module.exports = { open, toCdpCookie };
