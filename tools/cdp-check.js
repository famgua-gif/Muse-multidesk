'use strict';
// Dev check: drive the running dev Electron window over CDP and assert that the
// new proxy/core surface actually reaches the renderer. Keeps the checks off the
// chat and out of the release build.
// Usage: node tools/cdp-check.js [baseUrl]
const base = process.argv[2] || 'http://127.0.0.1:9333';

const listTargets = async () => {
  const r = await fetch(`${base}/json/list`);
  return r.json();
};

const evaluate = (wsUrl, expression) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('cdp timeout'));
    }, 15000);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (msg.error) return reject(new Error(msg.error.message));
      const res = msg.result && msg.result.result;
      if (msg.result && msg.result.exceptionDetails) {
        return reject(new Error(msg.result.exceptionDetails.text || 'eval threw'));
      }
      resolve(res ? res.value : undefined);
    });
    ws.addEventListener('error', (e) => {
      clearTimeout(timer);
      reject(new Error(String(e.message || 'ws error')));
    });
  });

(async () => {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) {
    console.log('[cdp] no page target');
    process.exit(1);
  }

  const bridge = await evaluate(page.webSocketDebuggerUrl, 'Object.keys(window.api).sort().join(",")');
  console.log(`[cdp] bridge: ${bridge}`);

  const missing = ['coreStatus', 'coreReload', 'coreVerify', 'coreStop'].filter(
    (k) => !String(bridge).split(',').includes(k),
  );
  if (missing.length) {
    console.log(`[cdp] FAIL missing bridge: ${missing.join(', ')}`);
    process.exit(1);
  }

  const info = await evaluate(
    page.webSocketDebuggerUrl,
    'window.api.seedInfo().then(i => ({ rows: i.rows.length, core: i.core }))',
  );
  console.log(`[cdp] seedInfo rows=${info.rows} core=${JSON.stringify(info.core)}`);

  const st = await evaluate(page.webSocketDebuggerUrl, 'window.api.coreStatus().then(s => ({ ready: s.ready, countries: s.countries, perCC: Object.keys(s.perCC).length }))');
  console.log(`[cdp] coreStatus ${JSON.stringify(st)}`);

  const rows = await evaluate(
    page.webSocketDebuggerUrl,
    'window.api.seedInfo().then(i => i.rows.filter(r => r.configs).map(r => r.cc + ":" + r.configs))',
  );
  console.log(`[cdp] rows with core configs: ${rows.length ? rows.join(' ') : 'none'}`);

  console.log('[cdp] OK');
  process.exit(0);
})().catch((e) => {
  console.log(`[cdp] error ${e.message}`);
  process.exit(1);
});
