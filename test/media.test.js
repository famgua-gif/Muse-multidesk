const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const files = require('../src/mediafiles');
const { createMediaIndex, MAX_PER_ACCOUNT } = require('../src/mediaindex');
const { createMediaDownloader } = require('../src/mediadownload');
const scan = require('../src/mediascan');

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('mediafiles sanitizes names and maps mime types', () => {
  assert.strictEqual(files.sanitizeName('a/b:c?.jpg'), 'a_b_c_.jpg');
  assert.strictEqual(files.extForMime('image/png'), 'png');
  assert.strictEqual(files.extForMime('video/mp4'), 'mp4');
  assert.strictEqual(files.mimeFromUrl('https://x.test/a/b.webp?x=1'), 'image/webp');
  assert.strictEqual(files.nameFromUrl('https://x.test/a/photo.jpg?x=1'), 'photo.jpg');
  assert.strictEqual(files.nameFromDisposition('attachment; filename="clip one.mp4"'), 'clip one.mp4');
  assert.strictEqual(files.nameFromDisposition("attachment; filename*=UTF-8''foto%20dua.png"), 'foto dua.png');
  assert.strictEqual(files.displayName('foto', 'image/jpeg'), 'foto.jpg');
  assert.strictEqual(files.displayName('video.mp4', 'video/mp4'), 'video.mp4');
});

test('parseDataUrl decodes base64 and plain payloads', () => {
  const a = files.parseDataUrl('data:image/png;base64,QUJD');
  assert.strictEqual(a.mime, 'image/png');
  assert.strictEqual(a.buffer.toString(), 'ABC');
  const b = files.parseDataUrl('data:text/plain,hello%20world');
  assert.strictEqual(b.buffer.toString(), 'hello world');
  assert.strictEqual(files.parseDataUrl('not-a-data-url'), null);
});

test('uniquePath avoids overwriting existing files', () => {
  const dir = tmpDir('muse-files-');
  const p = path.join(dir, 'a.jpg');
  assert.strictEqual(files.uniquePath(p), p);
  fs.writeFileSync(p, 'x');
  assert.strictEqual(files.uniquePath(p), path.join(dir, 'a (1).jpg'));
});

test('media index unions per account, caps at MAX_PER_ACCOUNT and clears', () => {
  const file = path.join(tmpDir('muse-index-'), 'media.json');
  const idx = createMediaIndex(file);
  assert.deepStrictEqual(idx.merge(1, [{ url: 'https://m.test/a.jpg', kind: 'image', name: 'a.jpg' }]), { added: 1, total: 1 });
  assert.deepStrictEqual(idx.merge(1, [{ url: 'https://m.test/a.jpg', kind: 'image' }, { url: 'blob:https://m.test/1', kind: 'video' }]), { added: 1, total: 2 });
  assert.strictEqual(idx.merge(1, [{ url: 'javascript:alert(1)' }]).added, 0);
  assert.strictEqual(idx.merge(2, [{ url: 'https://m.test/b.png', kind: 'image' }]).total, 1);
  assert.strictEqual(idx.total(), 3);
  assert.deepStrictEqual(idx.summary(), { 1: 2, 2: 1 });

  const many = Array.from({ length: MAX_PER_ACCOUNT + 20 }, (_, i) => ({ url: `https://m.test/${i}.jpg`, kind: 'image' }));
  idx.merge(3, many);
  assert.strictEqual(idx.list(3).length, MAX_PER_ACCOUNT);

  idx.clear(1);
  assert.strictEqual(idx.list(1).length, 0);
  assert.strictEqual(idx.total(), 1 + MAX_PER_ACCOUNT);

  const reloaded = createMediaIndex(file);
  assert.strictEqual(reloaded.total(), 1 + MAX_PER_ACCOUNT);
  reloaded.clear();
  assert.strictEqual(reloaded.total(), 0);
});

test('downloader writes data URLs and unique names under Muse folder', async () => {
  const base = tmpDir('muse-dl-');
  const events = [];
  const dl = createMediaDownloader({
    getDir: () => base,
    getSession: () => null,
    onEvent: (e) => events.push(e),
  });
  dl.enqueue([{ url: 'data:image/png;base64,QUJD', kind: 'image', name: 'pixel', accountId: 1 }]);
  await wait(80);
  dl.enqueue([{ url: 'data:image/png;base64,REVG', kind: 'image', name: 'pixel', accountId: 1 }]);
  await wait(80);
  const outDir = path.join(base, 'Muse');
  const names = fs.readdirSync(outDir).sort();
  assert.deepStrictEqual(names, ['pixel (1).png', 'pixel.png']);
  assert.strictEqual(fs.readFileSync(path.join(outDir, 'pixel.png'), 'utf8'), 'ABC');
  const dones = events.filter((e) => e.status === 'done');
  assert.strictEqual(dones.length, 2);
  assert.ok(dones.every((e) => e.path && e.path.startsWith(outDir)));
});

test('downloader streams HTTP responses through the account session', async () => {
  const base = tmpDir('muse-dl-http-');
  const events = [];
  let seen = null;
  const fakeSession = {
    fetch: async (url, opts) => {
      seen = { url, opts };
      return new Response(Buffer.from('VIDEOBYTES'), {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-disposition': 'attachment; filename="clip.mp4"',
          'content-length': '10',
        },
      });
    },
  };
  const dl = createMediaDownloader({
    getDir: () => base,
    getSession: () => fakeSession,
    onEvent: (e) => events.push(e),
  });
  dl.enqueue([{ url: 'https://muse.test/v/123', kind: 'video', name: '', accountId: 7 }]);
  await wait(120);
  const saved = path.join(base, 'Muse', 'clip.mp4');
  assert.strictEqual(fs.readFileSync(saved, 'utf8'), 'VIDEOBYTES');
  assert.strictEqual(seen.opts.credentials, 'include');
  const done = events.find((e) => e.status === 'done');
  assert.strictEqual(done.accountId, 7);
  assert.strictEqual(done.received, 10);
});

test('downloader reports errors from HTTP failures and blob resolver', async () => {
  const base = tmpDir('muse-dl-err-');
  const events = [];
  const dl = createMediaDownloader({
    getDir: () => base,
    getSession: () => ({ fetch: async () => new Response('no', { status: 404 }) }),
    resolveBlob: async () => ({ ok: true, data: Buffer.from('BLOB').toString('base64'), type: 'image/png' }),
    onEvent: (e) => events.push(e),
  });
  dl.enqueue([{ url: 'https://muse.test/missing.jpg', kind: 'image', name: 'x.jpg', accountId: 2 }]);
  dl.enqueue([{ url: 'blob:https://muse.test/abc', kind: 'image', name: 'blobby', accountId: 2 }]);
  await wait(150);
  const err = events.find((e) => e.status === 'error');
  assert.ok(err && /HTTP 404/.test(err.error));
  const done = events.find((e) => e.status === 'done');
  assert.ok(done && done.url.startsWith('blob:'));
  assert.strictEqual(fs.readFileSync(path.join(base, 'Muse', 'blobby.png'), 'utf8'), 'BLOB');
});

test('scan scripts are injected source strings with safe url quoting', () => {
  assert.ok(scan.MEDIA_SCAN_JS.includes('__mCollect'));
  assert.ok(scan.MEDIA_SCAN_SCROLL_JS.includes('scrollTop'));
  const js = scan.blobGrabJs('blob:https://muse.ai/x"y');
  assert.ok(js.includes(JSON.stringify('blob:https://muse.ai/x"y')));
});
