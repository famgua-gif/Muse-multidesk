/* Ruang AI: multi-account / multi-provider sequential team room. */
(function () {
  const $ = (id) => document.getElementById(id);
  const LS_KEY = 'muse.room.v1';
  const MAX_LOG = 240;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const room = {
    participants: [],
    log: [],
    activeId: null,
    running: false,
    stop: false,
    humanQueue: [], // user messages typed while a session is already running
    views: new Map(), // participant id -> webview element
  };

  const uid = (prefix) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const shortOf = (name) => String(name || '?').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'AI';
  const hostOf = (url) => {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  };

  function saveParticipants() {
    try {
      const slim = room.participants.map((p) => ({
        id: p.id,
        kind: p.kind,
        provider: p.provider || '',
        name: p.name,
        short: p.short,
        url: p.url,
        partition: p.partition,
        accountId: p.accountId || null,
        selectors: p.selectors || null,
      }));
      localStorage.setItem(LS_KEY + '.participants', JSON.stringify(slim));
      localStorage.setItem(LS_KEY + '.active', room.activeId || '');
    } catch {}
  }

  function saveLog() {
    try {
      localStorage.setItem(LS_KEY + '.log', JSON.stringify(room.log.slice(-MAX_LOG)));
    } catch {}
  }

  function loadState() {
    try {
      const parts = JSON.parse(localStorage.getItem(LS_KEY + '.participants') || '[]');
      if (Array.isArray(parts)) room.participants = parts.filter((p) => p && p.id && p.url && p.partition);
    } catch {}
    try {
      const log = JSON.parse(localStorage.getItem(LS_KEY + '.log') || '[]');
      if (Array.isArray(log)) room.log = log.slice(-MAX_LOG);
    } catch {}
    try {
      room.activeId = localStorage.getItem(LS_KEY + '.active') || null;
      const topic = localStorage.getItem(LS_KEY + '.topic') || '';
      const mode = localStorage.getItem(LS_KEY + '.mode') || 'debat';
      const rounds = Number(localStorage.getItem(LS_KEY + '.rounds') || 1);
      if ($('roomTopic')) $('roomTopic').value = topic;
      if ($('roomMode')) $('roomMode').value = ['debat', 'kolaborasi', 'revisi'].includes(mode) ? mode : 'debat';
      if ($('roomRounds')) $('roomRounds').value = String(Math.min(6, Math.max(1, rounds || 1)));
    } catch {}
  }

  function saveSettings() {
    try {
      localStorage.setItem(LS_KEY + '.topic', $('roomTopic').value);
      localStorage.setItem(LS_KEY + '.mode', $('roomMode').value);
      localStorage.setItem(LS_KEY + '.rounds', $('roomRounds').value);
    } catch {}
  }

  function kindLabel(p) {
    if (p.kind === 'muse') return 'Akun Muse';
    if (p.kind === 'custom') return 'AI kustom · ' + hostOf(p.url);
    const def = window.MuseRoomAdapters.providerById(p.provider);
    return def ? `AI · ${def.name}` : 'AI';
  }

  function providerLabel(p) {
    if (p.kind === 'muse') return 'Muse';
    const def = window.MuseRoomAdapters.providerById(p.provider);
    return def ? def.name : hostOf(p.url);
  }

  function makeWebview(p) {
    const wv = document.createElement('webview');
    wv.className = 'offstage';
    wv.setAttribute('partition', p.partition);
    wv.setAttribute('allowpopups', 'true');
    wv.setAttribute('src', p.url);
    wv.dataset.pid = p.id;
    wv.addEventListener('did-fail-load', (e) => {
      if (e.isMainFrame && e.errorCode !== -3) {
        window.MuseApp?.showToast(`${p.name}: gagal memuat (${e.errorDescription})`, 'bad');
      }
    });
    room.views.set(p.id, wv);
    $('roomStage').appendChild(wv);
    return wv;
  }

  function showParticipant(id) {
    const p = room.participants.find((x) => x.id === id);
    if (!p) {
      room.activeId = null;
      $('roomEmpty').classList.remove('hidden');
      $('roomActiveName').textContent = 'Belum ada peserta';
      saveParticipants();
      renderParticipants();
      return;
    }
    room.activeId = id;
    for (const [pid, wv] of room.views) {
      wv.classList.toggle('onstage', pid === id);
      wv.classList.toggle('offstage', pid !== id);
    }
    $('roomEmpty').classList.add('hidden');
    $('roomActiveName').textContent = `${p.name} · ${providerLabel(p)}`;
    if (p.kind === 'muse') {
      const acc = window.MuseApp?.state?.accounts?.find((a) => a.id === Number(p.accountId));
      if (acc && acc.region && acc.region !== 'direct') $('roomActiveName').textContent += ` · exit ${String(acc.region).toUpperCase()}`;
    }
    saveParticipants();
    renderParticipants();
  }

  function renderParticipants() {
    const box = $('roomParticipants');
    if (!box) return;
    box.textContent = '';
    $('roomCount').textContent = String(room.participants.length);
    if (!room.participants.length) {
      const hint = document.createElement('div');
      hint.className = 'log-empty';
      hint.textContent = 'Belum ada peserta.';
      box.appendChild(hint);
      return;
    }
    for (const p of room.participants) {
      const row = document.createElement('div');
      row.className = 'participant' + (p.id === room.activeId ? ' active' : '');
      const dot = document.createElement('div');
      dot.className = 'pdot';
      dot.textContent = p.short || shortOf(p.name);
      const meta = document.createElement('div');
      meta.className = 'pmeta';
      const b = document.createElement('b');
      b.textContent = p.name;
      const s = document.createElement('small');
      s.textContent = kindLabel(p);
      meta.append(b, s);
      const btns = document.createElement('div');
      btns.className = 'pbtns';
      const del = document.createElement('button');
      del.textContent = 'Hapus';
      del.title = 'Keluarkan peserta dari ruangan';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        removeParticipant(p.id);
      });
      btns.appendChild(del);
      row.append(dot, meta, btns);
      row.addEventListener('click', () => showParticipant(p.id));
      box.appendChild(row);
    }
  }

  function renderProviders() {
    const box = $('roomAddProviders');
    box.textContent = '';
    for (const def of window.MuseRoomAdapters.PROVIDERS) {
      const b = document.createElement('button');
      b.textContent = def.name;
      b.title = `Tambah ${def.name}`;
      b.addEventListener('click', () => addProvider(def.id));
      box.appendChild(b);
    }
    const custom = document.createElement('button');
    custom.textContent = 'Kustom…';
    custom.title = 'Tambah situs AI lain';
    custom.addEventListener('click', addCustom);
    box.appendChild(custom);
  }

  function addParticipant(p, opts = {}) {
    room.participants.push(p);
    makeWebview(p);
    saveParticipants();
    renderParticipants();
    if (p.kind === 'muse') {
      $('roomActiveName').textContent = `${p.name} · Muse`;
    }
    if (opts.toast !== false) window.MuseApp?.showToast(`${p.name} ditambahkan ke ruangan.`, 'ok');
    showParticipant(p.id);
  }

  function addProvider(pid) {
    const def = window.MuseRoomAdapters.providerById(pid);
    if (!def) return;
    const existing = room.participants.find((p) => p.kind === 'ai' && p.provider === pid);
    if (existing) {
      showParticipant(existing.id);
      window.MuseApp?.showToast(`${def.name} sudah ada di ruangan.`, 'bad');
      return;
    }
    addParticipant({
      id: uid(pid),
      kind: 'ai',
      provider: pid,
      name: def.name,
      short: def.short,
      url: def.url,
      partition: def.partition,
      selectors: null,
    });
  }

  function addCustom() {
    const M = window.MuseApp;
    M.showModal('Tambah AI kustom', (body) => {
      const nameIn = M.textInput('', 'Nama peserta');
      const urlIn = M.textInput('', 'https://contoh.ai/chat');
      const inputIn = M.textInput('', 'opsional: css selector input');
      const sendIn = M.textInput('', 'opsional: css selector tombol kirim');
      const msgIn = M.textInput('', 'opsional: css selector pesan jawaban');
      body.append(
        M.field('Nama', nameIn),
        M.field('URL', urlIn),
        M.field('Selector input', inputIn),
        M.field('Selector tombol kirim', sendIn),
        M.field('Selector jawaban AI', msgIn),
        M.el('div', 'hint', 'Login/sign-in (termasuk Google) dibuka di browser asli seperti Brave agar bisa pilih akun Google yang sudah login di sana; sesinya disalin kembali ke peserta ini.')
      );
      const actions = M.el('div', 'actions');
      const cancel = M.el('button', 'ghost', 'Batal');
      cancel.addEventListener('click', M.hideModal);
      const go = M.el('button', 'primary', 'Tambah');
      go.addEventListener('click', () => {
        const name = nameIn.value.trim() || 'AI Kustom';
        let url = urlIn.value.trim();
        if (!/^https?:\/\//i.test(url)) {
          M.showToast('URL harus diawali http:// atau https://', 'bad');
          return;
        }
        const selectors = {};
        if (inputIn.value.trim()) selectors.input = inputIn.value.trim();
        if (sendIn.value.trim()) selectors.send = sendIn.value.trim();
        if (msgIn.value.trim()) selectors.messages = msgIn.value.trim();
        M.hideModal();
        addParticipant({
          id: uid('custom'),
          kind: 'custom',
          provider: 'custom',
          name,
          short: shortOf(name),
          url,
          partition: `persist:airoom_custom_${Date.now().toString(36)}`,
          selectors: Object.keys(selectors).length ? selectors : null,
        });
      });
      actions.append(cancel, go);
      body.appendChild(actions);
      nameIn.focus();
    });
  }

  async function addMuse() {
    const M = window.MuseApp;
    const accounts = M.state.accounts || [];
    const used = new Set(room.participants.filter((p) => p.kind === 'muse').map((p) => Number(p.accountId)));
    const available = accounts.filter((a) => !used.has(Number(a.id)));
    if (!available.length) {
      M.showToast(accounts.length ? 'Semua akun Muse sudah masuk ruangan.' : 'Belum ada akun Muse. Tambahkan akun dulu di tab Akun.', 'bad');
      return;
    }
    M.showModal('Tambah akun Muse', (body) => {
      const sel = document.createElement('select');
      sel.className = 'select';
      sel.style.width = '100%';
      for (const a of available) {
        const o = document.createElement('option');
        o.value = String(a.id);
        const reg = a.region && a.region !== 'direct' ? ` · ${String(a.region).toUpperCase()}` : ' · direct';
        o.textContent = `${a.name}${reg}`;
        sel.appendChild(o);
      }
      body.appendChild(M.field('Akun', sel));
      body.appendChild(M.el('div', 'hint', 'Akun memakai partisi, cookie, dan proxy yang sama dengan tab Akun. Exit disiapkan saat akun ditambahkan.'));
      const result = M.el('div', 'result');
      body.appendChild(result);
      const actions = M.el('div', 'actions');
      const cancel = M.el('button', 'ghost', 'Batal');
      cancel.addEventListener('click', M.hideModal);
      const go = M.el('button', 'primary', 'Tambah');
      go.addEventListener('click', async () => {
        const acc = available.find((a) => Number(a.id) === Number(sel.value));
        if (!acc) return;
        go.disabled = true;
        result.className = 'result';
        result.textContent = 'Menyiapkan exit & sidik region akun…';
        let warn = '';
        try {
          const act = await window.api.activate(acc.id);
          if (act && act.ok === false) warn = act.error || 'Exit belum siap.';
        } catch (e) {
          warn = String(e && e.message ? e.message : e);
        }
        M.hideModal();
        addParticipant({
          id: uid('muse'),
          kind: 'muse',
          provider: 'muse',
          name: acc.name,
          short: shortOf(acc.name),
          url: 'https://muse.ai/',
          partition: `persist:acc_${acc.id}`,
          accountId: acc.id,
          selectors: null,
        });
        if (warn) M.showToast(`${acc.name}: ${warn}`, 'bad');
      });
      actions.append(cancel, go);
      body.appendChild(actions);
    });
  }

  function removeParticipant(id) {
    if (room.running) {
      window.MuseApp?.showToast('Hentikan sesi sebelum menghapus peserta.', 'bad');
      return;
    }
    const p = room.participants.find((x) => x.id === id);
    if (!p) return;
    const wv = room.views.get(id);
    try { wv && wv.remove(); } catch {}
    room.views.delete(id);
    room.participants = room.participants.filter((x) => x.id !== id);
    if (room.activeId === id) {
      const next = room.participants[0];
      if (next) showParticipant(next.id);
      else showParticipant(null);
    }
    saveParticipants();
    renderParticipants();
  }

  /* ---------- transcript ---------- */
  function renderLog() {
    const box = $('roomLog');
    if (!box) return;
    box.textContent = '';
    if (!room.log.length) {
      const hint = document.createElement('div');
      hint.className = 'log-empty';
      hint.textContent = 'Transkrip sesi akan muncul di sini.';
      box.appendChild(hint);
      return;
    }
    for (const e of room.log) {
      const item = document.createElement('div');
      item.className = 'log-entry' + (e.pending ? ' pending' : '') + (e.error ? ' error' : '') + (e.kind === 'human' ? ' human' : '');
      item.dataset.logId = e.id;
      const head = document.createElement('div');
      head.className = 'log-head';
      const who = document.createElement('span');
      who.className = 'log-who';
      who.textContent = e.who;
      const meta = document.createElement('span');
      meta.className = 'log-meta';
      meta.textContent =
        e.kind === 'human'
          ? 'Kamu'
          : !e.round || e.round < 1
            ? `${modeName(e.mode)} · obrolan`
            : `${modeName(e.mode)} · r${e.round}`;
      head.append(who, meta);
      const text = document.createElement('div');
      text.className = 'log-text';
      text.textContent = e.text || (e.pending ? 'menunggu jawaban…' : '');
      item.append(head, text);
      if (!e.error && e.prompt) {
        const pr = document.createElement('div');
        pr.className = 'log-prompt';
        pr.textContent = e.prompt;
        item.appendChild(pr);
      }
      box.appendChild(item);
    }
    box.scrollTop = box.scrollHeight;
  }

  function updateLiveEntry(entry) {
    const item = $('roomLog')?.querySelector(`[data-log-id="${entry.id}"]`);
    if (!item) {
      renderLog();
      return;
    }
    const text = item.querySelector('.log-text');
    if (text) text.textContent = entry.text || (entry.pending ? 'menunggu jawaban…' : '');
    const box = $('roomLog');
    if (box) box.scrollTop = box.scrollHeight;
  }

  function modeName(mode) {
    return mode === 'kolaborasi' ? 'Kolaborasi' : mode === 'revisi' ? 'Revisi' : 'Debat';
  }

  function formatHistory(history) {
    return history.slice(-6).map((h) => `- ${h.who} (ronde ${h.round}): ${String(h.text || '').replace(/\s+/g, ' ').slice(0, 1500)}`).join('\n');
  }

  function buildPrompt(mode, topic, r, rounds, p, history) {
    const others = formatHistory(history);
    const head = `[Ruang AI · ${modeName(mode)} · ronde ${r}/${rounds}]\nTopik: ${topic}\n\n`;
    if (mode === 'debat') {
      if (!others) return head + `Kamu (${p.name}) membuka debat. Berikan argumen pembuka yang kuat, spesifik, dan runtut untuk topik di atas. Langsung tulis argumenmu.`;
      return head + `Argumen peserta lain sejauh ini:\n${others}\n\nGiliranmu (${p.name}). Tanggapi poin yang lemah, serang balik bila perlu, dan tambahkan argumen baru. Jangan mengulang poin yang sudah disepakati. Langsung tulis argumenmu.`;
    }
    if (mode === 'revisi') {
      if (!others) return head + `Kamu (${p.name}) membuat draf jawaban pertama yang lengkap dan jelas untuk topik di atas. Langsung tulis drafnya.`;
      return head + `Draf / jawaban sebelumnya:\n${others}\n\nGiliranmu (${p.name}). Revisi kritis jawaban di atas: perbaiki kesalahan, lengkapi kekurangan, lalu tulis ulang versi final yang lebih baik secara utuh. Langsung tulis hasil revisinya.`;
    }
    if (!others) return head + `Kamu (${p.name}) adalah pembuka kerja tim. Berikan kontribusi pertama: kerangka, ide kunci, atau jawaban parsial yang solid untuk topik di atas. Langsung tulis kontribusimu.`;
    return head + `Kontribusi tim sejauh ini:\n${others}\n\nGiliranmu (${p.name}). Lanjutkan pekerjaan tim: tambahkan bagian yang belum ada, perbaiki yang kurang tepat, dan jangan mengulang bagian yang sudah benar. Langsung tulis kontribusimu.`;
  }

  async function ensureReady(wv) {
    if (!wv) throw new Error('Webview peserta tidak tersedia.');
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline) {
      try {
        const state = await wv.executeJavaScript('document.readyState', true);
        if (state === 'complete' || state === 'interactive') return;
      } catch {}
      await sleep(500);
    }
    throw new Error('Halaman peserta terlalu lama dimuat.');
  }

  function setRunningUi(on) {
    $('roomStart').classList.toggle('hidden', on);
    $('roomStop').classList.toggle('hidden', !on);
    $('roomStart').disabled = on;
    $('roomAddMuse').disabled = on;
    $('roomReload').disabled = false;
  }

  function currentMode() {
    const v = $('roomMode')?.value;
    return ['debat', 'kolaborasi', 'revisi'].includes(v) ? v : 'debat';
  }

  const normalizeTag = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function aliasesFor(p) {
    const set = new Set();
    const add = (s) => {
      const n = normalizeTag(s);
      if (n) set.add(n);
    };
    add(p.name);
    add(p.provider);
    add(p.short);
    add(shortOf(p.name));
    if (p.name) add(String(p.name).split(/\s+/)[0]);
    const def = p.provider ? window.MuseRoomAdapters.providerById(p.provider) : null;
    if (def) {
      add(def.id);
      add(def.name);
      add(def.short);
    }
    return [...set];
  }

  // Returns participants explicitly addressed with @name / @semua.
  function resolveTargets(text) {
    const tokens = [...String(text || '').matchAll(/@([A-Za-z0-9_.-]+)/g)].map((m) => m[1]);
    if (!tokens.length) return { tokens, targets: [], explicit: false };
    const hit = new Set();
    for (const tok of tokens) {
      const t = normalizeTag(tok);
      if (!t) continue;
      if (['semua', 'all', 'semuaai', 'team', 'tim'].includes(t)) {
        for (const p of room.participants) hit.add(p.id);
        continue;
      }
      for (const p of room.participants) {
        if (aliasesFor(p).some((a) => a === t || (t.length >= 3 && a.startsWith(t)))) hit.add(p.id);
      }
    }
    return { tokens, targets: room.participants.filter((p) => hit.has(p.id)), explicit: true };
  }

  function buildChatPrompt(target, userText) {
    const ctx = room.log
      .filter((e) => !e.pending && e.kind !== 'human' && String(e.text || '').trim())
      .slice(-12)
      .map((e) => `- ${e.who}: ${String(e.text).replace(/\s+/g, ' ').slice(0, 1200)}`)
      .join('\n');
    return (
      `[Ruang AI · Obrolan grup]\nPercakapan terakhir:\n${ctx || '(belum ada)'}\n\n` +
      `Pesan pengguna untukmu (${target.name}): ${userText}\n\n` +
      `Jawab langsung sebagai ${target.name} dalam bahasa yang dipakai pengguna. ` +
      `Tanggapi pesan pengguna dan konteks obrolan; jangan mengulang ucapan peserta lain mentah-mentah.`
    );
  }

  async function askParticipant(p, prompt, meta = {}) {
    const wv = room.views.get(p.id);
    const entry = {
      id: uid('log'),
      at: Date.now(),
      who: p.name,
      kind: p.kind,
      round: meta.round || 0,
      mode: meta.mode || currentMode(),
      prompt: meta.showPrompt === false ? '' : prompt,
      text: '',
      pending: true,
    };
    try {
      showParticipant(p.id);
      if (!wv) throw new Error('Webview peserta tidak tersedia.');
      $('roomStatus').textContent = `${p.name} · menunggu halaman siap…`;
      await ensureReady(wv);
      if (room.stop) throw new Error('Dibatalkan.');
      room.log.push(entry);
      room.log = room.log.slice(-MAX_LOG);
      renderLog();
      $('roomStatus').textContent = `${p.name} · mengetik…`;
      const adapter = window.MuseRoomAdapters.createAdapter(p);
      const reply = await adapter.ask(wv, prompt, {
        timeout: 180000,
        isCancelled: () => room.stop,
        onUpdate: (text) => {
          entry.text = text;
          updateLiveEntry(entry);
        },
      });
      entry.text = String(reply || '').trim() || '(jawaban kosong)';
      entry.pending = false;
    } catch (e) {
      entry.pending = false;
      if (room.stop) {
        entry.text = '(dihentikan)';
      } else {
        const msg = String(e && e.message ? e.message : e);
        if (!room.log.includes(entry)) {
          room.log.push(entry);
          room.log = room.log.slice(-MAX_LOG);
        }
        entry.error = true;
        entry.text = 'Gagal: ' + msg;
        window.MuseApp?.showToast(`${p.name}: ${msg}`, 'bad');
      }
    }
    saveLog();
    renderLog();
    return entry;
  }

  async function replyTargets(job) {
    const replies = [];
    for (const p of job.targets) {
      if (room.stop) break;
      const prompt = buildChatPrompt(p, job.text);
      const entry = await askParticipant(p, prompt, { mode: job.entry.mode, round: 0, showPrompt: false });
      replies.push(entry);
    }
    return { human: job.entry, replies };
  }

  async function drainQueuedHumans(history, round) {
    while (room.humanQueue.length && !room.stop) {
      const job = room.humanQueue.shift();
      const res = await replyTargets(job);
      if (history) history.push({ who: 'Pengguna', round: round || 1, text: job.text });
      for (const rep of res.replies) {
        if (history && rep.text && !rep.error) history.push({ who: rep.who, round: round || 1, text: rep.text });
      }
    }
  }

  async function runHumanJobs(first) {
    if (room.running) return;
    room.running = true;
    room.stop = false;
    setRunningUi(true);
    try {
      $('roomStatus').textContent = 'Membalas pesan…';
      if (first) await replyTargets(first);
      await drainQueuedHumans(null, 1);
    } finally {
      room.running = false;
      room.stop = false;
      $('roomStatus').textContent = '';
      setRunningUi(false);
      saveLog();
    }
  }

  async function sendHumanMessage() {
    const input = $('roomChatInput');
    const text = input.value.trim();
    if (!text) return;
    if (!room.participants.length) {
      window.MuseApp?.showToast('Tambahkan peserta dulu sebelum ngobrol.', 'bad');
      return;
    }
    const { tokens, targets, explicit } = resolveTargets(text);
    if (explicit && !targets.length) {
      window.MuseApp?.showToast(`Peserta ${tokens.map((t) => '@' + t).join(', ')} tidak ada di ruangan.`, 'bad');
      return;
    }
    const list = targets.length ? targets : [room.participants.find((p) => p.id === room.activeId) || room.participants[0]];
    input.value = '';
    const entry = {
      id: uid('log'),
      at: Date.now(),
      who: 'Kamu',
      kind: 'human',
      round: 0,
      mode: currentMode(),
      prompt: '',
      text,
      pending: false,
    };
    room.log.push(entry);
    room.log = room.log.slice(-MAX_LOG);
    saveLog();
    renderLog();
    const job = { entry, text, targets: list };
    if (room.running) {
      room.humanQueue.push(job);
      window.MuseApp?.showToast(`Masuk antrean · ${list.map((p) => p.name).join(', ')} akan membalas.`, 'ok');
      return;
    }
    await runHumanJobs(job);
  }

  async function runSession() {
    const M = window.MuseApp;
    if (room.running) return;
    const topic = $('roomTopic').value.trim();
    if (!topic) {
      M.showToast('Tulis topik atau pertanyaan dulu.', 'bad');
      $('roomTopic').focus();
      return;
    }
    if (!room.participants.length) {
      M.showToast('Tambahkan minimal satu peserta.', 'bad');
      return;
    }
    const mode = $('roomMode').value;
    const rounds = Math.min(6, Math.max(1, Number($('roomRounds').value) || 1));
    $('roomRounds').value = String(rounds);
    saveSettings();

    room.running = true;
    room.stop = false;
    setRunningUi(true);
    const history = [];
    let finishedNormally = true;
    try {
      for (let r = 1; r <= rounds; r++) {
        for (const p of room.participants) {
          if (room.stop) {
            finishedNormally = false;
            break;
          }
          showParticipant(p.id);
          const wv = room.views.get(p.id);
          $('roomStatus').textContent = `${p.name} · ronde ${r}/${rounds}…`;
          await ensureReady(wv);
          const prompt = buildPrompt(mode, topic, r, rounds, p, history);
          const entry = {
            id: uid('log'),
            at: Date.now(),
            who: p.name,
            kind: p.kind,
            round: r,
            mode,
            prompt,
            text: '',
            pending: true,
          };
          room.log.push(entry);
          room.log = room.log.slice(-MAX_LOG);
          renderLog();
          try {
            const adapter = window.MuseRoomAdapters.createAdapter(p);
            const reply = await adapter.ask(wv, prompt, {
              timeout: 180000,
              isCancelled: () => room.stop,
              onUpdate: (text) => {
                entry.text = text;
                updateLiveEntry(entry);
              },
            });
            entry.text = String(reply || '').trim() || '(jawaban kosong)';
            entry.pending = false;
            history.push({ who: p.name, round: r, text: entry.text });
            saveLog();
            renderLog();
          } catch (e) {
            entry.pending = false;
            if (room.stop) {
              entry.text = '(dihentikan)';
              finishedNormally = false;
            } else {
              entry.error = true;
              entry.text = 'Gagal: ' + String(e && e.message ? e.message : e);
              M.showToast(`${p.name}: ${String(e && e.message ? e.message : e)}`, 'bad');
            }
            saveLog();
            renderLog();
            if (room.stop) break;
          }
          await drainQueuedHumans(history, r);
        }
        if (room.stop) break;
      }
      if (!room.stop) await drainQueuedHumans(history, Math.max(1, rounds));
      if (finishedNormally && !room.stop) {
        M.showToast(`Sesi ${modeName(mode)} selesai (${rounds} ronde).`, 'ok');
      } else if (room.stop) {
        M.showToast('Sesi dihentikan.', '');
      }
    } finally {
      room.running = false;
      room.stop = false;
      $('roomStatus').textContent = '';
      setRunningUi(false);
    }
  }

  function transcriptText() {
    return room.log
      .map((e) =>
        e.kind === 'human'
          ? `### Kamu\n${e.text || ''}`
          : `### ${e.who} (${modeName(e.mode)} · ronde ${e.round || 1})\n${e.text || ''}`
      )
      .join('\n\n');
  }

  function wire() {
    renderProviders();
    $('roomAddMuse').addEventListener('click', addMuse);
    $('roomStart').addEventListener('click', runSession);
    $('roomStop').addEventListener('click', () => {
      if (!room.running) return;
      room.stop = true;
      room.humanQueue = [];
      $('roomStatus').textContent = 'Menghentikan…';
    });
    $('roomChatSend').addEventListener('click', sendHumanMessage);
    $('roomChatInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        sendHumanMessage();
      }
    });
    $('roomReload').addEventListener('click', () => {
      const p = room.participants.find((x) => x.id === room.activeId);
      const wv = p && room.views.get(p.id);
      if (!wv) {
        window.MuseApp?.showToast('Pilih peserta dulu.', 'bad');
        return;
      }
      try { wv.reload(); } catch {}
    });
    $('roomLogin').addEventListener('click', () => {
      if (!room.activeId) {
        window.MuseApp?.showToast('Pilih peserta dulu di panel kiri.', 'bad');
        return;
      }
      showParticipant(room.activeId);
    });
    $('roomCopy').addEventListener('click', async () => {
      if (!room.log.length) {
        window.MuseApp?.showToast('Transkrip masih kosong.', 'bad');
        return;
      }
      await window.api.copy(transcriptText());
      window.MuseApp?.showToast('Transkrip disalin ke clipboard.', 'ok');
    });
    $('roomClear').addEventListener('click', () => {
      if (room.running) {
        window.MuseApp?.showToast('Hentikan sesi sebelum membersihkan transkrip.', 'bad');
        return;
      }
      room.log = [];
      saveLog();
      renderLog();
    });
    $('roomTopic').addEventListener('change', saveSettings);
    $('roomMode').addEventListener('change', saveSettings);
    $('roomRounds').addEventListener('change', saveSettings);
    $('roomTopic').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !room.running) runSession();
    });

    const prev = window.onMuseViewChange;
    window.onMuseViewChange = (mode) => {
      if (typeof prev === 'function') prev(mode);
      if (mode === 'room') {
        renderParticipants();
        renderLog();
      }
    };
  }

  function restore() {
    for (const p of room.participants) makeWebview(p);
    renderParticipants();
    renderLog();
    if (room.participants.length) {
      const wanted = room.participants.find((p) => p.id === room.activeId) || room.participants[0];
      showParticipant(wanted.id);
    } else {
      showParticipant(null);
    }
  }

  loadState();
  wire();
  restore();
  window.MuseRoom = { state: room, addProvider, addMuse, removeParticipant, runSession, showParticipant, sendHumanMessage };
})();
