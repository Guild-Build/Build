/* BuildGuild · isolated site controls for The Chronicle. No dependencies, no third-party requests. */
(function () {
  const root = document.documentElement;
  const toggle = document.querySelector('.nav-toggle');
  const menu = document.getElementById('site-menu');
  if (toggle && menu) toggle.addEventListener('click', () => { const open = menu.classList.toggle('open'); toggle.setAttribute('aria-expanded', String(open)); });

  // Night and Day. theme.js applies a saved choice before the first paint; this keeps the switch in step and saves changes.
  const themeButtons = document.querySelectorAll('[data-theme-set]');
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const theme = () => (root.dataset.theme === 'day' ? 'day' : 'night');
  const setTheme = (next, save) => {
    if (next === 'day') root.dataset.theme = 'day'; else delete root.dataset.theme;
    themeButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeSet === next)));
    if (themeColor) themeColor.setAttribute('content', next === 'day' ? '#f3f2f2' : '#0E0B09');
    if (save) try { localStorage.setItem('bg-theme', next); } catch (_) {}
  };
  setTheme(theme(), false);
  themeButtons.forEach(b => b.addEventListener('click', () => setTheme(b.dataset.themeSet, true)));

  // Keyboard shortcuts. The dialog lists them, closes itself on Escape, and can switch the single-key shortcuts off.
  const keys = document.getElementById('keys');
  const keysSwitch = document.querySelector('[data-keys-enabled]');
  let keysOn = true;
  try { keysOn = localStorage.getItem('bg-keys') !== 'off'; } catch (_) {}
  if (keysSwitch) {
    keysSwitch.checked = keysOn;
    keysSwitch.addEventListener('change', () => { keysOn = keysSwitch.checked; try { localStorage.setItem('bg-keys', keysOn ? 'on' : 'off'); } catch (_) {} });
  }
  const toggleKeys = () => { if (!keys) return; if (keys.open) keys.close(); else keys.showModal(); };
  document.querySelectorAll('[data-keys-open]').forEach(b => b.addEventListener('click', toggleKeys));
  if (keys) keys.addEventListener('click', e => { if (e.target === keys || e.target.closest('[data-keys-close]')) keys.close(); });

  const stepFocus = delta => {
    const items = [...document.querySelectorAll('.feed .card, .answer, .reply')];
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    const next = idx === -1 ? (delta > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, idx + delta));
    const el = items[next];
    if (el && el.focus) el.focus();
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  };

  window.addEventListener('keydown', e => {
    const target = e.target || {};
    if (!keysOn || e.metaKey || e.ctrlKey || e.altKey || target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
    const k = e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === '?') { e.preventDefault(); toggleKeys(); return; }
    if (keys && keys.open) return;
    if (k === 't') { setTheme(theme() === 'day' ? 'night' : 'day', true); return; }
    if (k === 'j') { e.preventDefault(); stepFocus(1); return; }
    if (k === 'k') { e.preventDefault(); stepFocus(-1); return; }
    if (k === '/') {
      const search = document.querySelector('input[name="q"]');
      if (search && search.focus) { e.preventDefault(); search.focus(); }
      return;
    }
    if (k === 'n' && typeof location !== 'undefined' && !/^\/blog\/(?:new|draft\/)/.test(location.pathname || '')) {
      e.preventDefault();
      location.href = '/blog/new';
      return;
    }
    if (e.key === 'Enter' && target.classList && target.classList.contains('card')) {
      const a = target.querySelector && target.querySelector('h2 a[href]');
      if (a) { e.preventDefault(); location.href = a.getAttribute('href'); }
    }
  });

  // Forge reading progress bar & active Table of Contents highlighting (reading pages only).
  const progressBar = document.getElementById('read-progress');
  const progressFill = progressBar && progressBar.querySelector && progressBar.querySelector('.read-progress-fill');
  if (progressFill && typeof window.scrollY === 'number') {
    let raf = 0;
    const updateProgress = () => {
      raf = 0;
      const max = Math.max(1, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
      const ratio = Math.max(0, Math.min(1, window.scrollY / max));
      progressFill.style.setProperty('--read-progress', ratio.toFixed(4));
    };
    const schedule = () => { if (!raf && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(updateProgress); };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    updateProgress();
  }

  const tocLinks = [...document.querySelectorAll('.toc a[href^="#"]')];
  if (tocLinks.length && typeof IntersectionObserver === 'function') {
    const byId = new Map(tocLinks.map(a => [a.getAttribute('href').slice(1), a]));
    const io = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        tocLinks.forEach(a => a.classList.remove('is-current'));
        const active = byId.get(entry.target.id);
        if (active) active.classList.add('is-current');
      }
    }, { rootMargin: '-20% 0px -65% 0px' });
    for (const id of byId.keys()) {
      const h = document.getElementById(id);
      if (h) io.observe(h);
    }
  }

  // Accessible code-block copy buttons (from buildguild main site.js), outside each scroll container.
  document.querySelectorAll('pre').forEach(pre => {
    if (!pre.querySelector('code') || pre.parentElement?.classList?.contains('code-block')) return;
    const block = document.createElement('div'); block.className = 'code-block';
    const toolbar = document.createElement('div'); toolbar.className = 'code-toolbar';
    const status = document.createElement('span'); status.className = 'code-copy-status'; status.setAttribute('role', 'status');
    const button = document.createElement('button'); button.type = 'button'; button.className = 'code-copy';
    button.textContent = 'Copy'; button.setAttribute('aria-label', 'Copy code');
    toolbar.append(status, button);
    pre.before(block); block.append(toolbar, pre);
    let copying = false, resetTimer;
    button.addEventListener('click', async () => {
      if (copying) return;
      copying = true; button.setAttribute('aria-busy', 'true');
      clearTimeout(resetTimer); status.textContent = ''; delete status.dataset.state;
      try {
        await navigator.clipboard.writeText(pre.querySelector('code').textContent);
        status.textContent = 'Copied';
        resetTimer = setTimeout(() => { status.textContent = ''; }, 2500);
      } catch (_) {
        status.textContent = 'Copy unavailable. Select the code and copy it manually.';
        status.dataset.state = 'error';
      } finally {
        copying = false; button.removeAttribute('aria-busy');
      }
    });
  });
})();
