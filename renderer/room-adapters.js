/* Per-provider chat automation for the AI room webviews. */
(function () {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const PROVIDERS = [
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      short: 'GPT',
      url: 'https://chatgpt.com/',
      partition: 'persist:airoom_chatgpt',
      selectors: {
        input: '#prompt-textarea, div#prompt-textarea[contenteditable="true"], textarea[name="prompt-textarea"]',
        send: 'button[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label*="Send"]',
        stop: 'button[data-testid="stop-button"], button[aria-label*="Stop"]',
        messages: '[data-message-author-role="assistant"]',
      },
    },
    {
      id: 'claude',
      name: 'Claude',
      short: 'CLD',
      url: 'https://claude.ai/new',
      partition: 'persist:airoom_claude',
      selectors: {
        input: 'div.ProseMirror[contenteditable="true"], div[contenteditable="true"][aria-label], div[contenteditable="true"]',
        send: 'button[aria-label="Send message"], button[aria-label="Send Message"], button[aria-label="Send"], button[type="submit"]',
        stop: 'button[aria-label="Stop response"], button[aria-label*="Stop"], button[data-testid="stop-button"]',
        messages: 'div[data-testid="assistant-message"], div.font-claude-message, div.font-claude-response, div[data-is-streaming]',
      },
    },
    {
      id: 'gemini',
      name: 'Gemini',
      short: 'GEM',
      url: 'https://gemini.google.com/app',
      partition: 'persist:airoom_gemini',
      selectors: {
        input: 'rich-textarea div[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"]',
        send: 'button.send-button, button[aria-label*="Send"], button[mattooltip*="Send"]',
        stop: 'button.stop-button, button[aria-label*="Stop"], button[mattooltip*="Stop"]',
        messages: 'model-response, message-content.model-response-text, .model-response-text, .response-content',
      },
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      short: 'DS',
      url: 'https://chat.deepseek.com/',
      partition: 'persist:airoom_deepseek',
      selectors: {
        input: 'textarea#chat-input, textarea[placeholder], textarea',
        send: '',
        stop: '',
        messages: '.ds-markdown, div[class*="ds-markdown"]',
      },
    },
  ];

  const DEFAULT_SELECTORS = {
    input: 'textarea, div[contenteditable="true"], [role="textbox"]',
    send: 'button[type="submit"], button[aria-label*="Send"], button[aria-label*="send"]',
    stop: 'button[aria-label*="Stop"], button[aria-label*="stop"]',
    messages: '[data-role="assistant"], [data-message-author-role="assistant"], [class*="assistant-message"], [class*="message-assistant"], [class*="assistant"]',
  };

  function providerById(id) {
    return PROVIDERS.find((p) => p.id === id) || null;
  }

  function snapshotJs(sel) {
    return `(function(cfg){
      try{
        function pick(s){ if(!s) return null; var parts=String(s).split(','); for(var i=0;i<parts.length;i++){ try{ var el=document.querySelector(parts[i].trim()); if(el) return el; }catch(e){} } return null; }
        function all(s){ if(!s) return []; var out=[]; var parts=String(s).split(','); for(var i=0;i<parts.length;i++){ try{ var list=document.querySelectorAll(parts[i].trim()); for(var j=0;j<list.length;j++){ if(out.indexOf(list[j])<0) out.push(list[j]); } }catch(e){} } return out; }
        var composer = pick(cfg.input);
        if(!composer){
          var cands=document.querySelectorAll('textarea, div[contenteditable="true"], [role="textbox"]');
          for(var k=0;k<cands.length;k++){
            var r=cands[k].getBoundingClientRect();
            if(r.width>80 && r.height>10 && r.bottom>0 && r.top<window.innerHeight){ composer=cands[k]; break; }
          }
        }
        var msgs = all(cfg.messages);
        var last = msgs.length ? msgs[msgs.length-1] : null;
        var text = last ? String(last.innerText || last.textContent || '').trim() : '';
        var stop = pick(cfg.stop);
        var stopVisible = !!(stop && stop.getClientRects().length);
        return { href: location.href, title: document.title, hasComposer: !!composer, msgCount: msgs.length, lastText: text, stopVisible: stopVisible };
      }catch(e){ return { href:'', title:'', hasComposer:false, msgCount:0, lastText:'', stopVisible:false, error:String(e) }; }
    })(${JSON.stringify(sel)})`;
  }

  function fillJs(sel, text) {
    return `(function(cfg, text){
      try{
        function pick(s){ if(!s) return null; var parts=String(s).split(','); for(var i=0;i<parts.length;i++){ try{ var el=document.querySelector(parts[i].trim()); if(el) return el; }catch(e){} } return null; }
        var el = pick(cfg.input);
        if(!el){
          var cands=document.querySelectorAll('textarea, div[contenteditable="true"], [role="textbox"]');
          for(var k=0;k<cands.length;k++){
            var r=cands[k].getBoundingClientRect();
            if(r.width>80 && r.height>10 && r.bottom>0 && r.top<window.innerHeight){ el=cands[k]; break; }
          }
        }
        if(!el) return { ok:false, error:'composer-not-found' };
        el.focus();
        var tag = el.tagName.toLowerCase();
        if(tag==='textarea' || tag==='input'){
          var proto = tag==='textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          var desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if(desc && desc.set) desc.set.call(el, text); else el.value = text;
          el.dispatchEvent(new InputEvent('input', { bubbles:true, inputType:'insertText', data:text }));
          el.dispatchEvent(new Event('change', { bubbles:true }));
          return { ok:true, tag:tag };
        }
        var range = document.createRange();
        range.selectNodeContents(el);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        var done = false;
        try { done = document.execCommand('insertText', false, text); } catch(e) {}
        if(!done){
          el.textContent = text;
          el.dispatchEvent(new InputEvent('input', { bubbles:true, inputType:'insertText', data:text }));
        }
        return { ok:true, tag:tag };
      }catch(e){ return { ok:false, error:String(e && e.message ? e.message : e) }; }
    })(${JSON.stringify(sel)}, ${JSON.stringify(String(text || ''))})`;
  }

  function submitJs(sel) {
    return `(function(cfg){
      try{
        function pick(s){ if(!s) return null; var parts=String(s).split(','); for(var i=0;i<parts.length;i++){ try{ var el=document.querySelector(parts[i].trim()); if(el) return el; }catch(e){} } return null; }
        var btn = pick(cfg.send);
        if(btn){
          var disabled = btn.disabled || btn.getAttribute('aria-disabled')==='true';
          if(!disabled && btn.getClientRects().length){ btn.click(); return { clicked:true }; }
        }
        return { clicked:false };
      }catch(e){ return { clicked:false, error:String(e) }; }
    })(${JSON.stringify(sel)})`;
  }

  const normalize = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function createAdapter(participant) {
    const def = participant.provider ? providerById(participant.provider) : null;
    const base = def && def.selectors ? def.selectors : {};
    const sel = { ...DEFAULT_SELECTORS, ...base, ...(participant.selectors || {}) };
    const stableNeeded = sel.stop ? 3 : 5;

    async function snapshot(wv) {
      try {
        return await wv.executeJavaScript(snapshotJs(sel), true);
      } catch (e) {
        return { hasComposer: false, msgCount: 0, lastText: '', stopVisible: false, error: String(e && e.message ? e.message : e) };
      }
    }

    async function waitComposer(wv, timeoutMs) {
      const deadline = Date.now() + (timeoutMs || 45000);
      let last = null;
      while (Date.now() < deadline) {
        last = await snapshot(wv);
        if (last && last.hasComposer) return last;
        await sleep(700);
      }
      const where = last && last.href ? ` (${last.href})` : '';
      throw new Error(`Input chat ${participant.name} tidak ditemukan${where}. Klik "Tampilkan layar" lalu pastikan sudah login.`);
    }

    async function ask(wv, prompt, opts = {}) {
      const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : 180000;
      const base = await waitComposer(wv, opts.readyTimeout || 45000);
      const filled = await wv.executeJavaScript(fillJs(sel, prompt), true).catch((e) => ({ ok: false, error: String(e) }));
      if (!filled || !filled.ok) throw new Error(`Gagal mengetik prompt ke ${participant.name}: ${(filled && filled.error) || 'unknown'}`);
      await sleep(350);
      const submitted = await wv.executeJavaScript(submitJs(sel), true).catch(() => ({ clicked: false }));
      if (!submitted || !submitted.clicked) {
        // Providers where Enter sends (DeepSeek, some Muse composers).
        try {
          await wv.executeJavaScript("(function(){var el=document.activeElement||document.querySelector('textarea,[contenteditable=\"true\"]');if(el)el.focus();return true;})()", true);
        } catch {}
        try {
          if (typeof wv.focus === 'function') wv.focus();
          wv.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
          wv.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        } catch {}
      }

      const promptNorm = normalize(prompt);
      const deadline = Date.now() + timeout;
      let prevText = '';
      let stable = 0;
      let sawChange = false;
      while (Date.now() < deadline) {
        if (opts.isCancelled && opts.isCancelled()) throw new Error('Dibatalkan.');
        await sleep(900);
        const snap = await snapshot(wv);
        if (!snap) continue;
        const countGrew = snap.msgCount > base.msgCount;
        const textChanged = snap.lastText && snap.lastText !== base.lastText;
        const looksLikePrompt = snap.lastText && promptNorm && normalize(snap.lastText).startsWith(promptNorm.slice(0, Math.min(80, promptNorm.length)));
        let candidate = '';
        if ((countGrew || textChanged) && snap.lastText && !looksLikePrompt) {
          candidate = snap.lastText;
          sawChange = true;
        }
        if (sawChange && candidate) {
          if (opts.onUpdate) {
            try { opts.onUpdate(candidate, !!snap.stopVisible); } catch {}
          }
          if (!snap.stopVisible && candidate === prevText) stable++;
          else stable = 0;
          prevText = candidate;
          if (stable >= stableNeeded) return candidate;
        } else {
          prevText = '';
          stable = 0;
        }
        if (snap.stopVisible) sawChange = true;
      }
      throw new Error(`Tidak ada jawaban terdeteksi dari ${participant.name} dalam ${Math.round(timeout / 1000)} detik.`);
    }

    return { ask, snapshot, selectors: sel };
  }

  window.MuseRoomAdapters = {
    PROVIDERS,
    DEFAULT_SELECTORS,
    providerById,
    createAdapter,
  };
})();
