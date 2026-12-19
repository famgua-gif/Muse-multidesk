const $ = (id) => document.getElementById(id);

const state = {
  accounts: [],
  active: null,
  query: '',
  view: null,
  fullscreen: false,
  viewMode: 'accounts',
  exits: null,     // { CC: { live, configs } } or null before the first read
};

function showToast(text, kind) {
  const box = $('toasts');
  if (!box) return;
  const t = el('div', 'toast' + (kind ? ' ' + kind : ''), text);
  box.appendChild(t);
  setTimeout(() => {
    try { t.remove(); } catch {}
  }, 4200);
}

function switchView(name) {
  const mode = ['accounts', 'room', 'downloads'].includes(name) ? name : 'accounts';
  state.viewMode = mode;
  try { localStorage.setItem('muse.nav', mode); } catch {}
  document.querySelectorAll('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.nav === mode));
  $('pane-accounts').classList.toggle('hidden', mode !== 'accounts');
  $('pane-room').classList.toggle('hidden', mode !== 'room');
  $('pane-downloads').classList.toggle('hidden', mode !== 'downloads');
  $('accountsPane').classList.toggle('hidden', mode !== 'accounts');
  $('roomHintPane').classList.toggle('hidden', mode !== 'room');
  $('dlHintPane').classList.toggle('hidden', mode !== 'downloads');
  if (typeof window.onMuseViewChange === 'function') {
    try { window.onMuseViewChange(mode); } catch {}
  }
}

document.querySelectorAll('.navbtn').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.nav));
});

function avatarNode(acc, cls = 'avatar') {
  const box = document.createElement('div');
  box.className = cls;
  const a = acc.avatar || { type: 'text', value: '?' };
  if (a.type === 'image' && /^data:image\//.test(a.value || '')) {
    const img = document.createElement('img');
    img.src = a.value;
    img.alt = '';
    box.appendChild(img);
  } else {
    box.textContent = (a.value || acc.name || '?').slice(0, 2);
  }
  return box;
}

async function refresh() {
  state.accounts = await window.api.list();
  renderList();
  loadExits();
}

// Countries with something behind them: a verified pool exit or configs the
// subscription core holds. Used only for the "no exit" badge, so a stale map is
// harmless — the real refusal happens on open.
async function loadExits() {
  try {
    const info = await window.api.seedInfo();
    const map = {};
    for (const r of info.rows || []) map[r.cc] = { live: r.live || 0, configs: r.configs || 0 };
    state.exits = map;
    renderList();
  } catch {
    state.exits = null;
  }
}

function visibleAccounts() {
  const q = state.query.trim().toLowerCase();
  if (!q) return state.accounts;
  return state.accounts.filter(
    (a) => a.name.toLowerCase().includes(q) || (a.tag || '').toLowerCase().includes(q),
  );
}

function renderList() {
  const list = $('list');
  list.textContent = '';
  const items = visibleAccounts();
  if (!items.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.style.padding = '10px';
    p.textContent = state.accounts.length ? 'No match.' : 'No accounts yet.';
    list.appendChild(p);
    return;
  }
  for (const acc of items) {
    const row = document.createElement('div');
    row.className = 'row' + (state.active === acc.id ? ' active' : '');
    row.appendChild(avatarNode(acc));

    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('b');
    name.textContent = acc.name;
    const sub = document.createElement('small');
    const reg = acc.region && acc.region !== 'direct' ? acc.region.toUpperCase() : '';
    const noProxyLabel = acc.regionPicked ? 'IP asli · tanpa proxy' : 'tanpa proxy';
    sub.textContent = acc.tag || (reg ? `${reg} exit` : acc.hasProxy ? acc.proxy.split('@').pop() : noProxyLabel);
    if (reg) sub.classList.add('region-badge');
    if (acc.needsExit) {
      const tag = document.createElement('em');
      tag.className = 'noexit';
      tag.textContent = 'no exit yet';
      sub.append(' ', tag);
    }
    // A country with no live exit and no core configs will refuse on open. Say so
    // here instead of letting the click fail for no visible reason.
    const ex = reg && state.exits ? state.exits[reg] : null;
    if (reg && ex && !ex.live && !ex.configs) {
      const tag = document.createElement('em');
      tag.className = 'noexit';
      tag.textContent = 'no exit';
      sub.append(' ', tag);
    }
    meta.append(name, sub);
    row.appendChild(meta);

    const cog = document.createElement('button');
    cog.textContent = 'Edit';
    cog.title = 'Configure account';
    cog.addEventListener('click', (e) => {
      e.stopPropagation();
      openConfig(acc.id);
    });
    row.appendChild(cog);

    row.addEventListener('click', () => openAccount(acc.id));
    list.appendChild(row);
  }
}

function showStatus(text, isError) {
  const s = $('status');
  s.textContent = text;
  s.style.color = isError ? 'var(--danger)' : 'var(--muted)';
}

async function openAccount(id) {
  const acc = state.accounts.find((a) => a.id === id);
  if (!acc) return;

  const prevActive = state.active;
  // Swap the viewport before resolving the exit. A country that has never been
  // verified has to be scraped and probed first, which takes seconds, and a click
  // that shows nothing for that long reads as a dead button.
  state.active = id;
  if (prevActive && prevActive !== id) {
    window.api.mediaView(prevActive, 0).catch(() => {});
  }
  renderList();
  $('title').textContent = acc.name;
  const host = $('view');
  if (state.view) {
    try { state.view.remove(); } catch {}
  }
  host.textContent = '';
  state.view = null;

  const cc = String(acc.region || '').toUpperCase();
  const wait = el('div', 'waiting', cc ? `Menyiapkan exit ${cc}…` : 'Membuka akun…');
  host.appendChild(wait);

  let res = await window.api.activate(id);
  // A fresh country often has nothing verified on the first attempt while the
  // background fill is still running, so retry instead of making it the user's job.
  for (let i = 0; i < 3 && res && !res.ok; i++) {
    wait.textContent = `Exit ${cc} belum siap · mencoba lagi (${i + 1}/3)…`;
    await new Promise((r) => setTimeout(r, 4000));
    res = await window.api.activate(id);
  }

  if (state.active !== id) return; // the user moved on while we were waiting
  if (!res || !res.ok) {
    host.textContent = '';
    host.appendChild(el('div', 'waiting bad', res && res.error ? res.error : 'Gagal membuka akun'));
    return showStatus((res && res.error) || 'Failed to open', true);
  }

  if (res.region && res.region !== 'direct') {
    const via = res.exitIp ? `${res.source === 'core' ? 'core' : 'pool'} ${res.exitIp}` : res.source;
    showStatus(`${res.region.toUpperCase()} exit · ${via} · proxy: ${res.proxy}${res.blocked ? ` · ${res.blocked} refused` : ''}`);
  } else if (acc.hasProxy) {
    showStatus(`proxy: ${res.proxy}`);
  } else if (acc.regionPicked) {
    // The user asked for this one on purpose. It is a choice, not a warning.
    showStatus('tanpa proxy · IP asli (dipilih)');
  } else {
    // Reached only when the exit could not be prepared; nobody chose this.
    showStatus('tanpa proxy — IP asli. Buka Edit → Region untuk pasang exit negara.', true);
  }

  host.textContent = '';
  const wv = document.createElement('webview');
  wv.setAttribute('partition', res.partition);
  wv.setAttribute('allowpopups', 'true');
  wv.setAttribute('src', res.url);
  wv.addEventListener('did-fail-load', (e) => {
    if (e.isMainFrame && e.errorCode !== -3) showStatus(`load failed: ${e.errorDescription}`, true);
  });
  const registerView = () => {
    try {
      const wid = wv.getWebContentsId();
      if (wid) window.api.mediaView(id, wid).catch(() => {});
    } catch {}
  };
  wv.addEventListener('dom-ready', registerView);
  try {
    const wid = wv.getWebContentsId();
    if (wid) window.api.mediaView(id, wid).catch(() => {});
  } catch {}
  state.view = wv;
  host.appendChild(wv);
}

/* ---------- login browser picker ---------- */
// Shown the moment a Connect would open a provider sign-in popup. The browser
// that can finish the login is the one the user is already signed in with, so
// they pick it here - once per account - and main launches the bridge with it.
// One overlay only: a second request replaces the first instead of stacking.
let pickState = null; // { requestId, selection }

function closePick(cancel) {
  const st = pickState;
  pickState = null;
  $('pick').classList.add('hidden');
  $('pickList').textContent = '';
  if (!st) return;
  if (cancel) {
    window.api.bridgeChoose({ requestId: st.requestId, cancel: true }).catch(() => {});
  }
}

function showPick(payload) {
  if (!payload || !payload.requestId) return;
  if (pickState) closePick(true);
  const list = $('pickList');
  list.textContent = '';
  const result = $('pickResult');
  result.textContent = '';
  result.className = 'result';
  const who = payload.accountId == null
    ? 'ruang AI'
    : `akun ${payload.accountName || '(tanpa nama)'}`;
  $('pickHint').textContent = payload.accountId == null
    ? 'Pilih browser yang sudah login ke Google/layanan AI (misalnya Brave). Sesi login dari browser itu disalin ke peserta ruang AI.'
    : `Pilih browser yang sudah login ke layanan yang mau dihubungkan ke ${who}.`;

  const browsers = Array.isArray(payload.browsers) ? payload.browsers : [];
  const options = [];
  for (const b of browsers) {
    for (const p of b.profiles || []) {
      options.push({
        browserId: b.id,
        browserName: b.name,
        profile: p.profile,
        cookiesBytes: p.cookiesBytes || 0,
      });
    }
  }
  if (!options.length) {
    pickState = { requestId: payload.requestId, selection: null };
    result.textContent = 'Tidak ada browser Chromium terpasang dengan profil.';
    result.className = 'result bad';
    $('pickGo').disabled = true;
    $('pick').classList.remove('hidden');
    return;
  }

  pickState = { requestId: payload.requestId, selection: options[0] };
  for (const opt of options) {
    const row = document.createElement('label');
    row.className = 'pickopt';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'pickbrowser';
    radio.checked = opt === options[0];
    const name = document.createElement('div');
    name.className = 'pickname';
    const b = document.createElement('b');
    b.textContent = opt.browserName;
    const s = document.createElement('small');
    s.textContent = `Profil ${opt.profile}`;
    name.append(b, s);
    const size = document.createElement('span');
    size.className = 'picksize';
    size.textContent = `${Math.round(opt.cookiesBytes / 1024)} KB`;
    row.append(radio, name, size);
    if (opt === options[0]) row.classList.add('sel');
    row.addEventListener('click', () => {
      if (!pickState) return;
      pickState.selection = opt;
      for (const el of list.children) el.classList.remove('sel');
      row.classList.add('sel');
      radio.checked = true;
    });
    list.appendChild(row);
  }
  $('pickGo').disabled = false;
  $('pickRemember').checked = true;
  $('pick').classList.remove('hidden');
  $('pickGo').focus();
}

async function confirmPick() {
  const st = pickState;
  if (!st || !st.selection) return;
  const go = $('pickGo');
  go.disabled = true;
  $('pickResult').textContent = 'Membuka browser…';
  const res = await window.api
    .bridgeChoose({
      requestId: st.requestId,
      browserId: st.selection.browserId,
      profile: st.selection.profile,
      remember: $('pickRemember').checked,
    })
    .catch(() => ({ ok: false }));
  if (!res || !res.ok) {
    $('pickResult').textContent = 'Permintaan sudah kedaluwarsa. Klik Connect sekali lagi.';
    $('pickResult').className = 'result bad';
    go.disabled = false;
    return;
  }
  pickState = null;
  $('pick').classList.add('hidden');
  $('pickList').textContent = '';
}

$('pickGo').addEventListener('click', confirmPick);
$('pickCancel').addEventListener('click', () => closePick(true));
$('pickClose').addEventListener('click', () => closePick(true));
$('pick').addEventListener('click', (e) => {
  if (e.target.id === 'pick') closePick(true);
});
window.api.onBridgePick((payload) => showPick(payload));

/* ---------- modal ---------- */
// A freshly imported cookie jar only takes effect on the next document load, so
// the open webview for that account has to be re-navigated.
function reloadAccount(id) {
  if (state.active !== id || !state.view) return;
  try {
    state.view.reloadIgnoringCache();
  } catch {}
}

function showModal(title, build) {
  $('modalTitle').textContent = title;
  const body = $('modalBody');
  body.textContent = '';
  // Unhide first: focus() inside build() is a no-op on a display:none subtree.
  $('modal').classList.remove('hidden');
  Promise.resolve()
    .then(() => build(body))
    .catch((e) => {
      body.appendChild(el('p', 'result bad', String(e && e.message ? e.message : e)));
    });
}

function hideModal() {
  $('modal').classList.add('hidden');
  $('modalBody').textContent = '';
}

function field(label, input) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const l = document.createElement('label');
  l.textContent = label;
  wrap.append(l, input);
  return wrap;
}

function textInput(value, placeholder) {
  const i = document.createElement('input');
  i.type = 'text';
  i.value = value || '';
  if (placeholder) i.placeholder = placeholder;
  return i;
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

async function openConfig(id) {
  const acc = state.accounts.find((a) => a.id === id);
  if (!acc) return;
  const raw = await window.api.rawProxy(id);
  let avatar = { ...(acc.avatar || { type: 'text', value: acc.name.slice(0, 2) }) };

  showModal(`Account · ${acc.name}`, async (body) => {
    // avatar
    const avRow = el('div', 'avatarbox');
    const avPreview = avatarNode(acc);
    const avText = textInput(avatar.type === 'text' ? avatar.value : '', '1-2 chars or emoji');
    const pickImg = el('button', 'ghost', 'Image…');
    pickImg.addEventListener('click', async () => {
      const r = await window.api.pickAvatar();
      if (!r) return;
      if (r.error) return alert(r.error);
      avatar = { type: 'image', value: r.value };
      avPreview.textContent = '';
      const img = el('img');
      img.src = r.value;
      avPreview.appendChild(img);
    });
    const avCol = el('div');
    avCol.style.flex = '1';
    avCol.appendChild(field('Avatar text', avText));
    avRow.append(avPreview, avCol, pickImg);
    body.appendChild(avRow);

    const nameIn = textInput(acc.name);
    const tagIn = textInput(acc.tag, 'e.g. work / alt');
    body.append(field('Name', nameIn), field('Tag', tagIn));

    // proxy
    const proxyIn = textInput(raw, '127.0.0.1:7890 or socks5://user:pass@host:1080');
    const testBtn = el('button', 'ghost', 'Test');
    const scanBtn = el('button', 'ghost', 'Scan Clash');
    const proxyRow = el('div', 'inline');
    proxyRow.append(proxyIn, testBtn, scanBtn);
    const result = el('div', 'result');
    body.append(field('Proxy', proxyRow), result);

    // ── region ─────────────────────────────────────────────
    const regionSel = document.createElement('select');
    regionSel.className = 'proxy-kind';
    regionSel.style.cssText = 'width:100%;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--panel-2);color:var(--text)';

    const poolInfo = el('div', 'hint', 'checking pool…');
    const refreshBtn = el('button', 'ghost', 'Refresh exits');
    const diagBtn = el('button', 'ghost', 'Run check');
    const copyBtn = el('button', 'ghost', 'Copy state');
    const poolRow = el('div', 'inline');
    poolRow.append(poolInfo, refreshBtn, diagBtn, copyBtn);
    poolInfo.style.flex = '1';

    const diagBox = el('div', 'result');
    body.append(field('Region', regionSel), poolRow, diagBox);

    // ── browser session sync ───────────────────────────────
    // The browser is no longer chosen here. Connect asks for it in its own
    // popup and remembers the answer on the account, so this section only
    // reports what is stored and lets the user drop it.
    const syncInfo = el('div', 'hint', 'memeriksa sesi tersimpan…');
    const loginInfo = el('div', 'hint', '');
    const syncClearBtn = el('button', 'ghost', 'Hapus sesi');
    const syncRow = el('div', 'inline');
    syncRow.append(loginInfo, syncClearBtn);
    loginInfo.style.flex = '1';
    const syncResult = el('div', 'result');
    body.append(field('Browser session', syncRow), syncInfo, syncResult);

    const paintLoginBrowser = async () => {
      let ref = '';
      try {
        const list = await window.api.list();
        const fresh = list.find((a) => a.id === id);
        ref = String((fresh && fresh.loginBrowser) || (acc && acc.loginBrowser) || '');
      } catch {}
      if (!ref) {
        loginInfo.textContent = 'Browser login: belum dipilih, ditanya saat Connect.';
        return;
      }
      const [bid, ...rest] = ref.split('|');
      loginInfo.textContent = `Browser login: ${bid} · profil ${rest.join('|')}`;
    };

    const paintSync = async () => {
      const snap = await window.api.syncStatus(id);
      if (!snap) {
        syncInfo.textContent = 'Belum ada sesi yang disinkronkan.';
        return;
      }
      const top = snap.domains.slice(0, 6).map((d) => `${d.domain} (${d.count})`).join(', ');
      const when = snap.harvestedAt ? new Date(snap.harvestedAt).toLocaleString() : '?';
      syncInfo.textContent = `${snap.cookies} cookie dari ${snap.domains.length} domain · ${snap.browserName || snap.browser}/${snap.profile} · ${when}${top ? ' · ' + top : ''}`;
    };

    (async () => {
      await paintLoginBrowser();
      await paintSync();
    })();

    syncClearBtn.addEventListener('click', async () => {
      syncClearBtn.disabled = true;
      try {
        await window.api.syncClear(id);
        syncResult.textContent = 'sesi tersimpan dihapus.';
        await paintSync();
        reloadAccount(id);
      } finally {
        syncClearBtn.disabled = false;
      }
    });

    const regions = await window.api.regions();
    for (const r of regions) {
      const o = document.createElement('option');
      o.value = r.id;
      o.textContent = r.label;
      if ((acc.region || 'direct') === r.id) o.selected = true;
      regionSel.appendChild(o);
    }

    const currentRegion = () => regions.find((r) => r.id === regionSel.value) || regions[0];

    async function paintPool() {
      const r = currentRegion();
      if (!r.cc) {
        poolInfo.className = 'hint';
        poolInfo.textContent = 'Direct — no exit pool, traffic uses the system connection.';
        refreshBtn.disabled = true;
        return;
      }
      refreshBtn.disabled = false;
      const st = await window.api.poolStatus();
      const bucket = st[r.cc];
      // Subscription configs are a second, usually steadier source for the same
      // country. Show them next to the scraped pool so "0 exits" is not the whole
      // story when a core can still serve the account.
      let cfgs = 0;
      try {
        const cs = await window.api.coreStatus();
        cfgs = (cs && cs.perCC && cs.perCC[r.cc]) || 0;
      } catch {}
      const cfgBit = cfgs ? ` · ${cfgs} cfg di core` : '';
      if (!bucket || !bucket.count) {
        poolInfo.className = cfgs ? 'result' : 'result bad';
        poolInfo.textContent = cfgs
          ? `Belum ada exit ${r.cc} terverifikasi · ${cfgs} cfg di core (diverifikasi saat akun dibuka)`
          : `No verified ${r.cc} exit yet. Click Refresh.`;
      } else {
        const mins = Math.round((bucket.ageMs || 0) / 60000);
        poolInfo.className = bucket.fresh && !bucket.stale ? 'result ok' : 'result';
        poolInfo.textContent =
          `${bucket.count} ${r.cc} exit(s) · ${mins} min old` +
          (bucket.stale ? ' · last refresh found none, keeping these' : '') +
          (bucket.dropped ? ` · ${bucket.dropped} refused` : '') +
          cfgBit;
      }
    }

    refreshBtn.addEventListener('click', async () => {
      const r = currentRegion();
      if (!r.cc) return;
      refreshBtn.disabled = true;
      const un = window.api.onPoolProgress((p) => {
        if (p.phase === 'fetch') poolInfo.textContent = `Fetching ${r.cc} lists…`;
        if (p.phase === 'fetched') poolInfo.textContent = `${p.candidates} candidates, testing sockets…`;
        if (p.phase === 'alive') poolInfo.textContent = `${p.alive} alive, verifying exit country…`;
        if (p.phase === 'verify') poolInfo.textContent = `Verifying ${p.done}/${p.total} · ${p.hits} confirmed`;
        if (p.phase === 'empty') poolInfo.textContent = `Nothing new confirmed · keeping ${p.kept} previous`;
      });
      try {
        const out = await window.api.poolRefresh(r.cc);
        if (out.verified) {
          diagBox.className = 'result ok';
          diagBox.textContent = `${out.verified} confirmed ${r.cc} exit(s).`;
        } else if (out.kept) {
          diagBox.className = 'result';
          diagBox.textContent = `Nothing new confirmed (${out.candidates} candidates / ${out.alive} alive). Keeping ${out.kept} previous exit(s).`;
        } else {
          diagBox.className = 'result bad';
          diagBox.textContent = `0 confirmed from ${out.candidates} candidates / ${out.alive} alive. Free lists are thin; try again in a few minutes.`;
        }
      } finally {
        un();
        refreshBtn.disabled = false;
        paintPool();
      }
    });

    diagBtn.addEventListener('click', async () => {
      diagBox.className = 'result';
      diagBox.textContent = 'Checking…';
      const d = await window.api.diag(id);
      diagBox.textContent = '';
      diagBox.className = d.ok ? 'result ok' : 'result bad';
      for (const c of d.checks || []) {
        const line = el('div', c.pass ? 'ok' : 'bad', `${c.pass ? 'PASS' : 'FAIL'}  ${c.name} — ${c.detail}`);
        diagBox.appendChild(line);
      }
    });

    copyBtn.addEventListener('click', async () => {
      const snap = await window.api.snapshot(id);
      await window.api.copy(JSON.stringify(snap, null, 2));
      copyBtn.textContent = 'Copied';
      setTimeout(() => (copyBtn.textContent = 'Copy state'), 1400);
    });

    regionSel.addEventListener('change', paintPool);
    paintPool();

    testBtn.addEventListener('click', async () => {
      result.className = 'result';
      result.textContent = 'Testing…';
      const r = await window.api.testProxy(proxyIn.value);
      if (r.ok) {
        result.className = 'result ok';
        result.textContent = `OK · ${r.ms} ms · ${r.protocol} · exit ${r.ip} ${r.country}`;
      } else {
        result.className = 'result bad';
        result.textContent = `Failed · ${r.error}`;
      }
    });

    scanBtn.addEventListener('click', async () => {
      result.className = 'result';
      result.textContent = 'Scanning 7890–7899…';
      const found = await window.api.scanProxy();
      if (!found.length) {
        result.className = 'result bad';
        result.textContent = 'No local proxy port found.';
        return;
      }
      result.className = 'result ok';
      result.textContent = `Found ${found.length} port(s) — click to fill:`;
      const chips = el('div', 'chips');
      for (const f of found) {
        const chip = el('button', 'chip', `${f.port} · ${f.protocol}`);
        chip.addEventListener('click', () => {
          proxyIn.value = `${f.protocol}://127.0.0.1:${f.port}`;
        });
        chips.appendChild(chip);
      }
      result.appendChild(chips);
    });

    // actions
    const actions = el('div', 'actions');
    const del = el('button', 'danger left', 'Delete');
    del.addEventListener('click', async () => {
      if (!confirm(`Delete ${acc.name}? Its isolated data is wiped.`)) return;
      await window.api.remove(id);
      if (state.active === id) {
        state.active = null;
        $('view').textContent = '';
        $('title').textContent = 'No account selected';
        showStatus('');
      }
      hideModal();
      refresh();
    });

    const shortcut = el('button', 'ghost', 'Desktop shortcut');
    shortcut.addEventListener('click', async () => {
      const r = await window.api.shortcut(id);
      if (!r.ok) alert('Could not create shortcut');
    });

    const save = el('button', 'primary', 'Save');
    save.addEventListener('click', async () => {
      if (avatar.type === 'text' || !avatar.value) {
        avatar = { type: 'text', value: (avText.value || nameIn.value).slice(0, 2) };
      }
      await window.api.update(id, {
        name: nameIn.value,
        tag: tagIn.value,
        avatar,
        proxy: proxyIn.value,
        region: regionSel.value,
      });
      hideModal();
      await refresh();
      if (state.active === id) openAccount(id);
    });

    const cancel = el('button', 'ghost', 'Cancel');
    cancel.addEventListener('click', hideModal);

    actions.append(del, shortcut, cancel, save);
    body.appendChild(actions);
  });
}

async function openSettings() {
  const s = await window.api.settings();
  showModal('Settings', (body) => {
    const theme = document.createElement('select');
    theme.className = 'proxy-kind';
    for (const t of ['system', 'dark', 'light']) {
      const o = document.createElement('option');
      o.value = t;
      o.textContent = t;
      if ((s.theme || 'system') === t) o.selected = true;
      theme.appendChild(o);
    }
    theme.style.cssText = 'width:100%;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--panel-2);color:var(--text)';

    const dirRow = el('div', 'inline');
    const dirLabel = el('div', 'hint', s.downloads || 'system Downloads folder');
    dirLabel.style.flex = '1';
    const pickDir = el('button', 'ghost', 'Choose…');
    pickDir.addEventListener('click', async () => {
      const d = await window.api.pickDownloadDir();
      if (d) dirLabel.textContent = d;
      dirLabel.dataset.value = d || '';
    });
    dirRow.append(dirLabel, pickDir);

    // Google offers a passkey on its sign-in page. Windows refuses the platform
    // authenticator for an unsigned exe, so the popup gets the native "insert
    // your security key" dialog with no way past it. With this on, the popup
    // reports no authenticator and Google falls back to a password.
    const passkeyRow = el('div', 'inline');
    const passkeyBox = document.createElement('input');
    passkeyBox.type = 'checkbox';
    passkeyBox.checked = s.noPasskey !== false;
    const passkeyLabel = el('div', 'hint', 'Login Google pakai password (matikan passkey)');
    passkeyLabel.style.flex = '1';
    passkeyRow.append(passkeyBox, passkeyLabel);

    // Google blocks its sign-in inside an embedded browser ("this browser or app
    // may not be secure"), so the real login has to happen in an installed
    // browser and be pulled back with "Sinkron dari browser".
    const browserRow = el('div', 'inline');
    const browserBox = document.createElement('input');
    browserBox.type = 'checkbox';
    browserBox.checked = s.loginInBrowser !== false;
    const browserLabel = el('div', 'hint', 'Login Google di browser asli (Brave/Edge/Chrome)');
    browserLabel.style.flex = '1';
    browserRow.append(browserBox, browserLabel);

    body.append(
      field('Theme', theme),
      field('Download folder', dirRow),
      field('Google sign-in', passkeyRow),
      field('Popup login', browserRow)
    );

    // ── bundled / own exits ────────────────────────────────
    const seedBox = el('div', 'seedbox');
    const seedHint = el('div', 'hint', 'loading exits…');
    const coreHint = el('p', 'hint', 'Config langganan: belum dimuat.');
    seedBox.append(seedHint, coreHint);

    const seedRow = el('div', 'inline');
    const openSeed = el('button', 'ghost', 'Buka proxies.txt');
    const reloadSeed = el('button', 'ghost', 'Reload seed');
    const reloadCore = el('button', 'ghost', 'Tarik config baru');
    const refreshAll = el('button', 'ghost', 'Top up semua');
    seedRow.append(openSeed, reloadSeed, reloadCore, refreshAll);

    function paintCore(info) {
      const c = info.core;
      if (!c) {
        coreHint.className = 'hint';
        coreHint.textContent = 'Config langganan: core tidak tersedia.';
        return;
      }
      const cfg = c.configs ? `${c.configs} config` : 'belum ada config';
      const live = c.verified ? `${c.verified} negara terverifikasi` : 'belum ada yang terverifikasi';
      coreHint.className = c.verified ? 'hint' : 'hint';
      coreHint.textContent = `Config langganan: ${cfg} di ${c.countries} negara · ${live} · ${c.running} core jalan`;
    }

    async function paintSeeds() {
      const info = await window.api.seedInfo();
      seedHint.className = 'hint';
      seedHint.textContent = `${info.bundledLines} baris bawaan · ${info.ownLines} baris punyamu · ${info.own}`;
      paintCore(info);
      for (const old of [...seedBox.querySelectorAll('.seedrow')]) old.remove();
      for (const r of info.rows) {
        const row = el('div', 'seedrow');
        const name = el('span', 'seedname', `${r.cc} ${r.label}${r.thin ? ' · tipis' : ''}`);
        // cfg = configs the subscription core holds for this country. Having them
        // is not the same as a verified exit; only a live trace proves the country.
        const cfgBit = r.configs ? ` · ${r.configs} cfg` : '';
        const stat = el(
          'span',
          r.live || r.configs ? 'result ok' : 'result bad',
          `${r.live} exit · ${r.seeds} seed${cfgBit}${r.stale ? ' · stale' : ''}`,
        );
        stat.style.padding = '2px 8px';
        const go = el('button', 'ghost', 'Refresh');
        go.addEventListener('click', async () => {
          go.disabled = true;
          stat.textContent = 'fetching…';
          stat.className = 'result';
          try {
            const out = await window.api.poolRefresh(r.cc);
            stat.textContent = `${out.verified || 0} baru · ${(out.entries || []).length} total`;
            stat.className = out.verified || out.kept ? 'result ok' : 'result bad';
          } finally {
            go.disabled = false;
          }
        });
        // "N cfg" only means the core holds configs for this country. Whether any of
        // them actually exits from there is a different question — this button asks it.
        const test = el('button', 'ghost', 'Uji');
        test.disabled = !r.configs;
        test.addEventListener('click', async () => {
          test.disabled = true;
          stat.textContent = 'menguji tunnel… (±30 detik)';
          stat.className = 'result';
          try {
            const out = await window.api.coreVerify(r.cc);
            if (out && out.cc) {
              stat.textContent = `${out.ip} · ${out.cc} cocok · ${out.ms} ms`;
              stat.className = 'result ok';
            } else {
              stat.textContent = `tidak ada config ${r.cc} yang menjawab`;
              stat.className = 'result bad';
              // A failed probe leaves a core burning ~80 MB for nothing. Kill it;
              // a successful one stays so the account opens without re-verifying.
              window.api.coreStop(r.cc).catch(() => {});
            }
          } catch (e) {
            stat.textContent = `gagal uji: ${e && e.message ? e.message : e}`;
            stat.className = 'result bad';
          } finally {
            test.disabled = !r.configs;
          }
        });
        row.append(name, stat, test, go);
        seedBox.appendChild(row);
      }
      return info;
    }

    openSeed.addEventListener('click', async () => {
      const r = await window.api.seedOpen();
      if (!r.ok && r.error) alert(r.error);
      seedHint.textContent = `Diedit? simpan lalu klik Reload seed. ${r.path}`;
    });
    reloadSeed.addEventListener('click', async () => {
      const info = await window.api.seedReload();
      seedHint.textContent = `Seed dibaca ulang · ${info.bundledLines + info.ownLines} baris`;
    });
    reloadCore.addEventListener('click', async () => {
      reloadCore.disabled = true;
      coreHint.className = 'hint';
      coreHint.textContent = 'Menarik config langganan… (bisa 10-20 detik)';
      try {
        const out = await window.api.coreReload();
        if (out && out.error) {
          coreHint.className = 'result bad';
          coreHint.textContent = `Gagal tarik config: ${out.error}`;
          return;
        }
        // Re-read the seed rows so the per-country "cfg" counts match the fresh parse.
        await paintSeeds();
      } catch (e) {
        coreHint.className = 'result bad';
        coreHint.textContent = `Gagal tarik config: ${e && e.message ? e.message : e}`;
      } finally {
        reloadCore.disabled = false;
      }
    });
    refreshAll.addEventListener('click', async () => {
      refreshAll.disabled = true;
      try {
        const info = await window.api.seedInfo();
        for (const r of info.rows) {
          seedHint.textContent = `Top up ${r.cc}…`;
          await window.api.poolRefresh(r.cc).catch(() => {});
        }
        await paintSeeds();
      } finally {
        refreshAll.disabled = false;
      }
    });

    body.append(field('Exit proxies', seedBox), seedRow);
    paintSeeds().catch(() => {
      seedHint.className = 'result bad';
      seedHint.textContent = 'gagal baca daftar exit';
    });

    const note = el('p', 'hint');
    note.textContent =
      'Each account keeps its own cookies and storage. Proxy credentials are encrypted with Windows DPAPI.';
    body.appendChild(note);

    const actions = el('div', 'actions');
    const save = el('button', 'primary', 'Save');
    save.addEventListener('click', async () => {
      await window.api.saveSettings({
        theme: theme.value,
        downloads: dirLabel.dataset.value || s.downloads || '',
        noPasskey: passkeyBox.checked,
        loginInBrowser: browserBox.checked,
      });
      hideModal();
    });
    actions.appendChild(save);
    body.appendChild(actions);
  });
}

/* ---------- wiring ---------- */

$('search').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderList();
});

// Electron renderer has no window.prompt(), so the name is asked in the modal.
$('add').addEventListener('click', () => {
  showModal('New account', async (body) => {
    const fallback = `Account ${state.accounts.length + 1}`;
    const nameIn = textInput(fallback);
    body.appendChild(field('Name', nameIn));

    // Default is a coin flip, not a fixed country. The picker favours countries
    // that currently hold a live exit, so a fresh account is not born dead.
    const regionSel = document.createElement('select');
    regionSel.className = 'proxy-kind';
    regionSel.style.cssText =
      'width:100%;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--panel-2);color:var(--text)';
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = 'Acak / random (recommended)';
    autoOpt.selected = true;
    regionSel.appendChild(autoOpt);

    const directOpt = document.createElement('option');
    directOpt.value = 'direct';
    directOpt.textContent = 'Tanpa proxy — pakai IP sendiri';
    regionSel.appendChild(directOpt);

    const regions = (await window.api.regions()).filter((r) => r.signup);
    for (const r of regions) {
      const o = document.createElement('option');
      o.value = r.id;
      o.textContent = `${r.label}${r.thin ? ' · pool tipis' : ''}`;
      regionSel.appendChild(o);
    }
    body.appendChild(field('Negara', regionSel));

    const hint = el('div', 'hint', 'Negara dipakai untuk exit IP + locale + timezone + Accept-Language sekaligus.');
    body.appendChild(hint);

    regionSel.addEventListener('change', () => {
      hint.textContent =
        regionSel.value === 'direct'
          ? 'Tanpa proxy: koneksi keluar lewat jaringan aslimu. Pilihan ini dihormati — tidak akan diganti otomatis.'
          : 'Negara dipakai untuk exit IP + locale + timezone + Accept-Language sekaligus.';
    });

    const actions = el('div', 'actions');
    const cancel = el('button', 'ghost', 'Cancel');
    const create = el('button', 'primary', 'Create');

    const submit = async () => {
      hideModal();
      const acc = await window.api.add(nameIn.value.trim() || fallback, regionSel.value);
      await refresh();
      await openAccount(acc.id);
      if (acc.picked === 'direct') {
        showStatus('Tanpa proxy · koneksi pakai jaringan asli');
      } else if (acc.picked) {
        showStatus(
          `${acc.regionLabel || acc.picked.toUpperCase()} dipilih · exit sedang diisi di background`,
        );
      }
    };

    cancel.addEventListener('click', hideModal);
    create.addEventListener('click', submit);
    nameIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });

    actions.append(cancel, create);
    body.appendChild(actions);
    nameIn.focus();
    nameIn.select();
  });
});

$('settings').addEventListener('click', openSettings);
$('modalClose').addEventListener('click', hideModal);
$('modal').addEventListener('click', (e) => {
  if (e.target.id === 'modal') hideModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (pickState) {
      closePick(true);
      return;
    }
    hideModal();
    if (state.fullscreen) {
      state.fullscreen = false;
      window.api.fullscreen(false);
    }
  }
});

$('reload').addEventListener('click', () => {
  if (state.view) state.view.reload();
});

$('full').addEventListener('click', async () => {
  state.fullscreen = !state.fullscreen;
  await window.api.fullscreen(state.fullscreen);
});

/* ---------- self update ---------- */
// Only the states a person can act on are shown. 'checking', 'current' and
// 'unsupported' stay quiet on purpose — the portable exe can never update and a
// banner about that would just be noise on every launch.
let updateDismissed = '';

function renderUpdate(st) {
  const box = $('update');
  if (!box) return;
  const go = $('updateGo');
  const text = $('updateText');
  if (!st) {
    box.classList.add('hidden');
    return;
  }
  const ver = st.version ? ` ${st.version}` : '';

  if (st.status === 'available') {
    if (updateDismissed === st.version) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    text.textContent = `Versi baru${ver} tersedia.`;
    go.textContent = 'Download';
    go.dataset.act = 'download';
    go.disabled = false;
    go.classList.remove('hidden');
    return;
  }

  if (st.status === 'downloading') {
    box.classList.remove('hidden');
    text.textContent = `Mengunduh${ver} · ${Math.round(st.percent || 0)}%`;
    go.classList.add('hidden');
    return;
  }

  if (st.status === 'ready') {
    box.classList.remove('hidden');
    text.textContent = `Versi${ver || ' baru'} siap. Restart untuk pakai.`;
    go.textContent = 'Restart';
    go.dataset.act = 'install';
    go.disabled = false;
    go.classList.remove('hidden');
    return;
  }

  if (st.status === 'error') {
    // A failed check is not worth interrupting anyone for; it retries itself.
    box.classList.add('hidden');
    return;
  }

  box.classList.add('hidden');
}

$('updateGo').addEventListener('click', async () => {
  const act = $('updateGo').dataset.act;
  $('updateGo').disabled = true;
  try {
    if (act === 'install') await window.api.updateInstall();
    else await window.api.updateDownload();
  } catch (e) {
    showStatus(String(e && e.message ? e.message : e), true);
  }
});

$('updateLater').addEventListener('click', async () => {
  const st = await window.api.updateState();
  updateDismissed = (st && st.version) || '';
  renderUpdate(null);
});

window.api.onUpdate(renderUpdate);

window.MuseApp = {
  state,
  el,
  avatarNode,
  textInput,
  field,
  showModal,
  hideModal,
  showToast,
  refresh,
  renderList,
  openAccount,
  reloadAccount,
  openSettings,
  switchView,
  showStatus,
};

(async function boot() {
  await refresh();
  const savedNav = (() => {
    try { return localStorage.getItem('muse.nav') || 'accounts'; } catch { return 'accounts'; }
  })();
  if (savedNav && savedNav !== 'accounts') switchView(savedNav);
  const b = await window.api.boot();
  if (b.account) await openAccount(b.account);
  if (b.fullscreen) {
    state.fullscreen = true;
    window.api.fullscreen(true);
  }
  // Covers the case where the check already finished before this window existed.
  try {
    const st = await window.api.updateState();
    if (st && st.status !== 'idle') renderUpdate(st);
  } catch {}
})();
