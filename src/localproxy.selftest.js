'use strict';
// Standalone proof for src/localproxy.js:
//  1. blocked  -> upstream returns {type:'none'} -> client must get a refusal
//  2. direct   -> handshake and body must arrive
//  3. dead up  -> unreachable upstream -> refusal, never a direct fallback
const net = require('node:net');
const { createLocalProxy } = require('./localproxy');

function socksGet(port, host, pathname) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let phase = 0;
    let buf = Buffer.alloc(0);
    const out = { ok: false, data: '' };
    const kill = () => {
      try { s.destroy(); } catch {}
      resolve(out);
    };
    s.setTimeout(8000, kill);
    s.on('error', kill);
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      if (phase === 0 && buf.length >= 2) {
        if (buf[1] !== 0) return kill();
        phase = 1;
        buf = Buffer.alloc(0);
        const n = Buffer.from(host);
        const r = Buffer.alloc(7 + n.length);
        r[0] = 5; r[1] = 1; r[2] = 0; r[3] = 3; r[4] = n.length;
        n.copy(r, 5);
        r.writeUInt16BE(80, 5 + n.length);
        s.write(r);
        return;
      }
      if (phase === 1) {
        if (buf.length < 4) return;
        out.reply = buf[1];
        if (buf[1] !== 0) {
          out.ok = false;
          return kill();
        }
        phase = 2;
        buf = Buffer.alloc(0);
        s.write(`GET ${pathname} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: t\r\nConnection: close\r\n\r\n`);
        return;
      }
      if (phase === 2) {
        out.data += c.toString('latin1');
        if (out.data.includes('\r\n\r\n') && out.data.length > 120) {
          out.ok = true;
          return kill();
        }
      }
    });
    s.on('end', () => {
      out.ok = out.ok || out.data.includes('HTTP/1.');
      kill();
    });
  });
}

(async () => {
  const results = [];

  // 1. fail closed
  const blocked = await createLocalProxy({ port: 0, resolveUpstream: () => ({ type: 'none' }) });
  const r1 = await socksGet(blocked.port, 'example.com', '/');
  results.push(['fail-closed', !r1.ok && r1.reply !== 0, `reply=${r1.reply}`]);
  await blocked.close();

  // 2. direct path
  const direct = await createLocalProxy({ port: 0, resolveUpstream: () => ({ type: 'direct' }) });
  const r2 = await socksGet(direct.port, 'example.com', '/');
  results.push(['direct', r2.ok, `${r2.data.split('\r\n')[0] || 'no data'}`]);
  await direct.close();

  // 3. upstream unreachable
  const dead = await createLocalProxy({
    port: 0,
    resolveUpstream: () => ({ type: 'socks5', host: '127.0.0.1', port: 1, label: 'socks5://127.0.0.1:1' }),
  });
  const r3 = await socksGet(dead.port, 'example.com', '/');
  results.push(['dead-upstream', !r3.ok, `reply=${r3.reply}`]);
  await dead.close();

  let bad = 0;
  for (const [name, pass, detail] of results) {
    if (!pass) bad++;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name.padEnd(14)} ${detail}`);
  }
  process.exit(bad ? 1 : 0);
})();
