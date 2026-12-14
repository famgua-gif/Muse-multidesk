'use strict';
// Answers one question with a measurement instead of a guess: does Google's
// "this browser or app may not be secure" come from the launch flags, from the
// browser build, or from the request itself?
//
//   node tools/login-probe.js plain
//   node tools/login-probe.js flags
//
// Launches the first installed Chromium browser on a throwaway profile, opens a
// real Google OAuth authorize URL, and prints the user agent plus the visible
// text of whatever Google rendered.
const os = require('node:os');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { spawn } = require('node:child_process');

const { detectBrowsers, devtools, killTree } = require('../src/browsersync');

const CLIENT = '265222077342-m6lu8il6hbrbmlbalmde5n4pimeda4ki.apps.googleusercontent.com';
const REDIRECT = encodeURIComponent('https://elevenlabs.io/__/auth/handler');
const PROBE_URL =
  'https://accounts.google.com/o/oauth2/auth?response_type=code' +
  `&client_id=${CLIENT}&redirect_uri=${REDIRECT}` +
  '&scope=openid%20email%20profile&state=probe';

const BATTERY = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-component-extensions-with-background-pages',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-gpu',
  '--mute-audio',
  '--window-size=480,720',
];

function start(exe, dir, mode) {
  const args = [`--user-data-dir=${dir}`, '--remote-debugging-port=0'];
  if (mode === 'flags') args.push(...BATTERY);
  args.push(PROBE_URL);
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('no debugging port')), 25000);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => {
      buf += c;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve({ child, wsUrl: m[1] });
      }
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const mode = process.argv[2] === 'flags' ? 'flags' : 'plain';
  const found = detectBrowsers();
  if (!found.length) throw new Error('no chromium browser installed');
  const browser = found[0];
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `muse-probe-${mode}-`));
  let child = null;
  let client = null;
  try {
    const started = await start(browser.exe, dir, mode);
    child = started.child;
    client = await devtools(started.wsUrl);
    // The browser opens the URL itself, so the page target already exists.
    let page = null;
    for (let i = 0; i < 40; i++) {
      const { targetInfos = [] } = await client.send('Target.getTargets');
      page = targetInfos.find((t) => t.type === 'page' && /accounts\.google\./.test(t.url || ''));
      if (page) break;
      await sleep(250);
    }
    if (!page) throw new Error('google page never opened');
    const { sessionId } = await client.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await client.send('Runtime.enable', {}, sessionId);
    await sleep(3500);
    const { result } = await client.send(
      'Runtime.evaluate',
      {
        expression: 'JSON.stringify({ ua: navigator.userAgent, url: location.href, text: document.body.innerText.slice(0, 900) })',
        returnByValue: true,
      },
      sessionId
    );
    const data = JSON.parse(result.value);
    console.log('mode        :', mode);
    console.log('browser     :', browser.name);
    console.log('url         :', data.url.slice(0, 160));
    console.log('ua          :', data.ua);
    console.log('--- page text ---');
    console.log(data.text.replace(/\n{2,}/g, '\n').trim());
  } finally {
    if (client) {
      try {
        client.close();
      } catch {}
    }
    if (child) {
      killTree(child);
      await sleep(600);
    }
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.log('error       :', e && e.message);
    process.exit(1);
  }
);
