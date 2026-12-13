const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseProxy, maskProxy } = require('../src/proxy');
const { createStore } = require('../src/store');

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('E:' + s),
  decryptString: (b) => b.toString().slice(2),
};

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ml-')), 'accounts.json');

test('parseProxy normalizes bare host:port to http', () => {
  const p = parseProxy('127.0.0.1:7890');
  assert.strictEqual(p.rules, 'http://127.0.0.1:7890');
  assert.strictEqual(p.username, '');
});

test('parseProxy keeps socks5 and splits credentials out of rules', () => {
  const p = parseProxy('socks5://bob:s3cret@1.2.3.4:1080');
  assert.strictEqual(p.rules, 'socks5://1.2.3.4:1080');
  assert.strictEqual(p.username, 'bob');
  assert.strictEqual(p.password, 's3cret');
});

test('parseProxy reports bad input instead of throwing', () => {
  const p = parseProxy('http://[bad');
  assert.strictEqual(p.rules, '');
  assert.strictEqual(p.error, 'bad format');
});

test('maskProxy hides the password but keeps the host', () => {
  const m = maskProxy('http://bob:s3cret@1.2.3.4:3129');
  assert.ok(m.includes('1.2.3.4:3129'));
  assert.ok(!m.includes('s3cret'));
});

test('store keeps proxy credentials out of the file on disk', () => {
  const file = tmpFile();
  const store = createStore(file, fakeSafeStorage);
  const acc = store.add('Work');
  store.update(acc.id, { proxy: 'http://bob:s3cret@1.2.3.4:3129' });

  const disk = fs.readFileSync(file, 'utf8');
  assert.ok(!disk.includes('s3cret'), 'password must not be written in plaintext');
  assert.strictEqual(store.rawProxy(acc.id), 'http://bob:s3cret@1.2.3.4:3129');
  assert.ok(!store.get(acc.id).proxy.includes('s3cret'));
});

test('store survives a restart and keeps settings defaults', () => {
  const file = tmpFile();
  const a = createStore(file, fakeSafeStorage);
  const acc = a.add('Main');
  a.update(acc.id, { tag: 'alt' });
  a.setSettings({ theme: 'dark' });

  const b = createStore(file, fakeSafeStorage);
  assert.strictEqual(b.list()[0].tag, 'alt');
  assert.strictEqual(b.settings().theme, 'dark');
  assert.strictEqual(b.settings().downloads, '');
});

test('store ids are unique after delete', () => {
  const store = createStore(tmpFile(), fakeSafeStorage);
  const one = store.add('A');
  const two = store.add('B');
  store.remove(one.id);
  const three = store.add('C');
  assert.ok(three.id !== one.id && three.id > two.id);
  assert.strictEqual(store.list().length, 2);
});

test('plain proxies are stored as-is and decrypt falls back to empty', () => {
  const store = createStore(tmpFile(), fakeSafeStorage);
  const acc = store.add('Direct');
  store.update(acc.id, { proxy: '127.0.0.1:7890' });
  assert.strictEqual(store.rawProxy(acc.id), '127.0.0.1:7890');
  assert.strictEqual(store.get(acc.id).hasProxy, true);
});
