'use strict';
// Which cookie actually means "this account has a session".
//
// The bridge used to treat *any* changed cookie on a provider domain as
// "the user finished". Every provider page drops a dozen analytics and consent
// cookies the moment it loads, so the pull fired twelve seconds after launch,
// long before anyone typed a password - and imported a jar with no session in
// it. These are the names the providers actually mint on a successful login,
// taken from a real signed-in jar.
//
// Keep this list explicit. A new name only joins it after it has been observed
// loading on a fresh, signed-out profile (i.e. proven to be noise) or after it
// has been proven to carry the session.

const AUTH_COOKIES = {
  'muse.ai': [
    'hatch_sess',            // primary session token
    'hatch_gw',              // gateway credential
    'hatch_vml',
    'hatch_native_auth_device',
    '__Host-hatch_one_tap',  // host-only, never carries a Domain attribute
  ],
  'elevenlabs.io': [
    '__sec__token',          // primary auth token
    'sequelSessionId',       // server-side session pointer
    '__sec__cid',
    'sequelUserId',
    '__session',
  ],
};

// Cookies that must never qualify, even if a provider names one the same as an
// entry above on a different host.
const NEVER = /^(__cf_bm|_ga|_ga_.*|_gid|_gcl_au|_fbp|_twpid|_ttp|_tt_enable_cookie|_uetsid|_uetvid|_rdt_uuid|GCLB|CookieConsent|wcs_bt|datr|dpr|theme|layout_state|wd|__stripe_mid|__stripe_sid|_GRECAPTCHA|OTZ|NID|__Host-GAPS)$/i;

const hostOf = (c) => String((c && c.domain) || '').replace(/^\./, '').toLowerCase();

const domainWanted = (host, domains) =>
  domains.some((d) => host === d || host.endsWith('.' + d));

/**
 * True only for a cookie that carries a provider session.
 *
 * @param {{name?:string, value?:string, domain?:string}} c
 * @returns {boolean}
 */
function isAuthCookie(c) {
  if (!c || !c.name) return false;
  const name = String(c.name);
  if (!name || NEVER.test(name)) return false;
  // An empty value is a deletion, not a login.
  if (typeof c.value !== 'string' || !c.value) return false;
  const host = hostOf(c);
  if (!host) return false;
  for (const [domain, names] of Object.entries(AUTH_COOKIES)) {
    if (!domainWanted(host, [domain])) continue;
    if (names.includes(name)) return true;
    // `__sec_` has been seen with both one and two underscores depending on
    // which elevenlabs surface minted it.
    if (domain === 'elevenlabs.io' && /^__sec_(token|cid|session)$/i.test(name)) return true;
  }
  return false;
}

/**
 * Stable fingerprint of the session-carrying cookies in a jar.
 *
 * Two jars with the same auth cookies produce the same string, so a poller can
 * tell "nothing changed" from "a new session landed" without diffing names.
 *
 * @param {Array<object>} cookies
 * @returns {string} empty when the jar carries no session at all
 */
function signature(cookies) {
  const parts = [];
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!isAuthCookie(c)) continue;
    parts.push(`${hostOf(c)}|${c.name}|${c.value}`);
  }
  parts.sort();
  return parts.join('\n');
}

/** Names in a jar that count as a session, for logging. */
function namesOf(cookies) {
  const out = [];
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (isAuthCookie(c)) out.push(c.name);
  }
  return out;
}

module.exports = { isAuthCookie, signature, namesOf, AUTH_COOKIES, NEVER };
