'use strict';
// Local SOCKS5 + HTTP CONNECT proxy. One instance per account, bound to
// 127.0.0.1. Chromium talks to it; it decides which upstream (or none) carries
// the connection. Because it is the single choke point, a dead upstream can be
// failed closed instead of silently falling back to the real IP.
const net = require('node:net');

const REPLY = {
  ok: 0x00,
  fail: 0x01,
  netUnreach: 0x03,
  hostUnreach: 0x04,
  refused: 0x05,
  cmdUnsupported: 0x07,
  atypUnsupported: 0x08,
};

// "socks5://u:p@host:1080" | "host:8080" | "" -> upstream descriptor
function toUpstream(raw) {
  const s = String(raw || '').trim();
  if (!s) return { type: 'direct', label: 'direct' };
  let u;
  try {
    u = new URL(/^[a-z0-9]+:\/\//i.test(s) ? s : 'http://' + s);
  } catch {
    return { type: 'direct', label: 'direct' };
  }
  const proto = u.protocol.replace(':', '');
  const type =
    proto === 'socks5' || proto === 'socks' ? 'socks5' : proto === 'socks4' || proto === 'socks4a' ? 'socks4' : 'http';
  const port = Number(u.port) || (type === 'http' ? 8080 : 1080);
  return {
    type,
    host: u.hostname,
    port,
    user: decodeURIComponent(u.username || ''),
    pass: decodeURIComponent(u.password || ''),
    label: `${type}://${u.hostname}:${port}`,
  };
}

function tcp(host, port, timeout) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    // Permanent sink. Without it, a reset that lands between the handshake
    // finishing and the relay taking ownership becomes an uncaught 'error' and
    // takes the whole main process down with a dialog.
    sock.on('error', () => {});
    const done = (err) => {
      sock.setTimeout(0);
      sock.removeListener('connect', onOk);
      sock.removeListener('error', onErr);
      if (err) {
        sock.destroy();
        reject(err);
      } else resolve(sock);
    };
    const onOk = () => done(null);
    const onErr = (e) => done(e);
    sock.setTimeout(timeout || 8000, () => done(new Error('connect timeout')));
    sock.once('connect', onOk);
    sock.once('error', onErr);
  });
}

// Buffered reader. The old version dropped whatever arrived in the same packet
// as the bytes it was waiting for, which broke the very common case of a client
// pipelining its greeting and request together.
class Reader {
  constructor(sock) {
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.pending = null;
    this.dead = null;
    this.onData = (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.pump();
    };
    this.onEnd = () => this.fail(new Error('closed during handshake'));
    this.onErr = (e) => this.fail(e);
    sock.on('data', this.onData);
    sock.once('end', this.onEnd);
    sock.once('error', this.onErr);
  }

  pump() {
    if (!this.pending) return;
    const { pred, resolve, timer } = this.pending;
    let ok = false;
    try {
      ok = !!pred(this.buf);
    } catch {
      ok = false;
    }
    if (ok) {
      this.pending = null;
      clearTimeout(timer);
      resolve(this.buf);
    }
  }

  fail(e) {
    this.dead = e;
    if (this.pending) {
      const { reject, timer } = this.pending;
      this.pending = null;
      clearTimeout(timer);
      reject(e);
    }
  }

  read(pred, timeout, label) {
    if (this.dead) return Promise.reject(this.dead);
    let ok = false;
    try {
      ok = !!pred(this.buf);
    } catch {}
    if (ok) return Promise.resolve(this.buf);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new Error(label ? `${label} timeout` : 'handshake timeout'));
      }, timeout || 8000);
      this.pending = { pred, resolve, reject, timer };
    });
  }

  eat(n) {
    this.buf = this.buf.subarray(Math.min(n, this.buf.length));
  }

  detach() {
    this.sock.removeListener('data', this.onData);
    this.sock.removeListener('end', this.onEnd);
    this.sock.removeListener('error', this.onErr);
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending = null;
    }
    const rest = this.buf;
    this.buf = Buffer.alloc(0);
    return rest;
  }
}

// Node keeps the surplus until a listener is attached; that is what makes a
// pipelined request survive the handshake.
function putBack(sock, rest) {
  if (!rest || !rest.length) return;
  try {
    sock.unshift(rest);
  } catch {}
}

// SOCKS4/4a. Free country lists are full of these, and a SOCKS4 exit that works
// is worth more than a SOCKS5 that keeps dying.
async function socks4Connect(up, host, port) {
  const sock = await tcp(up.host, up.port, 9000);
  const isIp = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port, 0);

  const head = [0x04, 0x01];
  const body = isIp
    ? Buffer.from(host.split('.').map(Number))
    : Buffer.from([0, 0, 0, 1]); // 0.0.0.1 = SOCKS4a, name follows
  const tail = Buffer.from(isIp ? [0x00] : [0x00, ...Buffer.from(host, 'utf8'), 0x00]);

  sock.write(Buffer.concat([Buffer.from(head), portBuf, body, tail]));

  const r = new Reader(sock);
  const b = await r.read((x) => x.length >= 8, 10000, 'socks4 reply');
  r.eat(8);
  if (b[1] !== 0x5a) {
    sock.destroy();
    const err = new Error(`socks4 reply ${b[1]}`);
    err.reply = b[1] === 0x5b ? 5 : 4;
    throw err;
  }
  putBack(sock, r.detach());
  return sock;
}

async function socks5Connect(up, host, port) {
  const sock = await tcp(up.host, up.port, 9000);
  const r = new Reader(sock);
  const wantAuth = !!(up.user || up.pass);
  sock.write(Buffer.from(wantAuth ? [5, 2, 0x00, 0x02] : [5, 1, 0x00]));

  let b = await r.read((x) => x.length >= 2, 8000, 'socks greeting');
  if (b[0] !== 5) {
    sock.destroy();
    throw new Error('not socks5');
  }
  const method = b[1];
  r.eat(2);
  if (method === 0x02) {
    const u = Buffer.from(up.user || '', 'utf8');
    const p = Buffer.from(up.pass || '', 'utf8');
    sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
    b = await r.read((x) => x.length >= 2, 8000, 'socks auth');
    r.eat(2);
    if (b[1] !== 0) {
      sock.destroy();
      throw new Error('socks5 auth rejected');
    }
  } else if (method !== 0x00) {
    sock.destroy();
    throw new Error('socks5 no acceptable method');
  }

  const name = Buffer.from(host, 'utf8');
  const req = Buffer.alloc(7 + name.length);
  req[0] = 5;
  req[1] = 1; // CONNECT
  req[2] = 0;
  req[3] = 3; // domain
  req[4] = name.length;
  name.copy(req, 5);
  req.writeUInt16BE(port, 5 + name.length);
  sock.write(req);

  b = await r.read((x) => x.length >= 5, 12000, 'socks reply');
  const code = b[1];
  const atyp = b[3];
  const need = atyp === 1 ? 10 : atyp === 4 ? 22 : 5 + (b[4] || 0) + 2;
  if (b.length < need) b = await r.read((x) => x.length >= need, 8000, 'socks bound');
  r.eat(need);
  if (code !== 0) {
    sock.destroy();
    const err = new Error(`socks5 reply ${code}`);
    err.reply = code;
    throw err;
  }
  putBack(sock, r.detach());
  return sock;
}

async function httpConnect(up, host, port) {
  const sock = await tcp(up.host, up.port, 9000);
  const r = new Reader(sock);
  const auth =
    up.user || up.pass
      ? 'Proxy-Authorization: Basic ' +
        Buffer.from(`${up.user}:${up.pass}`, 'utf8').toString('base64') +
        '\r\n'
      : '';
  sock.write(
    `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}Proxy-Connection: keep-alive\r\n\r\n`,
  );
  const head = await r.read((x) => x.includes('\r\n\r\n'), 12000, 'http connect');
  const text = head.toString('latin1');
  const status = /^HTTP\/1\.[01] (\d{3})/.exec(text);
  const end = head.indexOf('\r\n\r\n') + 4;
  r.eat(end);
  if (!status || status[1] !== '200') {
    sock.destroy();
    throw new Error(`http proxy ${status ? status[1] : 'bad reply'}`);
  }
  putBack(sock, r.detach());
  return sock;
}

// Open a socket to host:port through `up`. Throws when the path is unavailable.
function dial(up, host, port) {
  if (!up || up.type === 'direct') return tcp(host, port, 12000);
  if (up.type === 'socks5') return socks5Connect(up, host, port);
  if (up.type === 'socks4') return socks4Connect(up, host, port);
  return httpConnect(up, host, port);
}

function socksReply(sock, code, atyp) {
  const a = atyp || 1;
  const len = a === 4 ? 16 : 4;
  const buf = Buffer.alloc(4 + len + 2);
  buf[0] = 5;
  buf[1] = code;
  buf[2] = 0;
  buf[3] = a;
  try {
    sock.end(buf);
  } catch {}
}

function pipeBoth(client, remote, onBytes) {
  const bump = (dir) => (chunk) => onBytes(dir, chunk.length);
  client.on('data', bump('up'));
  remote.on('data', bump('down'));
  client.pipe(remote);
  remote.pipe(client);
  const kill = () => {
    remote.destroy();
    client.destroy();
  };
  client.on('error', kill);
  remote.on('error', kill);
  client.on('close', () => remote.destroy());
  remote.on('close', () => client.destroy());
}

/**
 * @param {object} opts
 * @param {(ctx:{host:string,port:number}) => ({type:string})} opts.resolveUpstream
 * @param {(ev:object) => void} [opts.onEvent]
 */
function createLocalProxy(opts) {
  const resolveUpstream = opts.resolveUpstream || (() => ({ type: 'direct' }));
  const onEvent = opts.onEvent || (() => {});
  const stats = { conns: 0, ok: 0, failed: 0, blocked: 0, up: 0, down: 0, last: null };
  const sockets = new Set();

  const send = (client, ev) => {
    stats.last = { ...ev, at: Date.now() };
    onEvent(ev);
  };

  async function handle(client) {
    stats.conns++;
    sockets.add(client);
    client.on('error', () => {});
    client.once('close', () => sockets.delete(client));
    client.setTimeout(25000, () => client.destroy());

    const reader = new Reader(client);
    client.reader = reader;

    let first;
    try {
      first = await reader.read((b) => b.length >= 1, 15000, 'greeting');
    } catch {
      client.destroy();
      return;
    }
    if (first[0] === 0x05) return handleSocks(client, reader);
    return handleHttp(client, reader);
  }

  async function handleSocks(client, reader) {
    let head;
    try {
      head = await reader.read((b) => b.length >= 2 && b.length >= 2 + b[1], 8000, 'socks methods');
    } catch {
      client.destroy();
      return;
    }
    reader.eat(2 + head[1]);
    // No auth offered: Chromium never needs credentials for a loopback proxy.
    client.write(Buffer.from([5, 0x00]));

    let req;
    try {
      req = await reader.read((b) => b.length >= 5, 8000, 'socks request');
    } catch {
      client.destroy();
      return;
    }
    if (req[1] !== 1) return socksReply(client, REPLY.cmdUnsupported);

    const atyp = req[3];
    let host;
    let need;
    if (atyp === 1) {
      need = 10;
      if (req.length < need) {
        try {
          req = await reader.read((b) => b.length >= need, 8000, 'socks v4 addr');
        } catch {
          client.destroy();
          return;
        }
      }
      host = `${req[4]}.${req[5]}.${req[6]}.${req[7]}`;
    } else if (atyp === 3) {
      if (req.length < 5 + req[4] + 2) {
        const want = 5 + req[4] + 2;
        try {
          req = await reader.read((b) => b.length >= want, 8000, 'socks domain');
        } catch {
          client.destroy();
          return;
        }
      }
      need = 5 + req[4] + 2;
      host = req.slice(5, 5 + req[4]).toString('utf8');
    } else {
      return socksReply(client, REPLY.atypUnsupported);
    }

    const port = req.readUInt16BE(need - 2);
    reader.eat(need);
    await relay(client, reader, host, port, 'socks');
  }

  async function handleHttp(client, reader) {
    let head;
    try {
      head = await reader.read((b) => b.includes('\r\n\r\n'), 10000, 'http head');
    } catch {
      client.destroy();
      return;
    }
    const text = head.toString('latin1');
    const m = /^([A-Z]+)\s+(\S+)\s+HTTP\/1\.[01]/i.exec(text);
    if (!m || m[1].toUpperCase() !== 'CONNECT') {
      client.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n');
      return;
    }
    reader.eat(head.indexOf('\r\n\r\n') + 4);
    const target = m[2];
    const idx = target.lastIndexOf(':');
    const host = idx > 0 ? target.slice(0, idx) : target;
    const port = idx > 0 ? Number(target.slice(idx + 1)) || 443 : 443;
    await relay(client, reader, host, port, 'http');
  }

  async function relay(client, reader, host, port, flavour) {
    const started = Date.now();
    const rest = reader.detach();

    let up;
    try {
      up = resolveUpstream({ host, port }) || { type: 'direct' };
    } catch {
      up = { type: 'none', label: 'unavailable' };
    }

    if (up.type === 'none') {
      stats.blocked++;
      send({ ok: false, blocked: true, host, port, upstream: up.label || 'none', ms: 0 });
      if (flavour === 'socks') return socksReply(client, REPLY.netUnreach);
      return client.end('HTTP/1.1 502 No route\r\nConnection: close\r\n\r\n');
    }

    let remote;
    try {
      remote = await dial(up, host, port);
    } catch (e) {
      stats.failed++;
      send({ ok: false, host, port, upstream: up.label || up.type, error: e.message, ms: Date.now() - started });
      if (flavour === 'socks') {
        const code = e.reply === 5 ? REPLY.refused : REPLY.hostUnreach;
        return socksReply(client, code);
      }
      return client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    }

    stats.ok++;
    client.setTimeout(0);
    if (flavour === 'socks') {
      const ok = Buffer.alloc(10);
      ok[0] = 5;
      ok[1] = 0;
      ok[3] = 1;
      client.write(ok);
    } else {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    }

    if (rest.length) {
      try {
        remote.write(rest);
      } catch {}
    }

    pipeBoth(client, remote, (dir, n) => {
      if (dir === 'up') stats.up += n;
      else stats.down += n;
    });
    send({ ok: true, host, port, upstream: up.label || up.type, ms: Date.now() - started });
  }

  const server = net.createServer((c) => {
    handle(c).catch(() => {
      try {
        c.destroy();
      } catch {}
    });
  });
  server.on('error', () => {});

  return new Promise((resolve) => {
    server.listen(opts.port || 0, opts.host || '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        host: opts.host || '127.0.0.1',
        url: `socks5://${opts.host || '127.0.0.1'}:${port}`,
        stats: () => ({ ...stats }),
        close() {
          for (const s of sockets) {
            try {
              s.destroy();
            } catch {}
          }
          return new Promise((r) => server.close(() => r()));
        },
      });
    });
  });
}

module.exports = { createLocalProxy, toUpstream, dial, REPLY };
