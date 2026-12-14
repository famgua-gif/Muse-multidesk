'use strict';
// Region presets. The exit IP alone is not enough: a browser claiming Germany
// while reporting Asia/Jakarta and "en-US,en" is a stronger signal than the IP
// itself. Every field here is applied together by applyRegion() in main.js.
//
// `signup: true` marks the countries the random picker may hand to a new
// account. The real bottleneck is not which country muse accepts, it is which
// country has free exits deep enough to actually hold a live proxy - so thin
// pools (JP, CH) are marked but scored lower by the picker when nothing is
// verified yet.
const REGIONS = {
  direct: {
    id: 'direct',
    cc: '',
    label: 'Tanpa proxy · IP sendiri',
    locale: 'en-US',
    languages: ['en-US', 'en'],
    acceptLanguage: 'en-US,en;q=0.9',
    timezone: 'auto',
  },
  de: {
    id: 'de',
    cc: 'DE',
    label: 'Jerman · DE',
    locale: 'de-DE',
    languages: ['de-DE', 'de', 'en-US', 'en'],
    acceptLanguage: 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7',
    timezone: 'Europe/Berlin',
    signup: true,
  },
  ca: {
    id: 'ca',
    cc: 'CA',
    label: 'Kanada · CA',
    locale: 'en-CA',
    languages: ['en-CA', 'en', 'fr-CA'],
    acceptLanguage: 'en-CA,en;q=0.9,fr-CA;q=0.8',
    timezone: 'America/Toronto',
    signup: true,
    // Measured 2026-12: pool holds a handful of CA entries and one of them
    // answers, but the core has 50 configs and none of them leave from CA. A new
    // account born here mostly fails to open, so it is de-prioritised.
    unstable: true,
  },
  au: {
    id: 'au',
    cc: 'AU',
    label: 'Australia · AU',
    locale: 'en-AU',
    languages: ['en-AU', 'en'],
    acceptLanguage: 'en-AU,en;q=0.9',
    timezone: 'Australia/Sydney',
    signup: true,
    thin: true,
    // Same measurement as CA: 4 AU configs, none answered, and the AU pool is
    // thin. Kept selectable, not recommended.
    unstable: true,
  },
  gb: {
    id: 'gb',
    cc: 'GB',
    label: 'Inggris · GB',
    locale: 'en-GB',
    languages: ['en-GB', 'en'],
    acceptLanguage: 'en-GB,en;q=0.9',
    timezone: 'Europe/London',
    signup: true,
  },
  us: {
    id: 'us',
    cc: 'US',
    label: 'Amerika · US',
    locale: 'en-US',
    languages: ['en-US', 'en'],
    acceptLanguage: 'en-US,en;q=0.9',
    timezone: 'America/New_York',
    signup: true,
  },
  nl: {
    id: 'nl',
    cc: 'NL',
    label: 'Belanda · NL',
    locale: 'nl-NL',
    languages: ['nl-NL', 'nl', 'en-US', 'en'],
    acceptLanguage: 'nl-NL,nl;q=0.9,en-US;q=0.8,en;q=0.7',
    timezone: 'Europe/Amsterdam',
    signup: true,
  },
  fr: {
    id: 'fr',
    cc: 'FR',
    label: 'Prancis · FR',
    locale: 'fr-FR',
    languages: ['fr-FR', 'fr', 'en-US', 'en'],
    acceptLanguage: 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
    timezone: 'Europe/Paris',
    signup: true,
  },
  se: {
    id: 'se',
    cc: 'SE',
    label: 'Swedia · SE',
    locale: 'sv-SE',
    languages: ['sv-SE', 'sv', 'en-US', 'en'],
    acceptLanguage: 'sv-SE,sv;q=0.9,en-US;q=0.8,en;q=0.7',
    timezone: 'Europe/Stockholm',
    signup: true,
    thin: true,
  },
  ch: {
    id: 'ch',
    cc: 'CH',
    label: 'Swiss · CH',
    locale: 'de-CH',
    languages: ['de-CH', 'de', 'fr-CH', 'en-US', 'en'],
    acceptLanguage: 'de-CH,de;q=0.9,fr-CH;q=0.8,en;q=0.7',
    timezone: 'Europe/Zurich',
    signup: true,
    thin: true,
  },
  jp: {
    id: 'jp',
    cc: 'JP',
    label: 'Jepang · JP',
    locale: 'ja-JP',
    languages: ['ja-JP', 'ja', 'en-US', 'en'],
    acceptLanguage: 'ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7',
    timezone: 'Asia/Tokyo',
    signup: true,
    thin: true,
  },
  sg: {
    id: 'sg',
    cc: 'SG',
    label: 'Singapura · SG',
    locale: 'en-SG',
    languages: ['en-SG', 'en', 'zh-Hans-SG'],
    acceptLanguage: 'en-SG,en;q=0.9,zh-Hans-SG;q=0.8',
    timezone: 'Asia/Singapore',
    signup: true,
  },
  id: {
    id: 'id',
    cc: 'ID',
    label: 'Indonesia · ID',
    locale: 'id-ID',
    languages: ['id-ID', 'id', 'en-US', 'en'],
    acceptLanguage: 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
    timezone: 'Asia/Jakarta',
  },
};

const DEFAULT_REGION = 'direct';

function regionOf(id) {
  return REGIONS[String(id || '').toLowerCase()] || REGIONS[DEFAULT_REGION];
}

function regionList() {
  return Object.values(REGIONS).map(({ id, cc, label, timezone, locale, signup, thin }) => ({
    id,
    cc,
    label,
    timezone,
    locale,
    signup: !!signup,
    thin: !!thin,
  }));
}

function signupRegions() {
  return Object.values(REGIONS).filter((r) => r.signup);
}

// "Random" is not uniform. A country with four verified exits that already
// works beats one nobody has ever held a live proxy in, because a fresh account
// pinned to a dead country is worthless. Used-count spreads accounts out so
// five of them do not stack on one flaky host.
// hooks = { entries(cc) -> n, fresh(cc) -> bool, seeded(cc) -> n, used(id) -> n, rand() -> 0..1 }
function pickSignupRegion(hooks = {}) {
  const entries = hooks.entries || (() => 0);
  const fresh = hooks.fresh || (() => false);
  const seeded = hooks.seeded || (() => 0);
  const used = hooks.used || (() => 0);
  const rand = hooks.rand || Math.random;

  const scored = signupRegions()
    .filter((r) => !(hooks.skipUnstable && r.unstable))
    .map((r) => {
    const live = entries(r.cc);
    const seeds = seeded(r.cc);
    let w = 1 + live * 3 + (fresh(r.cc) ? 5 : 0) + Math.min(seeds, 4) * 0.5;
    if (!live && !seeds) w *= 0.45;  // nothing known: reachable, not likely
    if (r.thin) w *= 0.35;           // thin pools burn a refresh for one flaky host
    if (r.unstable) w *= 0.12;       // measured dead right now: last resort only
    w /= 1 + used(r.id) * 1.6;       // spread instead of stacking
    return { region: r, weight: Math.max(w, 0.01) };
  });

  if (!scored.length) return DEFAULT_REGION;
  let roll = rand() * scored.reduce((s, x) => s + x.weight, 0);
  for (const x of scored) {
    roll -= x.weight;
    if (roll <= 0) return x.region;
  }
  return scored[scored.length - 1].region;
}

module.exports = { REGIONS, DEFAULT_REGION, regionOf, regionList, signupRegions, pickSignupRegion };
