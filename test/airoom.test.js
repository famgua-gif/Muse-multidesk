'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const airoom = require('../src/airoom');

test('ai-room signature ignores analytics noise and changes on session cookies', () => {
  const noise = [{ domain: '.google.com', name: '_ga', value: 'x' }];
  const session = [{ domain: '.chatgpt.com', name: '__Secure-next-auth.session-token', value: 'abc' }];
  assert.equal(airoom.signature(noise), '');
  assert.match(airoom.signature(session), /chatgpt\.com\|__Secure-next-auth\.session-token\|abc/);
  assert.notEqual(airoom.signature(session), airoom.signature([{ ...session[0], value: 'def' }]));
});

test('ai-room browser preference persists per partition', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'airoom-')), 'prefs.json');
  assert.equal(airoom.getPref(file, 'airoom_chatgpt'), '');
  airoom.setPref(file, 'airoom_chatgpt', 'brave|Default');
  assert.equal(airoom.getPref(file, 'airoom_chatgpt'), 'brave|Default');
  assert.equal(airoom.getPref(file, 'airoom_claude'), '');
});

test('ai-room domains cover provider and Google login hosts', () => {
  for (const host of ['accounts.google.com', 'chatgpt.com', 'auth.openai.com', 'claude.ai', 'gemini.google.com', 'chat.deepseek.com']) {
    assert.ok(
      airoom.DOMAINS.some((d) => host === d || host.endsWith('.' + d)),
      `${host} should be covered`
    );
  }
  assert.equal(airoom.isSession({ storagePath: path.join('/x', 'Partitions', 'airoom_chatgpt') }), true);
  assert.equal(airoom.isSession({ storagePath: path.join('/x', 'Partitions', 'acc_1') }), false);
});
