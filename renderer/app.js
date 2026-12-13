const $ = (id) => document.getElementById(id);

const state = {
  accounts: [],
  active: null,
  query: '',
  view: null,
  fullscreen: false,
};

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
    sub.textContent = acc.tag || (acc.hasProxy ? acc.proxy.split('@').pop() : 'direct');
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
  const res = await window.api.activate(id);
  if (!res.ok) return showStatus(res.error || 'Failed to open', true);

  state.active = id;
  renderList();
  $('title').textContent = acc.name;
  showStatus(res.proxy ? `proxy: ${res.proxy}` : 'proxy: system');

  const host = $('view');
  host.textContent = '';
  const wv = document.createElement('webview');
  wv.setAttribute('partition', res.partition);
  wv.setAttribute('allowpopups', 'true');
  wv.setAttribute('src', res.url);
  wv.addEventListener('did-fail-load', (e) => {
    if (e.isMainFrame && e.errorCode !== -3) showStatus(`load failed: ${e.errorDescription}`, true);
  });
  state.view = wv;
  host.appendChild(wv);
}

/* ---------- modal ---------- */

function showModal(title, build) {
  $('modalTitle').textContent = title;
  const body = $('modalBody');
  body.textContent = '';
  // Unhide first: focus() inside build() is a no-op on a display:none subtree.
  $('modal').classList.remove('hidden');
  build(body);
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

  showModal(`Account · ${acc.name}`, (body) => {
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

    body.append(field('Theme', theme), field('Download folder', dirRow));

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
  showModal('New account', (body) => {
    const fallback = `Account ${state.accounts.length + 1}`;
    const nameIn = textInput(fallback);
    body.appendChild(field('Name', nameIn));

    const actions = el('div', 'actions');
    const cancel = el('button', 'ghost', 'Cancel');
    const create = el('button', 'primary', 'Create');

    const submit = async () => {
      hideModal();
      const acc = await window.api.add(nameIn.value.trim() || fallback);
      await refresh();
      await openAccount(acc.id);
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

(async function boot() {
  await refresh();
  const b = await window.api.boot();
  if (b.account) await openAccount(b.account);
  if (b.fullscreen) {
    state.fullscreen = true;
    window.api.fullscreen(true);
  }
})();
