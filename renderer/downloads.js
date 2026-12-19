/* Download center: cross-account media grid, selection, queue progress. */
(function () {
  const $ = (id) => document.getElementById(id);
  const dl = {
    items: [],
    accounts: [],
    filter: 'all',
    selected: new Set(),
    scanning: false,
    dir: '',
    status: {},
    rows: new Map(), // queue id -> { el, bar, state, name }
  };

  const keyOf = (it) => `${it.accountId}|${it.url}`;
  const fmtBytes = (n) => {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
    return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };
  const accName = (id) => {
    const row = dl.accounts.find((a) => a.id === Number(id));
    return row ? row.name : `Akun ${id}`;
  };
  const visibleItems = () => (dl.filter === 'all' ? dl.items : dl.items.filter((it) => Number(it.accountId) === Number(dl.filter)));

  async function load() {
    try {
      const res = await window.api.mediaList();
      dl.items = res.items || [];
      dl.accounts = res.accounts || [];
      dl.dir = res.dir || '';
      const valid = new Set(dl.items.map(keyOf));
      for (const k of [...dl.selected]) if (!valid.has(k)) dl.selected.delete(k);
      if (dl.filter !== 'all' && !dl.accounts.some((a) => Number(a.id) === Number(dl.filter))) dl.filter = 'all';
      render();
    } catch (e) {
      window.MuseApp?.showToast('Gagal memuat indeks media: ' + String(e.message || e), 'bad');
    }
  }

  function render() {
    renderFilters();
    renderGrid();
    renderFoot();
    const total = dl.items.length;
    const info = $('sideDlInfo');
    if (info) info.textContent = `${total} media dari ${dl.accounts.filter((a) => a.count).length} akun · folder: ${dl.dir || 'Downloads/Muse'}`;
    const sub = $('dlSubtitle');
    if (sub) sub.textContent = `${total} media tersimpan di indeks · ${dl.dir || 'Downloads/Muse'}`;
  }

  function renderFilters() {
    const box = $('dlFilters');
    box.textContent = '';
    const all = document.createElement('button');
    all.className = 'chip' + (dl.filter === 'all' ? ' active' : '');
    all.textContent = `Semua (${dl.items.length})`;
    all.addEventListener('click', () => {
      dl.filter = 'all';
      render();
    });
    box.appendChild(all);
    for (const a of dl.accounts) {
      const b = document.createElement('button');
      b.className = 'chip' + (Number(dl.filter) === Number(a.id) ? ' active' : '');
      b.textContent = `${a.name} (${a.count})`;
      b.title = `Filter media dari ${a.name}`;
      b.addEventListener('click', () => {
        dl.filter = a.id;
        render();
      });
      box.appendChild(b);
    }
  }

  function placeholder(text) {
    const ph = document.createElement('span');
    ph.className = 'ph-icon';
    ph.textContent = text;
    return ph;
  }

  function buildThumb(it) {
    const thumb = document.createElement('div');
    thumb.className = 'dl-thumb';
    const url = String(it.url || '');
    const canImg = it.kind === 'image' && (/^https?:/i.test(url) || (/^data:image\//i.test(url) && url.length < 600000));
    const canVid = it.kind === 'video' && /^https?:/i.test(url);
    let media = null;
    const fail = () => {
      if (media) media.remove();
      thumb.appendChild(placeholder(it.kind === 'video' ? 'VIDEO' : 'FOTO'));
    };
    if (canImg) {
      media = document.createElement('img');
      media.loading = 'lazy';
      media.alt = '';
      media.addEventListener('error', fail);
      media.src = url;
      thumb.appendChild(media);
    } else if (canVid) {
      media = document.createElement('video');
      media.muted = true;
      media.preload = 'metadata';
      media.addEventListener('error', fail);
      media.src = url;
      thumb.appendChild(media);
    } else {
      thumb.appendChild(placeholder(it.kind === 'video' ? 'VIDEO' : 'FOTO'));
    }
    const tag = document.createElement('span');
    tag.className = 'kindtag';
    tag.textContent = it.kind === 'video' ? (it.url.startsWith('blob:') ? 'blob · video' : 'video') : (it.url.startsWith('blob:') ? 'blob · foto' : 'foto');
    thumb.appendChild(tag);
    const chkWrap = document.createElement('label');
    chkWrap.className = 'dl-check';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = dl.selected.has(keyOf(it));
    chk.addEventListener('click', (e) => e.stopPropagation());
    chk.addEventListener('change', () => {
      if (chk.checked) dl.selected.add(keyOf(it));
      else dl.selected.delete(keyOf(it));
      card.classList.toggle('sel', chk.checked);
      renderFoot();
    });
    chkWrap.appendChild(chk);
    thumb.appendChild(chkWrap);

    const card = document.createElement('div');
    card.className = 'dl-card' + (chk.checked ? ' sel' : '');
    card.appendChild(thumb);
    const body = document.createElement('div');
    body.className = 'dl-card-body';
    const name = document.createElement('div');
    name.className = 'dl-name';
    name.textContent = it.name || (it.kind === 'video' ? 'video' : 'foto');
    name.title = it.name || it.url;
    const meta = document.createElement('div');
    meta.className = 'dl-meta';
    const acc = document.createElement('span');
    acc.className = 'dl-acc';
    acc.textContent = it.accountName || accName(it.accountId);
    acc.title = acc.textContent;
    const dims = document.createElement('span');
    dims.textContent = it.w && it.h ? `${it.w}×${it.h}` : (it.url.startsWith('blob:') ? 'blob' : it.url.startsWith('data:') ? 'data' : 'media');
    meta.append(acc, dims);
    body.append(name, meta);
    const st = dl.status[keyOf(it)];
    if (st) {
      const line = document.createElement('div');
      line.className = 'dl-card-status' + (st.cls ? ' ' + st.cls : '');
      line.textContent = st.text;
      body.appendChild(line);
    }
    card.appendChild(body);
    card.addEventListener('click', () => {
      chk.checked = !chk.checked;
      chk.dispatchEvent(new Event('change'));
    });
    return card;
  }

  function renderGrid() {
    const grid = $('dlGrid');
    grid.textContent = '';
    const items = visibleItems();
    if (!items.length) {
      const box = document.createElement('div');
      box.className = 'dl-empty';
      const b = document.createElement('b');
      b.textContent = dl.items.length ? 'Tidak ada media untuk filter ini' : 'Belum ada media di indeks';
      const p = document.createElement('p');
      p.style.margin = '0';
      p.textContent = dl.items.length
        ? 'Pilih filter lain atau scan ulang akun.'
        : 'Buka akun yang sudah login, lalu tekan "Scan semua akun" atau "Halaman ini".';
      box.append(b, p);
      grid.appendChild(box);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const it of items) frag.appendChild(buildThumb(it));
    grid.appendChild(frag);
  }

  function renderFoot() {
    const vis = visibleItems();
    const selCount = vis.filter((it) => dl.selected.has(keyOf(it))).length;
    const totalSel = dl.selected.size;
    $('dlCount').textContent = `${vis.length} media ditampilkan · ${totalSel} dipilih (${dl.items.length} total)`;
    const all = $('dlSelectAll');
    all.checked = vis.length > 0 && selCount === vis.length;
    all.indeterminate = selCount > 0 && selCount < vis.length;
    $('dlSelectedBtn').disabled = totalSel === 0;
    $('dlAllBtn').disabled = vis.length === 0;
  }

  function setStatus(text, hide) {
    const s = $('dlStatus');
    if (hide || !text) {
      s.classList.add('hidden');
      s.textContent = '';
      return;
    }
    s.classList.remove('hidden');
    s.textContent = text;
  }

  function toPayload(list) {
    return list.map((it) => ({
      url: it.url,
      kind: it.kind,
      name: it.name,
      accountId: it.accountId,
    }));
  }

  async function queueDownload(list, reason) {
    if (!list.length) {
      window.MuseApp?.showToast('Tidak ada media untuk diunduh.', 'bad');
      return;
    }
    setStatus(`Mengantre ${list.length} media (${reason})…`);
    const res = await window.api.mediaDownload(toPayload(list));
    window.MuseApp?.showToast(`${res.queued || 0} media masuk antrean download.`, 'ok');
  }

  async function scanAll() {
    if (dl.scanning) return;
    dl.scanning = true;
    $('dlScan').disabled = true;
    $('dlScanPage').disabled = true;
    setStatus('Menyiapkan scan semua akun…');
    try {
      const res = await window.api.mediaScanAll();
      await load();
      const results = res.results || [];
      const added = results.reduce((s, r) => s + (r.added || 0), 0);
      const errs = results.filter((r) => r.error);
      let msg = `Scan selesai: ${added} media baru · ${dl.items.length} total`;
      if (errs.length) {
        const detail = errs.map((r) => `${accName(r.accountId)}: ${r.error}`).join(' | ');
        msg += ` · ${errs.length} akun gagal (${detail.slice(0, 160)})`;
      }
      setStatus(msg);
      window.MuseApp?.showToast(`Scan selesai · +${added} media`, 'ok');
    } catch (e) {
      setStatus('Scan gagal: ' + String(e.message || e));
      window.MuseApp?.showToast('Scan gagal: ' + String(e.message || e), 'bad');
    } finally {
      dl.scanning = false;
      $('dlScan').disabled = false;
      $('dlScanPage').disabled = false;
    }
  }

  async function scanPage(opts = {}) {
    const active = window.MuseApp?.state?.active;
    if (!active) {
      window.MuseApp?.showToast('Buka akun dulu di tab Akun untuk scan halaman ini.', 'bad');
      return [];
    }
    const before = new Set(dl.items.filter((it) => Number(it.accountId) === Number(active)).map((it) => it.url));
    setStatus('Memindai halaman akun yang sedang terbuka…');
    const res = await window.api.mediaScanPage(active);
    if (!res || !res.ok) {
      setStatus('Scan halaman gagal: ' + ((res && res.error) || 'tidak diketahui'));
      window.MuseApp?.showToast((res && res.error) || 'Scan halaman gagal.', 'bad');
      return [];
    }
    await load();
    const fresh = dl.items.filter((it) => Number(it.accountId) === Number(active) && !before.has(it.url));
    setStatus(`Halaman ini: ${fresh.length} media baru (${res.total || 0} total di akun ${accName(active)}).`);
    if (!opts.download) window.MuseApp?.showToast(`Halaman ini · +${fresh.length} media`, 'ok');
    return fresh;
  }

  async function downloadPage() {
    const fresh = await scanPage({ download: true });
    if (!fresh.length) {
      window.MuseApp?.showToast('Tidak ada media baru di halaman ini.', 'bad');
      return;
    }
    await queueDownload(fresh, 'halaman ini');
  }

  function upsertRow(p) {
    const wrap = $('dlProgressWrap');
    wrap.classList.remove('hidden');
    let row = dl.rows.get(p.id);
    if (!row) {
      const el = document.createElement('div');
      el.className = 'dl-prow';
      const name = document.createElement('span');
      name.className = 'pname';
      name.textContent = p.name || 'media';
      const bar = document.createElement('div');
      bar.className = 'pbar';
      const fill = document.createElement('i');
      bar.appendChild(fill);
      const state = document.createElement('span');
      state.className = 'pstate';
      state.textContent = 'menunggu…';
      el.append(name, bar, state);
      $('dlProgress').appendChild(el);
      row = { el, fill, state, name };
      dl.rows.set(p.id, row);
    }
    const pct = p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : (p.status === 'done' ? 100 : 28);
    row.fill.style.width = pct + '%';
    if (p.status === 'start') {
      row.state.textContent = p.total ? `${fmtBytes(p.received)} / ${fmtBytes(p.total)}` : 'mengunduh…';
      row.el.className = 'dl-prow';
    } else if (p.status === 'done') {
      row.fill.style.width = '100%';
      row.state.textContent = `tersimpan · ${fmtBytes(p.received)}`;
      row.el.className = 'dl-prow done';
    } else if (p.status === 'error') {
      row.state.textContent = p.error || 'gagal';
      row.el.className = 'dl-prow error';
    } else {
      row.state.textContent = p.total ? `${fmtBytes(p.received)} / ${fmtBytes(p.total)}` : 'mengunduh…';
    }
    row.name.textContent = p.name || row.name.textContent;
    const pend = [...dl.rows.values()].filter((r) => !/done|error/.test(r.el.className)).length;
    $('dlQueueInfo').textContent = pend ? `${pend} berjalan/menunggu` : 'selesai';
  }

  function onProgress(p) {
    if (!p) return;
    if (p.phase === 'scan') {
      if (p.status === 'start') {
        const nm = accName(p.accountId);
        setStatus(`Memindai ${nm} (${Number(p.index) + 1}/${p.total})… halaman dibuka tersembunyi, gulir otomatis.`);
      } else if (p.status === 'done') {
        const nm = accName(p.accountId);
        setStatus(p.error
          ? `Scan ${nm} (${Number(p.index) + 1}/${p.total}): ${p.error}`
          : `Scan ${nm} selesai: +${p.added} baru · ${p.total} total (${Number(p.index) + 1}/${p.total})`);
      }
      return;
    }
    if (p.phase === 'download') {
      upsertRow(p);
      const key = `${p.accountId}|${p.url}`;
      if (p.status === 'start') dl.status[key] = { text: 'mengunduh…', cls: '' };
      else if (p.status === 'done') dl.status[key] = { text: 'tersimpan', cls: 'done' };
      else if (p.status === 'error') dl.status[key] = { text: 'gagal: ' + (p.error || ''), cls: 'error' };
      if (p.status === 'done' || p.status === 'error') {
        const card = [...document.querySelectorAll('.dl-card')];
        // cheap refresh: repaint grid on terminal states (queue items are few)
        renderGrid();
        if (p.status === 'done') window.MuseApp?.showToast(`Tersimpan: ${p.name}`, 'ok');
        else window.MuseApp?.showToast(`Gagal: ${p.name} · ${p.error || ''}`, 'bad');
      }
    }
  }

  function wire() {
    $('dlScan').addEventListener('click', scanAll);
    $('dlScanPage').addEventListener('click', () => scanPage());
    $('dlPageBtn').addEventListener('click', downloadPage);
    $('dlOpenDir').addEventListener('click', async () => {
      const r = await window.api.mediaOpenDir();
      if (!r.ok && r.error) window.MuseApp?.showToast('Gagal membuka folder: ' + r.error, 'bad');
    });
    $('sideOpenDir').addEventListener('click', async () => {
      const r = await window.api.mediaOpenDir();
      if (!r.ok && r.error) window.MuseApp?.showToast('Gagal membuka folder: ' + r.error, 'bad');
    });
    $('dlSelectAll').addEventListener('change', (e) => {
      const vis = visibleItems();
      if (e.target.checked) for (const it of vis) dl.selected.add(keyOf(it));
      else for (const it of vis) dl.selected.delete(keyOf(it));
      render();
    });
    $('dlSelectedBtn').addEventListener('click', () => {
      const list = dl.items.filter((it) => dl.selected.has(keyOf(it)));
      queueDownload(list, 'dipilih');
    });
    $('dlAllBtn').addEventListener('click', () => {
      queueDownload(visibleItems(), dl.filter === 'all' ? 'semua' : 'filter akun');
    });
    $('dlClear').addEventListener('click', async () => {
      if (!dl.items.length) return;
      if (!confirm('Bersihkan seluruh indeks media? File yang sudah diunduh tidak ikut terhapus.')) return;
      await window.api.mediaClear();
      dl.selected.clear();
      setStatus('Indeks media dibersihkan.');
      await load();
    });
    window.api.onMediaProgress(onProgress);
    window.onMuseViewChange = (mode) => {
      if (mode === 'downloads') load();
    };
  }

  wire();
  // First paint waits for the accounts list from app.js boot; retry once shortly after.
  setTimeout(() => load(), 150);
  window.MuseDownloads = { load, render, scanAll, scanPage };
})();
