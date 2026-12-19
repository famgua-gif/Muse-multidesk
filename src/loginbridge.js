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
const path = require('node:path');

const {
  detectBrowsers,
  launchBrowser,
  devtools,
  killTree,
  stageProfile,
  toElectronCookie,
  DEFAULT_DOMAINS,
  DEFAULT_ORIGINS,
} = require('./browsersync');
const { ShadowReader } = require('./shadowcopy');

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

async function open({ browserId, profileDir, url, cookies = [], domains = DEFAULT_DOMAINS, origins = DEFAULT_ORIGINS, seed = null }) {
  const found = detectBrowsers();
  const target = browserId ? found.find((b) => b.id === browserId) : found[0];
  if (!target) throw new Error('no installed Chromium browser to sign in with');

  await fsp.mkdir(profileDir, { recursive: true });

  // Cold start on a real profile.
  //
  // A hand-rolled bridge profile is empty, and empty is a fingerprint: no
  // history, no extensions, no Google cookies, nothing that says "a person uses
  // this browser". Google answers that profile with its own wall, so the login
  // never gets far enough to refresh a stale provider token. Harvested cookies
  // do not fix it either - they land, and a dead session still bounces.
  //
  // Copying the real profile in first gives the window the history and the
  // identity cookies it would have had anyway.
  //
  // Rebuilt on every launch, not only on the first one. The folder is a scratch
  // copy: the durable record of a session is the harvested jar, so nothing here
  // is worth keeping. A bridge folder that survives a failed sign-in keeps the
  // leftovers of that failure - a rejected provider token, a consent flag, the
  // half-written preferences of a window that was closed mid-redirect - and the
  // provider starts answering that folder with the wall even though the same
  // cookies work fine in a clean one. Any bridge for this account is already
  // closed by the caller, so there is no live window to pull out from under.
  let seeded = false;
  if (seed) {
    try {
      await fsp.rm(profileDir, { recursive: true, force: true });
    } catch {}
    const shadows = new ShadowReader();
    try {
      await fsp.mkdir(profileDir, { recursive: true });
      await stageProfile({
        userData: seed.userData,
        profile: seed.profile,
        dest: profileDir,
        shadows,
      });
      seeded = true;
    } catch {
      // A locked or half-copied profile is not fatal - the bridge still works,
      // it just starts cold like it used to.
    } finally {
      shadows.dispose();
    }
  }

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

  // Open the page BEFORE injecting, then attach to it.
  //
  // `Storage.setCookies` on the browser-level connection is accepted and then
  // quietly dropped for a profile that has no page yet - no error, no cookies.
  // The provider therefore saw a visitor with no session, redirected to its own
  // sign-in page, and that page asked Google, which is the "couldn't sign you
  // in" wall. Pushing the same cookies through a `Network` session attached to
  // the real page is what actually writes them.
  let targetId = null;
  let sessionId = null;
  try {
    const created = await client.send('Target.createTarget', { url });
    targetId = created.targetId;
  } catch {
    const created = await client.send('Target.createTarget', { url: 'about:blank' });
    targetId = created.targetId;
  }
  if (targetId) {
    try {
      const attached = await client.send('Target.attachToTarget', { targetId, flatten: true });
      sessionId = attached.sessionId || null;
      if (sessionId) await client.send('Network.enable', {}, sessionId);
    } catch {}
  }

  let injected = 0;
  if (cookies.length) {
    const payload = cookies.map(toCdpCookie).filter(Boolean);
    if (payload.length) {
      // Count only the names we actually pushed. A seeded profile already has
      // a jar of its own, so the raw readback total says nothing about whether
      // the injection landed.
      const wanted = new Set(payload.map((c) => `${c.domain || ''}|${c.name}`));
      const countOf = (list) =>
        (list || []).filter((c) => wanted.has(`${c.domain || ''}|${c.name}`)).length;
      if (sessionId) {
        try {
          await client.send('Network.setCookies', { cookies: payload }, sessionId);
          // Read back: an injection that reports success but wrote nothing is
          // the bug this whole path exists to stop repeating.
          const back = await client.send('Network.getCookies', {}, sessionId);
          injected = countOf(back.cookies);
        } catch {}
      }
      if (!injected) {
        try {
          await client.send('Storage.setCookies', { cookies: payload });
          const back = await client.send('Storage.getCookies');
          injected = countOf(back.cookies);
        } catch {}
      }
    }
  }

  const pageUrl = async () => {
    if (!sessionId) return '';
    try {
      const r = await client.send(
        'Runtime.evaluate',
        { expression: 'location.href', returnByValue: true },
        sessionId
      );
      return String(r.result?.value || '');
    } catch {
      return '';
    }
  };

  return {
    browser: target.id,
    browserName: target.name,
    injected,
    requested: cookies.length,
    seeded,
    startedAt: Date.now(),
    isClosed: () => dead,
    close,
    url: pageUrl,
    async snapshot() {
      let raw = [];
      if (sessionId) {
        try {
          const res = await client.send('Network.getCookies', {}, sessionId);
          raw = res.cookies || [];
        } catch {}
      }
      if (!raw.length) {
        const res = await client.send('Storage.getCookies');
        raw = res.cookies || [];
      }
      const jar = raw
        .filter((c) => domainWanted(String(c.domain || ''), domains))
        .map(toElectronCookie)
        .filter(Boolean);
      const storage = {};
      for (const origin of origins) {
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
        cookies: jar,
        storage,
      };
    },
  };
}

module.exports = { open, toCdpCookie };
