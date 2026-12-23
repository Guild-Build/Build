import { escapeHTML as e, excerpt, markdown } from './core.mjs';
import { DEFAULT_MEMBER_LICENSE, LICENSE_CATALOG, scanForSecretsAndLeaks } from './ip-guard.mjs';
import { RARITY_TIERS, rarityMeta, rarityRank } from './rarity.mjs';

const $ = s => document.querySelector(s), status = $('#status');
function say(message) { status.textContent = message; }

async function request(path, options = {}) {
  const r = await fetch(path, options);
  let data;
  try { data = await r.json(); } catch { throw Error('Connection interrupted. Your unsaved text is still here.'); }
  if (!r.ok) throw Error(`${r.status}: ${data.error || 'Request failed'}`);
  return data;
}

const state = await request('/blog/api/session');
const query = (op, args = {}) => request('/blog/api/query?' + new URLSearchParams({ op, ...args }));
const command = (op, args, key = crypto.randomUUID()) => request('/blog/api/command', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-csrf-token': state.csrf, 'idempotency-key': key },
  body: JSON.stringify({ op, args }),
});

if (state.user) {
  const u = state.user;
  const unreadBadge = u.unread_notifications > 0 ? `<span class="badge-unread" aria-label="${u.unread_notifications} unread">${u.unread_notifications}</span>` : '';
  const colCount = Number(u.collection_count) || 0;
  const colBadge = `<span class="badge-collection" id="account-collection-count" aria-label="${colCount} collected">${colCount}</span>`;
  $('#account').innerHTML = `<a href="/blog/member/${u.id}">${e(u.name)}</a><span class="meta">${e(u.role)}</span><a href="/blog/collection">Collection${colBadge}</a><a href="/blog/writing">My writing</a><a href="/blog/saved">Saved</a><a href="/blog/notifications">Notifications${unreadBadge}</a><a href="/blog/settings">Settings</a>${u.role !== 'member' ? '<a href="/blog/admin">Staff workspace</a>' : ''}<button class="btn btn-ghost" id="logout">Sign out</button>`;
  $('#logout').onclick = async () => {
    try {
      await request('/blog/auth/logout', { method: 'POST', headers: { 'x-csrf-token': state.csrf } });
      location.href = '/blog';
    } catch (err) { say(err.message); }
  };
}

if ($('#actor')) {
  $('#actor').onchange = async ev => {
    if (!ev.target.value) return;
    try {
      await request('/blog/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actor: ev.target.value }) });
      location.href = '/blog';
    } catch (err) { say(err.message); }
  };
}

if (new URL(location.href).searchParams.has('signin')) {
  say('Sign in first. In local demo mode, choose a labeled actor above.');
}

function postHref(p) {
  return p.slug ? `/blog/${p.id}/${p.slug}` : `/blog/${p.id}`;
}

function list(posts) {
  return posts.map(p => `<article class="workspace-row"><span class="eyebrow">${e(p.kind)}</span><h2><a href="${postHref(p)}">${e(p.title)}</a></h2></article>`).join('') || '<p>Nothing here yet.</p>';
}

function pager(count) {
  const off = Number(new URL(location.href).searchParams.get('offset') || 0);
  return `<nav class="pagination">${off ? `<a href="?offset=${Math.max(0, off - 20)}">← Previous</a>` : ''}${count === 20 ? `<a href="?offset=${off + 20}">Next →</a>` : ''}</nav>`;
}

function kindInfo(p) {
  const tags = p.tags || [];
  if (p.source_kind === 'kn') return { label: 'Knowledge Note', lane: 'kn' };
  if (p.source_kind === 'guide') return { label: 'Guild Guide', lane: 'guide' };
  if (p.kind === 'article' && tags.includes('season-notes')) return { label: 'Season Note', lane: 'season' };
  if (p.kind === 'article') return { label: 'Field Note', lane: 'field' };
  if (p.kind === 'question') return { label: 'Assay & Question', lane: 'assay' };
  return { label: 'Hall Discussion', lane: 'hall' };
}

function ascendMeterHTML(p, compact = false) {
  const meta = rarityMeta(p.rarity);
  const fp = Number(p.forge_power) || 0;
  const nextMin = p.next_threshold !== undefined ? p.next_threshold : meta.nextMin;
  const pct = Math.max(0, Math.min(100, Number(p.rarity_progress_pct) || 0));
  const fillW = nextMin === null ? 120 : (fp > 0 ? Math.max(6, Math.round((pct / 100) * 120)) : 0);
  const lbl = nextMin !== null
    ? (compact ? `${fp}/${nextMin} FP` : `${fp}/${nextMin} FP → ${meta.nextLabel || ''}`)
    : `${fp} FP · MAX TIER`;
  return `<div class="ascend-meter rar-${e(meta.key)}${compact ? ' is-compact' : ''}"><svg class="viz-ascend" viewBox="0 0 120 5" width="${compact ? 78 : 112}" height="5" aria-hidden="true"><rect class="ascend-track" x="0" y="0" width="120" height="5" rx="2"/>${fillW > 0 ? `<rect class="ascend-fill" x="0" y="0" width="${fillW}" height="5" rx="2"/>` : ''}</svg><span class="ascend-label num">${e(lbl)}</span></div>`;
}

function bumpCollectionCount(wasCollected, nowCollected) {
  if (!state.user || wasCollected === nowCollected) return;
  const delta = nowCollected ? 1 : -1;
  state.user.collection_count = Math.max(0, (Number(state.user.collection_count) || 0) + delta);
  const badge = $('#account-collection-count');
  if (badge) {
    badge.textContent = String(state.user.collection_count);
    badge.setAttribute('aria-label', `${state.user.collection_count} collected`);
  }
}

function initForgeDraw() {
  const stage = $('#draw-stage');
  const tray = $('#draw-tray');
  if (!stage || !tray) return;

  let activePool = 'all';
  let busy = false;
  const seenByPool = new Map();
  const drawnCards = new Map();

  const seenSet = () => {
    if (!seenByPool.has(activePool)) seenByPool.set(activePool, new Set());
    return seenByPool.get(activePool);
  };

  function cardFrontHTML(p, ascendNotice = '') {
    const km = kindInfo(p);
    const meta = rarityMeta(p.rarity);
    const refs = (p.refs || []).slice(0, 3);
    const refHtml = refs.length
      ? `<div class="ref-row">${refs.map(r => `<a class="ref-chip ref-${e(r.split(':')[0])}" href="/blog?ref=${encodeURIComponent(r)}">${e(r)}</a>`).join('')}</div>`
      : '';
    const canVote = state.user && state.user.id !== p.author;
    const refKey = p.source_id || String(p.id);
    const mdFull = location.origin + postHref(p) + '.md';
    const lic = p.license || (p.source_kind === 'kn' || p.source_kind === 'guide' ? 'CC-BY-4.0' : 'All-Rights-Reserved');
    const actionBtns = state.user
      ? `${canVote ? `<button type="button" class="btn btn-ghost btn-sm btn-vote" data-draw-vote="${p.id}" data-value="${p.own_vote === 1 ? 0 : 1}" aria-pressed="${p.own_vote === 1}">${p.own_vote === 1 ? '✓ Useful' : '↑ Useful (+3 FP)'}</button>` : ''}` +
        `<button type="button" class="btn btn-ghost btn-sm" data-draw-save="${p.id}" data-enabled="${!p.saved}" aria-pressed="${p.saved}">${p.saved ? '★ Collected' : '☆ Collect (+4 FP)'}</button>`
      : '<a class="btn btn-ghost btn-sm" href="/blog/auth/login">Sign in to collect</a>';
    const applyBtn = `<button type="button" class="btn btn-ghost btn-sm" data-agent-modal="apply" data-agent-ref="${e(refKey)}" data-agent-title="${e(p.title)}" data-agent-md="${e(mdFull)}" data-agent-license="${e(lic)}" data-agent-holder="${e(p.name)}">Apply with Agent</button>`;

    const knChip = p.source_id && p.source_kind === 'kn' ? `<span class="kn-id">${e(p.source_id)}</span>` : '';
    const stageChip = p.source_kind === 'kn'
      ? `<span class="chip chip-kn">${e(p.source_stage || 'Measured')} KN</span>`
      : p.source_kind === 'guide'
        ? `<span class="chip chip-guide">${e(p.source_stage || 'Canon')} Guide</span>`
        : '';

    return `${ascendNotice ? `<div class="ascend-banner">${e(ascendNotice)}</div>` : ''}` +
      `<div class="card-head"><span class="eyebrow lane-eyebrow lane-${e(km.lane)}">${knChip}${e(km.label)}</span><div class="card-badges"><span class="rarity-pill rar-${e(meta.key)}">${e(meta.label)}</span>${stageChip}${p.collected ? '<span class="chip-collected">Collected</span>' : ''}</div></div>` +
      `<h3 class="draw-front-title"><a href="${postHref(p)}">${e(p.title)}</a></h3>` +
      `<p class="card-excerpt">${e(p.source_digest || excerpt(p.body, 175))}</p>` +
      refHtml +
      `${ascendMeterHTML(p)}` +
      `<div class="meta num"><a href="/blog/member/${p.author}">${e(p.name)}</a> · ↑ ${p.score} · ${p.replies} ${p.replies === 1 ? 'reply' : 'replies'} · ${Number(p.views) || 0} views</div>` +
      `<div class="draw-card-actions"><a class="btn btn-primary btn-sm" href="${postHref(p)}">Read full</a>${applyBtn}${actionBtns}</div>`;
  }

  function flipCardHTML(p, idx, isPack) {
    const meta = rarityMeta(p.rarity);
    return `<div class="flip-card rar-${e(meta.key)} s${idx}" data-flip-card="${p.id}">` +
      `<div class="flip-inner">` +
      `<button type="button" class="flip-face flip-back" data-reveal-card="${p.id}" aria-label="Reveal ${e(meta.label)} dispatch">` +
      `<span class="rarity-pill rar-${e(meta.key)}">${isPack ? 'MYSTERY SIGNAL' : e(meta.label)}</span>` +
      `<strong>${isPack ? 'Tap to flip card' : 'Drawing from the forge…'}</strong>` +
      `<span class="deck-hint">${isPack ? 'Aura hints at rarity · click to unveil' : 'Unsealing dispatch'}</span>` +
      `</button>` +
      `<div class="flip-face flip-front" data-card-front="${p.id}">${cardFrontHTML(p)}</div>` +
      `</div></div>`;
  }

  async function performDraw(count = 1) {
    if (busy) return;
    busy = true;
    const deckBtn = $('#draw-deck-trigger');
    if (deckBtn && deckBtn.classList) deckBtn.classList.add('is-charging');
    try {
      const seen = seenSet();
      const res = await query('draw', { count, pool: activePool, exclude: [...seen].join(',') });
      if (res.cycle_reset) {
        seen.clear();
        say('Full pool drawn — shuffled a fresh Hearth deck.');
      }
      const cards = res.cards || [];
      if (!cards.length) {
        tray.innerHTML = '<p class="empty">No dispatches in this pool yet. Try All Halls or write the first note.</p>';
        return;
      }
      drawnCards.clear();
      for (const c of cards) {
        seen.add(c.id);
        drawnCards.set(c.id, c);
      }
      const isPack = count >= 3 && cards.length > 1;
      tray.innerHTML =
        `<div class="${isPack ? 'draw-grid-3' : 'draw-grid-single'}">${cards.map((c, i) => flipCardHTML(c, i, isPack)).join('')}</div>` +
        `<div class="draw-pack-bar">${isPack ? '<button type="button" class="btn btn-primary btn-sm" id="flip-all-pack">Flip all cards</button>' : ''}<button type="button" class="btn btn-ghost btn-sm" data-draw-again="1">Draw another (D)</button><button type="button" class="btn btn-ghost btn-sm" data-draw-again="3">Open 3-Card Pack</button><span class="meta num">${seen.size}/${res.total_eligible} seen in pool</span></div>`;

      if (!isPack) {
        const cardEl = tray.querySelector('[data-flip-card]');
        if (cardEl) setTimeout(() => cardEl.classList.add('is-flipped'), 90);
      }
    } catch (err) {
      say(err.message);
    } finally {
      busy = false;
    }
  }

  stage.addEventListener('click', async ev => {
    const poolBtn = ev.target.closest('[data-draw-pool]');
    if (poolBtn) {
      activePool = poolBtn.dataset.drawPool;
      for (const b of stage.querySelectorAll('[data-draw-pool]')) {
        const active = b === poolBtn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      }
      return;
    }
    const drawBtn = ev.target.closest('[data-draw-count], [data-draw-again], #draw-deck-trigger');
    if (drawBtn) {
      const count = Number(drawBtn.dataset.drawCount || drawBtn.dataset.drawAgain || 1);
      await performDraw(count);
      return;
    }
    const revealBtn = ev.target.closest('[data-reveal-card]');
    if (revealBtn) {
      const cardEl = revealBtn.closest('[data-flip-card]');
      if (cardEl) cardEl.classList.add('is-flipped');
      return;
    }
    if (ev.target.closest('#flip-all-pack')) {
      let delay = 0;
      for (const cardEl of tray.querySelectorAll('[data-flip-card]:not(.is-flipped)')) {
        setTimeout(() => cardEl.classList.add('is-flipped'), delay);
        delay += 120;
      }
      return;
    }
    const voteBtn = ev.target.closest('[data-draw-vote]');
    const saveBtn = ev.target.closest('[data-draw-save]');
    if (voteBtn || saveBtn) {
      const btn = voteBtn || saveBtn;
      const id = Number(voteBtn ? voteBtn.dataset.drawVote : saveBtn.dataset.drawSave);
      const oldPost = drawnCards.get(id);
      if (!oldPost) return;
      btn.disabled = true;
      try {
        const res = voteBtn
          ? await command('vote', { id, target: 'post', value: Number(voteBtn.dataset.value) })
          : await command('save', { id, enabled: saveBtn.dataset.enabled === 'true' });
        const nextPost = res.post || oldPost;
        drawnCards.set(id, nextPost);
        bumpCollectionCount(Boolean(oldPost.collected), Boolean(nextPost.collected));
        const ascended = (nextPost.rarity_rank ?? rarityRank(nextPost.rarity)) > (oldPost.rarity_rank ?? rarityRank(oldPost.rarity));
        const fpDelta = (Number(nextPost.forge_power) || 0) - (Number(oldPost.forge_power) || 0);
        const notice = ascended
          ? `↑ TIER ASCENDED! ${rarityMeta(oldPost.rarity).label} → ${rarityMeta(nextPost.rarity).label}${fpDelta > 0 ? ` (+${fpDelta} FP)` : ''}`
          : '';
        const cardEl = tray.querySelector(`[data-flip-card="${id}"]`);
        const frontEl = tray.querySelector(`[data-card-front="${id}"]`);
        if (cardEl && frontEl) {
          cardEl.className = `flip-card rar-${nextPost.rarity} is-flipped${ascended ? ' ascend-burst' : ''}`;
          frontEl.innerHTML = cardFrontHTML(nextPost, notice);
        }
        if (ascended) say(`Card ascended to ${rarityMeta(nextPost.rarity).label}! Added to your Collection.`);
        else if (!oldPost.collected && nextPost.collected) say('Added to your Collection Vault!');
      } catch (err) {
        say(err.message);
        btn.disabled = false;
      }
    }
  });

  window.addEventListener('keydown', ev => {
    if (ev.key !== 'd' && ev.key !== 'D') return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const tag = ev.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ev.target?.isContentEditable) return;
    try { if (localStorage.getItem('bg-keys') === 'off') return; } catch {}
    ev.preventDefault();
    performDraw(1);
  });
}

async function copyText(text, btn, doneLabel = 'Copied!') {
  try {
    await navigator.clipboard.writeText(text);
    const prev = btn.textContent;
    btn.textContent = doneLabel;
    setTimeout(() => { btn.textContent = prev; }, 1800);
  } catch {
    say('Clipboard unavailable — select and copy the command manually.');
  }
}

function initAgentModal() {
  const modal = $('#agent-modal');
  const panel = $('#agent-modal-panel');
  if (!modal || !panel) return;

  const origin = modal.dataset.origin || location.origin;
  let activeTab = 'install';
  let runtime = 'claude';
  let scope = 'project';
  let ctx = { ref: '', title: '', mdUrl: '', license: '', holder: '' };
  let mintedToken = '';

  function cmdCard(label, code, copyId) {
    return `<div class="agent-cmd-card"><div class="agent-cmd-head"><span class="eyebrow">${e(label)}</span><button type="button" class="btn btn-ghost btn-sm" data-copy-target="${e(copyId)}">Copy</button></div><pre><code id="${e(copyId)}">${e(code)}</code></pre></div>`;
  }

  function renderPanel() {
    for (const t of modal.querySelectorAll('[data-agent-tab]')) {
      const on = t.dataset.agentTab === activeTab;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
    }

    if (activeTab === 'install') {
      const runtimePills = [
        ['claude', 'Claude Code'],
        ['codex', 'Codex'],
        ['both', 'Both (Claude + Codex)'],
      ].map(([k, lbl]) => `<button type="button" class="agent-pill${runtime === k ? ' is-active' : ''}" data-agent-runtime="${k}">${e(lbl)}</button>`).join('');
      const scopePills = [
        ['project', 'Project scope'],
        ['user', 'User scope'],
      ].map(([k, lbl]) => `<button type="button" class="agent-pill${scope === k ? ' is-active' : ''}" data-agent-scope="${k}">${e(lbl)}</button>`).join('');

      let primaryLabel = '';
      let primaryCmd = '';
      let secondaryBlock = '';
      if (runtime === 'claude') {
        primaryLabel = 'Claude Code native plugin marketplace (recommended)';
        primaryCmd = `claude plugin marketplace add https://buildguild.gg/.claude-plugin/marketplace.json\nclaude plugin install hearth-companion@buildguild`;
        secondaryBlock = cmdCard(
          `Or install from a local Build checkout (--scope ${scope})`,
          `node cli/buildguild.mjs add hearth-companion --target claude --scope ${scope}`,
          'cmd-install-alt'
        );
      } else if (runtime === 'codex') {
        primaryLabel = `Codex native skills install into .agents/skills/ (--scope ${scope})`;
        primaryCmd = `node cli/buildguild.mjs add hearth-companion --target codex --scope ${scope}`;
        secondaryBlock = cmdCard(
          'Verify installed skills & reverse cleanly anytime',
          `node cli/buildguild.mjs doctor\n# To uninstall cleanly:\nnode cli/buildguild.mjs remove hearth-companion`,
          'cmd-install-alt'
        );
      } else {
        primaryLabel = `Install for both Claude Code & Codex (--scope ${scope})`;
        primaryCmd = `node cli/buildguild.mjs add hearth-companion --target all --scope ${scope}`;
        secondaryBlock = cmdCard(
          'Verify both runtimes',
          `node cli/buildguild.mjs doctor`,
          'cmd-install-alt'
        );
      }

      panel.innerHTML =
        `<div class="agent-runtime-bar"><div class="agent-pills" role="group" aria-label="Agent runtime">${runtimePills}</div><div class="agent-pills" role="group" aria-label="Install scope">${scopePills}</div></div>` +
        `<p class="muted">Installs <strong>hearth-capture</strong> (context → IP-safe private draft), <strong>hearth-apply</strong> (KN/post → local practice), and <strong>hearth-client</strong> (CLI + local secret/path guard).</p>` +
        cmdCard(primaryLabel, primaryCmd, 'cmd-install-main') +
        secondaryBlock;
      return;
    }

    if (activeTab === 'apply') {
      const hasEntry = Boolean(ctx.ref);
      const refLabel = hasEntry ? ctx.ref : 'KN-01';
      const ipLine = hasEntry
        ? `<aside class="ip-box"><strong>Active Card: ${e(ctx.ref)}</strong> — ${e(ctx.title)}<p class="muted">Personal IP &amp; License: © ${e(ctx.holder)} · <code>${e(ctx.license)}</code>. Your agent will check these terms before applying or citing.</p></aside>`
        : `<p class="muted">Tell Claude Code or Codex to pull any Hearth KN, guide, or field note and turn it into a <strong>bounded, reversible practice or BuildGuild trial</strong> in your workspace.</p>`;
      const promptText = hasEntry
        ? `Use the hearth-apply skill to fetch Hearth entry ${ctx.ref} (${ctx.mdUrl}), respect its license (${ctx.license}, © ${ctx.holder}), and propose a quick reversible experiment or local guard we can test in this workspace.`
        : `Use the hearth-apply skill to pull a Hearth KN from ${origin} (e.g. KN-01 or Hearth Draw pool=kn), check its license, and convert its steps into a quick reversible experiment in this workspace.`;
      const cliCmd = hasEntry
        ? `BUILDGUILD_HEARTH_ORIGIN="${origin}" node bundles/hearth-companion/scripts/hearth-client.mjs get ${refLabel}`
        : `BUILDGUILD_HEARTH_ORIGIN="${origin}" node bundles/hearth-companion/scripts/hearth-client.mjs draw --pool kn --count 1`;

      panel.innerHTML =
        ipLine +
        `<ol class="agent-steps"><li><strong>Paste the prompt below</strong> into Claude Code or Codex (with <code>hearth-companion</code> installed).</li><li><strong>Pick your experiment mode</strong>: Quick Session Check, Local Hook/Skill Draft, or <code>cli/buildguild.mjs test</code> verification.</li><li><strong>Close the loop</strong>: capture your measured before/after delta back as a private draft.</li></ol>` +
        cmdCard('Prompt for Claude Code or Codex (hearth-apply)', promptText, 'cmd-apply-prompt') +
        cmdCard('Or fetch clean Markdown directly via CLI', cliCmd, 'cmd-apply-cli');
      return;
    }

    if (activeTab === 'capture') {
      const tokenSection = mintedToken
        ? cmdCard('Your new Personal Agent Token (shown once — draft:write only)', `export BUILDGUILD_HEARTH_ORIGIN="${origin}"\nexport BUILDGUILD_HEARTH_TOKEN="${mintedToken}"`, 'cmd-capture-env')
        : state.user
          ? `<div class="agent-cmd-card"><div class="agent-cmd-head"><span class="eyebrow">Step 1 · Connect your account (Private drafts only)</span><button type="button" class="btn btn-primary btn-sm" id="modal-mint-token">Mint Private-Draft Token (90d)</button></div><p class="muted">Creates a revocable <code>bg_pat_...</code> token scoped strictly to <code>read</code> + <code>draft:write</code>. Agents can never publish publicly; you can revoke tokens anytime in <a href="/blog/settings">Settings</a>.</p></div>`
          : `<div class="agent-cmd-card"><div class="agent-cmd-head"><span class="eyebrow">Step 1 · Optional account token (or stay offline)</span><a class="btn btn-ghost btn-sm" href="/blog/auth/login">Sign in to mint token</a></div><p class="muted">Sign in (or pick a demo actor in the top bar) to mint a private-draft token — or pass <code>--local-only</code> to keep drafts strictly on your disk.</p></div>`;

      const capturePrompt = `Use the hearth-capture skill to turn what we just tested and measured in this session into a Hearth private draft (default license: All-Rights-Reserved). Run ip-guard.mjs first to block secrets and scrub local paths, and show me the summary before uploading or saving locally.`;
      const captureCli = `BUILDGUILD_HEARTH_ORIGIN="${origin}" node bundles/hearth-companion/scripts/hearth-client.mjs draft \\\n  --file my-experiment.md --license All-Rights-Reserved --redact-paths \\\n  --tags "field-notes" [--from-evidence evidence.json]`;

      panel.innerHTML =
        `<ol class="agent-steps"><li><strong>Your IP stays yours</strong>: drafts default to <code>All-Rights-Reserved</code> and stay private until you publish in the browser.</li><li><strong>Local secret &amp; path guard</strong>: <code>ip-guard.mjs</code> blocks credentials/keys and scrubs <code>/Users/...</code> paths before anything leaves your machine.</li><li><strong>Attach BuildGuild evidence</strong>: pass <code>--from-evidence evidence.json</code> to embed trial scores and <code>[[build:...]]</code> citations automatically.</li></ol>` +
        tokenSection +
        cmdCard('Prompt for Claude Code or Codex (hearth-capture)', capturePrompt, 'cmd-capture-prompt') +
        cmdCard('Direct CLI command (also supports --local-only out.md)', captureCli, 'cmd-capture-cli');
    }
  }

  document.addEventListener('click', async ev => {
    const trigger = ev.target.closest('[data-agent-modal]');
    if (trigger) {
      activeTab = trigger.dataset.agentModal || 'install';
      ctx = {
        ref: trigger.dataset.agentRef || '',
        title: trigger.dataset.agentTitle || '',
        mdUrl: trigger.dataset.agentMd || '',
        license: trigger.dataset.agentLicense || 'All-Rights-Reserved',
        holder: trigger.dataset.agentHolder || 'Author',
      };
      renderPanel();
      if (typeof modal.showModal === 'function' && !modal.open) modal.showModal();
      return;
    }

    const copyMdBtn = ev.target.closest('[data-copy-md]');
    if (copyMdBtn) {
      copyMdBtn.disabled = true;
      try {
        const r = await fetch(copyMdBtn.dataset.copyMd);
        if (!r.ok) throw Error('Could not fetch Markdown');
        await copyText(await r.text(), copyMdBtn, 'Copied .md!');
      } catch (err) {
        say(err.message);
      } finally {
        copyMdBtn.disabled = false;
      }
    }
  });

  modal.addEventListener('click', async ev => {
    if (ev.target === modal || ev.target.closest('[data-agent-close]')) {
      if (typeof modal.close === 'function') modal.close();
      return;
    }
    const tab = ev.target.closest('[data-agent-tab]');
    if (tab) { activeTab = tab.dataset.agentTab; renderPanel(); return; }
    const rt = ev.target.closest('[data-agent-runtime]');
    if (rt) { runtime = rt.dataset.agentRuntime; renderPanel(); return; }
    const sc = ev.target.closest('[data-agent-scope]');
    if (sc) { scope = sc.dataset.agentScope; renderPanel(); return; }
    const copyBtn = ev.target.closest('[data-copy-target]');
    if (copyBtn) {
      const codeEl = document.getElementById(copyBtn.dataset.copyTarget);
      if (codeEl) await copyText(codeEl.textContent, copyBtn);
      return;
    }
    const mintBtn = ev.target.closest('#modal-mint-token');
    if (mintBtn) {
      mintBtn.disabled = true;
      try {
        const r = await request('/blog/api/tokens', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': state.csrf },
          body: JSON.stringify({ name: 'Hearth Companion (Claude/Codex)', expires_days: 90 }),
        });
        mintedToken = r.token;
        renderPanel();
        say('Personal Agent Token minted (strictly private drafts only).');
      } catch (err) {
        say(err.message);
        mintBtn.disabled = false;
      }
    }
  });
}

const COMPOSER_TEMPLATES = {
  'field-note': {
    label: 'Field Note (Measured)',
    kind: 'article',
    tags: 'field-notes',
    body: '## Hypothesis\nWhat single change did you test, and why should it move outcomes?\n\n## Build & Modules\nCite the build or modules (e.g. `[[build:runbook-first]]`, `[[module:hook/operating-docs-notice]]`).\n\n## Trial & Environment\nName the trial version, model ID, effort, and number of runs.\n\n## Observed Delta vs. Bare Runtime\nReport both wins and neutral/failed runs. Failed runs stay in the denominator.\n\n## What Broke & Limits\nWhat still failed, and where should this build NOT be used?\n',
  },
  postmortem: {
    label: 'Trial Postmortem',
    kind: 'article',
    tags: 'trials, postmortem',
    body: '## Trial & Case\nWhich trial version and case surfaced the failure?\n\n## Failure Mode\nWhat did the agent do, and why did the deterministic grader reject it?\n\n## Reproduction\nExact command or minimal fixture steps to reproduce locally.\n\n## Fix & Verification\nWhat changed in the build or trial, and how did the delta move?\n',
  },
  'season-note': {
    label: 'Season Note',
    kind: 'article',
    tags: 'season-notes',
    body: '## What Moved This Week\nSummarize tier changes, newly accepted evidence, and notable shifts.\n\n## Accepted Evidence\nList builds, trials, and reproduction runs accepted since the last note.\n\n## Trial & Catalog Changes\nVersion bumps, new modules, or calibration findings.\n\n## Open Quests\nWhich builds currently need an independent Assayer reproduction?\n',
  },
  assay: {
    label: 'Assay Request',
    kind: 'question',
    tags: 'assays, questions',
    body: '## Build & Trial Target\nName the build (`[[build:...]]`) and trial (`[[trial:...]]`) you are testing.\n\n## Command to Reproduce\n```sh\nnode cli/buildguild.mjs test <build> --trial <trial> --model claude-sonnet-5-5 --max-cost-usd 5\n```\n\n## Reference Score & Question\nWhat score or behavior did you observe, and what specific question are you asking the hall?\n',
  },
  blank: {
    label: 'Blank',
    kind: null,
    tags: '',
    body: '',
  },
};

let draft = null, saving = null, dirty = false, timer;

async function composer() {
  const id = location.pathname.match(/\/draft\/(\d+)/)?.[1];
  const parent = Number(new URL(location.href).searchParams.get('parent')) || null;
  draft = id ? await query('draft', { id }) : null;
  const catalog = await request('/blog/api/catalog').catch(() => null);
  const canEdit = !draft || (draft.author === state.user.id && draft.state !== 'published');
  const isStaffEditor = ['editor', 'admin'].includes(state.user.role);
  const canSchedule = draft?.state !== 'published' && (isStaffEditor || (canEdit && (draft?.kind || (parent ? 'answer' : 'article')) !== 'article'));
  const reviewBanner = draft?.review_note
    ? `<aside class="review-note"><strong>Editor feedback:</strong> ${e(draft.review_note)}</aside>`
    : '';
  const scheduledBanner = draft?.state === 'scheduled' && draft.scheduled_for
    ? `<aside class="review-note"><strong>Scheduled for publication:</strong> ${e(draft.scheduled_for)} <button class="btn btn-ghost btn-sm" type="button" id="unschedule-draft">Cancel schedule</button></aside>`
    : '';

  const templateBar = !draft && !parent && canEdit
    ? `<div class="template-bar" role="group" aria-label="Chronicle starter templates"><span class="eyebrow">Starter template</span>${Object.entries(COMPOSER_TEMPLATES).map(([key, tpl]) => `<button class="btn btn-ghost btn-sm" type="button" data-template="${key}">${e(tpl.label)}</button>`).join('')}</div>`
    : '';

  const catalogOptions = catalog
    ? [
        ...(catalog.builds?.length ? [`<optgroup label="Builds">${catalog.builds.map(b => `<option value="${e(b.ref)}">${e(b.name)} (${e(b.ref)})</option>`).join('')}</optgroup>`] : []),
        ...(catalog.trials?.length ? [`<optgroup label="Trials">${catalog.trials.map(t => `<option value="${e(t.ref)}">${e(t.name)} (${e(t.ref)})</option>`).join('')}</optgroup>`] : []),
        ...(catalog.modules?.length ? [`<optgroup label="Modules">${catalog.modules.map(m => `<option value="${e(m.ref)}">${e(m.name)} (${e(m.ref)})</option>`).join('')}</optgroup>`] : []),
        ...(catalog.season ? [`<optgroup label="Season"><option value="${e(catalog.season.ref)}">${e(catalog.season.name)} (${e(catalog.season.ref)})</option></optgroup>`] : []),
      ].join('')
    : '';

  const refPickerHTML = canEdit && catalogOptions
    ? `<div class="ref-picker"><label class="field">Cite BuildGuild record (optional, up to 10)<select id="ref-select"><option value="">Choose a build, trial, module, or season…</option>${catalogOptions}</select></label><button class="btn btn-ghost" type="button" id="add-ref">Attach record</button></div>`
    : '';

  const draftLicense = draft?.license || DEFAULT_MEMBER_LICENSE;
  const licenseOptions = LICENSE_CATALOG.map(l => `<option value="${e(l.id)}" ${l.id === draftLicense ? 'selected' : ''}>${e(l.label)}</option>`).join('');

  $('#composer').innerHTML =
    `<p class="eyebrow">THE HEARTH WORKSPACE / ${e(draft?.state || 'NEW DRAFT')}${draft?.ai_assisted ? ' · AGENT-ASSISTED' : ''}</p>` +
    `<h1>${draft ? 'Keep the useful parts.' : 'Write something measured.'}</h1>` +
    `<p>Private until published. Field Notes (articles) need editor review. Cite real BuildGuild records so readers can verify or reproduce your claims; raw HTML and embedded images are never rendered.</p>` +
    `<aside class="ip-box"><strong>Personal Intellectual Property Protection</strong><p class="muted">You keep 100% copyright to your knowledge. New drafts default to <strong>All Rights Reserved</strong>, stay private until you publish, and agent plugins can only create private drafts for your review — never auto-publish.</p></aside>` +
    reviewBanner + scheduledBanner + templateBar +
    `<div class="grounding-hud" id="grounding-hud" aria-label="Hearth grounding meter"><div class="grounding-hud-head"><span>HEARTH READINESS</span><span class="grounding-rank" id="hud-rank">Drafting</span></div><span class="hud-pip pip-title" id="pip-title">1. Title &amp; kind</span><span class="hud-pip pip-sections" id="pip-sections">2. Sections (##)</span><span class="hud-pip pip-refs" id="pip-refs">3. Cited record</span><span class="hud-pip pip-code" id="pip-code">4. Code / evidence</span></div>` +
    `<form id="draft-form">` +
    `<label class="field">Type<select name="kind" ${draft || parent ? 'disabled' : ''}>${[['article', 'Field Note (article)'], ['question', 'Assay & Question (question)'], ['discussion', 'Hall Discussion (discussion)'], ['answer', 'Answer (answer)']].filter(([k]) => k !== 'answer' || parent || draft?.kind === 'answer').map(([k, lbl]) => `<option value="${k}" ${k === (draft?.kind || (parent ? 'answer' : 'article')) ? 'selected' : ''}>${lbl}</option>`).join('')}</select></label>` +
    `<label class="field">Personal IP &amp; Reuse License<select name="license" ${canEdit ? '' : 'disabled'}>${licenseOptions}</select></label>` +
    `<label class="field"><input type="checkbox" name="ai_assisted" ${draft?.ai_assisted ? 'checked' : ''} ${canEdit ? '' : 'disabled'}> Drafted or summarized with an agent (transparency badge)</label>` +
    `<label class="field">Title<input name="title" required maxlength="180" value="${e(draft?.title || '')}" ${canEdit ? '' : 'readonly'}></label>` +
    `<label class="field">Tags (comma-separated, up to 10)<input name="tags" value="${e(draft?.tags.join(', ') || '')}" ${canEdit ? '' : 'readonly'}></label>` +
    refPickerHTML +
    `<div class="attached-refs" id="attached-refs"></div>` +
    `<div id="ip-scan-alert" role="status" aria-live="polite"></div>` +
    `<div class="toolbar" aria-label="Markdown formatting"><button class="btn btn-ghost" type="button" data-insert="bold">Bold</button><button class="btn btn-ghost" type="button" data-insert="italic">Italic</button><button class="btn btn-ghost" type="button" data-insert="heading">Heading</button><button class="btn btn-ghost" type="button" data-insert="list">List</button><button class="btn btn-ghost" type="button" data-insert="quote">Quote</button><button class="btn btn-ghost" type="button" data-insert="code">Code block</button><button class="btn btn-ghost" type="button" data-insert="link">Link</button><button class="btn btn-ghost" type="button" data-insert="ref">Cite record</button></div>` +
    `<div class="editor-grid"><label class="field">Source<textarea name="body" maxlength="131072" required ${canEdit ? '' : 'readonly'}>${e(draft?.body || '')}</textarea></label><section><h2>Preview</h2><div class="preview prose" id="preview"></div></section></div>` +
    `<div class="actions">${canEdit ? '<button class="btn btn-primary" type="submit">Save draft</button><button class="btn btn-ghost" type="button" id="submit-draft">Submit for review</button>' : ''}${draft?.state !== 'published' ? '<button class="btn btn-ghost" type="button" id="publish-draft">Publish</button>' : ''}${draft?.state === 'submitted' && isStaffEditor ? '<button class="btn btn-ghost" type="button" id="reject-draft">Return for changes</button>' : ''}<button class="btn btn-ghost" type="button" id="download-draft">Download text</button><button class="btn btn-ghost" type="button" id="recover-draft">Recover unsaved text</button></div>` +
    `${canSchedule ? `<div class="schedule-box"><label class="field">Schedule publication (local time)<input name="scheduled_for" type="datetime-local"></label><button class="btn btn-ghost" type="button" id="schedule-draft">Schedule publish</button></div>` : ''}` +
    `<p class="meta" id="save-state">${draft ? 'Saved version ' + draft.version : 'Not saved yet. Press Save draft to begin autosave.'}</p>` +
    `</form>`;

  const form = $('#draft-form'), source = form.elements.body, preview = () => $('#preview').innerHTML = markdown(source.value);
  const recoveryKey = () => `bg-recovery:${state.user.id}:${draft?.id || 'new'}`;
  let attachedRefs = Array.isArray(draft?.refs) ? [...draft.refs] : [];
  const renderRefs = () => {
    const box = $('#attached-refs');
    if (!box) return;
    box.innerHTML = attachedRefs.map(r => `<span class="attached-ref">${e(r)}${canEdit ? `<button type="button" data-remove-ref="${e(r)}" aria-label="Remove ${e(r)}">×</button>` : ''}</span>`).join('');
    for (const btn of box.querySelectorAll ? box.querySelectorAll('[data-remove-ref]') : []) {
      btn.onclick = () => {
        if (!canEdit || finalizing || published || navigating) return;
        attachedRefs = attachedRefs.filter(x => x !== btn.dataset.removeRef);
        renderRefs();
        form.oninput();
      };
    }
  };
  const values = () => ({
    title: form.elements.title.value,
    body: source.value,
    tags: form.elements.tags.value.split(',').map(x => x.trim()).filter(Boolean),
    refs: [...attachedRefs],
    license: form.elements.license?.value || DEFAULT_MEMBER_LICENSE,
    ai_assisted: Boolean(form.elements.ai_assisted?.checked),
  });
  let generation = 0, finalizing = false, navigating = false, published = false;

  // A final action owns the editor until its acknowledged save + command finish.
  // Generation checks also defend against input/recovery arriving despite the UI lock.
  const controls = [...form.querySelectorAll('input, textarea, select, button')].filter(control => control !== $('#download-draft'));
  const priorDisabled = new Map();
  function lock() { for (const control of controls) { priorDisabled.set(control, control.disabled); control.disabled = true; } }
  function unlock() { for (const [control, disabled] of priorDisabled) control.disabled = disabled; priorDisabled.clear(); if (draft) form.elements.kind.disabled = true; }
  const updateHud = () => {
    const pipTitle = $('#pip-title'), pipSec = $('#pip-sections'), pipRefs = $('#pip-refs'), pipCode = $('#pip-code'), rank = $('#hud-rank');
    if (!pipTitle || !pipTitle.classList) return;
    const hasTitle = form.elements.title.value.trim().length >= 5;
    const hasSections = /^#{1,4} +.+$/m.test(source.value);
    const hasRefs = attachedRefs.length > 0 || /\[\[(?:build|trial|module|season):[a-z0-9\/-]+\]\]/i.test(source.value);
    const hasCode = /```[\s\S]+?```|`[^`\n]+`|\|.*---.*\|/.test(source.value);
    const score = [hasTitle, hasSections, hasRefs, hasCode].filter(Boolean).length;
    pipTitle.classList.toggle('is-lit', hasTitle);
    pipSec.classList.toggle('is-lit', hasSections);
    pipRefs.classList.toggle('is-lit', hasRefs);
    pipCode.classList.toggle('is-lit', hasCode);
    if (rank) rank.textContent = ['Drafting', 'Drafting', 'Structured', 'Grounded', 'Assay-Ready'][score];
    const scanBox = $('#ip-scan-alert');
    if (scanBox) {
      const scan = scanForSecretsAndLeaks(`${form.elements.title.value}\n${source.value}`);
      if (!scan.ok) {
        scanBox.innerHTML = `<div class="ip-alert ip-alert-block"><strong>Secret detected — redact before publishing:</strong> ${e(scan.blockers.map(b => b.label).join('; '))}</div>`;
      } else if (scan.warnings.length) {
        scanBox.innerHTML = `<div class="ip-alert ip-alert-warn"><strong>Personal IP &amp; privacy check:</strong> ${e(scan.warnings.map(w => w.label).join(' · '))}</div>`;
      } else {
        scanBox.innerHTML = '';
      }
    }
  };
  preview();
  renderRefs();
  updateHud();

  if ($('#add-ref') && $('#ref-select')) {
    $('#add-ref').onclick = () => {
      if (!canEdit || finalizing || published || navigating) return;
      const val = $('#ref-select').value;
      if (!val || attachedRefs.includes(val) || attachedRefs.length >= 10) return;
      attachedRefs.push(val);
      $('#ref-select').value = '';
      renderRefs();
      form.oninput();
    };
  }

  for (const btn of document.querySelectorAll('[data-template]')) {
    btn.onclick = () => {
      if (!canEdit || finalizing || published || navigating) return;
      const tpl = COMPOSER_TEMPLATES[btn.dataset.template];
      if (!tpl) return;
      if (source.value.trim() && !confirm('Replace current editor source with the ' + tpl.label + ' starter?')) return;
      if (tpl.kind && !form.elements.kind.disabled) form.elements.kind.value = tpl.kind;
      if (tpl.tags && !form.elements.tags.value.trim()) form.elements.tags.value = tpl.tags;
      source.value = tpl.body;
      form.oninput();
      say('Loaded ' + tpl.label + ' template.');
    };
  }

  const backup = () => {
    try { sessionStorage.setItem(recoveryKey(), JSON.stringify(values())); }
    catch { say('Browser recovery storage unavailable. Download text before leaving.'); }
  };

  form.oninput = () => {
    preview();
    updateHud();
    if (!canEdit) return;
    generation++; dirty = true; backup();
    $('#save-state').textContent = 'Unsaved changes';
    clearTimeout(timer);
    if (draft && !finalizing && !published) {
      timer = setTimeout(() => { if (!finalizing && !published) return save().catch(err => say(err.message)); }, 1500);
    }
  };

  async function save() {
    if (saving) { await saving; if (dirty) return save(); return draft; }
    if (!canEdit) return draft;
    if (published) throw Error('This draft was published. Download the remaining text before leaving.');
    if (!form.reportValidity() || !form.elements.title.value.trim() || !source.value) throw Error('Title and source are required.');
    const snapshot = values(), savedGeneration = generation, oldKey = recoveryKey();
    dirty = false; backup(); $('#save-state').textContent = 'Saving…';
    saving = (async () => {
      try {
        draft = await command(
          draft ? 'draft_save' : 'draft_create',
          draft ? { id: draft.id, version: draft.version, ...snapshot } : { kind: form.elements.kind.value, parent_id: parent, ...snapshot }
        );
        history.replaceState(null, '', '/blog/draft/' + draft.id);
        form.elements.kind.disabled = true;
        dirty = generation !== savedGeneration;
        $('#save-state').textContent = 'Saved version ' + draft.version + (dirty ? ' · newer edits pending' : '');
        if (!dirty && !finalizing) {
          sessionStorage.removeItem(oldKey);
          sessionStorage.removeItem(recoveryKey());
        } else {
          backup();
          if (oldKey !== recoveryKey()) sessionStorage.removeItem(oldKey);
        }
        return draft;
      } catch (err) {
        dirty = true; backup();
        $('#save-state').textContent = 'NOT SAVED — ' + err.message + ' Download your text before reloading.';
        throw err;
      } finally { saving = null; }
    })();
    return saving;
  }

  form.onsubmit = ev => {
    ev.preventDefault();
    if (finalizing || published || navigating) return;
    return save().then(() => { if (!finalizing) say(dirty ? 'Newer edits remain unsaved.' : 'Draft saved.'); }).catch(err => say(err.message));
  };

  async function runFinalAction(op, extraArgs = {}) {
    if (finalizing || published || navigating) return;
    const intendedGeneration = generation;
    finalizing = true; clearTimeout(timer); lock(); backup();
    try {
      while (saving) await saving;
      if (generation !== intendedGeneration) throw Error('Text changed while saving. Nothing was finalized; review and try again.');
      if (canEdit && (dirty || !draft)) await save();
      if (generation !== intendedGeneration || dirty) throw Error('Text changed while saving. Nothing was finalized; review and try again.');
      const r = await command(op, { id: draft.id, version: draft.version, ...extraArgs });
      published = op === 'publish';
      if (!published) draft = r;
      if (generation !== intendedGeneration) {
        dirty = true; backup();
        say('The saved version was ' + (published ? 'published' : 'updated') + '. Newer text is still here, not finalized. ' + (published ? 'Download it before leaving.' : 'Review and save it before trying again.'));
        return;
      }
      dirty = false; sessionStorage.removeItem(recoveryKey()); navigating = true;
      location.href = published ? postHref(r) : '/blog/writing';
    } catch (err) { backup(); say(err.message); }
    finally { finalizing = false; if (!navigating && !published) unlock(); }
  }

  for (const [btnId, op] of [['submit-draft', 'submit'], ['publish-draft', 'publish'], ['reject-draft', 'reject']]) {
    if ($('#' + btnId)) {
      $('#' + btnId).onclick = async () => {
        const reason = op === 'reject' ? prompt('What needs to change? (3–1000 chars)') : undefined;
        if (op === 'reject' && !reason) return;
        return runFinalAction(op, reason ? { reason } : {});
      };
    }
  }

  if ($('#schedule-draft')) {
    $('#schedule-draft').onclick = async () => {
      const raw = form.elements.scheduled_for?.value;
      if (!raw) return say('Choose a future date and time first.');
      const iso = new Date(raw).toISOString();
      return runFinalAction('schedule', { scheduled_for: iso });
    };
  }

  if ($('#unschedule-draft')) {
    $('#unschedule-draft').onclick = async () => {
      try {
        await command('unschedule', { id: draft.id, version: draft.version });
        location.reload();
      } catch (err) { say(err.message); }
    };
  }

  $('#download-draft').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([form.elements.title.value + '\n\n' + source.value], { type: 'text/plain' }));
    a.download = 'buildguild-draft.txt'; a.click(); URL.revokeObjectURL(a.href);
  };

  $('#recover-draft').onclick = () => {
    if (finalizing || published || navigating) return;
    const raw = sessionStorage.getItem(recoveryKey()) || sessionStorage.getItem(`bg-recovery:${state.user.id}:new`);
    if (!raw) return say('No unsaved recovery text in this browser tab.');
    if (!canEdit) return say('This draft is read-only. Download its text or start a new draft.');
    const v = JSON.parse(raw);
    for (const k of ['title', 'body']) form.elements[k].value = v[k];
    form.elements.tags.value = (v.tags || []).join(', ');
    if (v.license && form.elements.license) form.elements.license.value = v.license;
    if (v.ai_assisted !== undefined && form.elements.ai_assisted) form.elements.ai_assisted.checked = Boolean(v.ai_assisted);
    if (Array.isArray(v.refs)) { attachedRefs = [...v.refs]; renderRefs(); }
    form.oninput();
    say('Recovery text loaded, not yet saved.');
  };

  for (const b of document.querySelectorAll('[data-insert]')) {
    b.onclick = () => {
      if (!canEdit || finalizing || published || navigating) return;
      const a = source.selectionStart, z = source.selectionEnd, selected = source.value.slice(a, z) || 'text';
      const v = {
        bold: `**${selected}**`,
        italic: `*${selected}*`,
        heading: `\n## ${selected}\n`,
        list: `\n- ${selected}\n`,
        quote: `\n> ${selected}\n`,
        code: '\n```\n' + selected + '\n```\n',
        link: `[${selected}](https://example.com)`,
        ref: `[[build:${selected === 'text' ? 'runbook-first' : selected}]]`,
      }[b.dataset.insert];
      source.setRangeText(v, a, z, 'select');
      source.focus();
      source.dispatchEvent(new Event('input', { bubbles: true }));
    };
  }

  window.addEventListener('beforeunload', ev => {
    if (dirty || saving || (finalizing && !navigating)) { ev.preventDefault(); ev.returnValue = ''; }
  });
}

async function workspace() {
  const view = location.pathname.split('/').at(-1), box = $('#workspace'), params = new URL(location.href).searchParams, off = Number(params.get('offset') || 0);

  if (view === 'collection') {
    const activeRarity = (params.get('rarity') || '').toLowerCase();
    const onlyUpgraded = params.get('upgraded') === '1';
    const data = await query('collection', {
      offset: off,
      ...(activeRarity ? { rarity: activeRarity } : {}),
      ...(onlyUpgraded ? { upgraded: '1' } : {}),
    });
    const sum = data.summary || { total: 0, upgraded: 0, by_rarity: {} };
    const items = data.items || [];
    const viaLabel = v => v === 'saved' ? 'Bookmarked' : v === 'upvoted' ? 'Useful' : v === 'replied' ? 'Replied' : v;

    const filterLinks = [
      `<a class="vault-filter${!activeRarity && !onlyUpgraded ? ' is-active' : ''}" href="/blog/collection">All <span class="num">${sum.total}</span></a>`,
      `<a class="vault-filter vault-filter-ascended${onlyUpgraded ? ' is-active' : ''}" href="${onlyUpgraded ? '/blog/collection' : '/blog/collection?upgraded=1'}">↑ Ascended <span class="num">${sum.upgraded}</span></a>`,
      ...[...RARITY_TIERS].reverse().map(t => {
        const n = sum.by_rarity?.[t.key] || 0;
        const active = activeRarity === t.key;
        return `<a class="vault-filter rar-${e(t.key)}${active ? ' is-active' : ''}" href="${active ? '/blog/collection' : '/blog/collection?rarity=' + encodeURIComponent(t.key)}">${e(t.label)} <span class="num">${n}</span></a>`;
      }),
    ].join('');

    const cardsHTML = items.length
      ? `<div class="feed feed-grid">${items.map((item, idx) => {
          const km = kindInfo(item);
          const curMeta = rarityMeta(item.rarity);
          const oldMeta = rarityMeta(item.collected_rarity);
          const fpGain = Math.max(0, (Number(item.forge_power) || 0) - (Number(item.collected_fp) || 0));
          const ascendHTML = item.upgraded
            ? `<div class="ascended-badge">↑ ASCENDED · ${e(oldMeta.label)} → ${e(curMeta.label)}${fpGain > 0 ? ` (+${fpGain} FP)` : ''}</div>`
            : '';
          const refs = (item.refs || []).slice(0, 3);
          const refRow = refs.length
            ? `<div class="ref-row">${refs.map(r => `<a class="ref-chip ref-${e(r.split(':')[0])}" href="/blog?ref=${encodeURIComponent(r)}">${e(r)}</a>`).join('')}</div>`
            : '';
          const knChip = item.source_id && item.source_kind === 'kn' ? `<span class="kn-id">${e(item.source_id)}</span>` : '';
          return `<article class="card lane-${e(km.lane)} rar-${e(curMeta.key)} s${Math.min(11, idx)}" tabindex="0">` +
            `<div class="card-head"><span class="eyebrow lane-eyebrow">${knChip}${e(km.label)}</span><div class="card-badges"><span class="rarity-pill rar-${e(curMeta.key)}">${e(curMeta.label)}</span></div></div>` +
            ascendHTML +
            `<h2><a href="${postHref(item)}">${e(item.title)}</a></h2>` +
            `<p class="card-excerpt">${e(item.source_digest || excerpt(item.body, 145))}</p>` +
            refRow +
            `<div class="via-row">${(item.collected_via || []).map(v => `<span class="via-chip">${e(viaLabel(v))}</span>`).join('')}<span class="meta num">Collected at ${item.collected_fp} FP (${e(oldMeta.label)})</span></div>` +
            `<div class="card-foot"><div class="card-foot-left">${ascendMeterHTML(item, true)}<span class="meta num"><a href="/blog/member/${item.author}">${e(item.name)}</a> · ↑ ${item.score} · ${item.replies} ${item.replies === 1 ? 'reply' : 'replies'}</span></div></div>` +
            `</article>`;
        }).join('')}</div>`
      : `<div class="empty"><p>${sum.total === 0 ? 'Your Collection Vault is empty. Pull a card from the Hearth and upvote, collect, or reply to keep it here and watch it level up.' : 'No collected cards match this filter.'}</p><p><a class="btn btn-primary" href="/blog">Go to Hearth Draw</a></p></div>`;

    box.innerHTML =
      `<div class="vault-header"><div><p class="eyebrow">LIVING HEARTH VAULT</p><h1>My Collection</h1><p class="muted">Every KN, guide, field note, or discussion you bookmark, mark useful, or reply to enters your vault automatically — and keeps upgrading as the guild interacts with it.</p></div><div class="actions"><a class="btn btn-primary" href="/blog">Pull from Hearth</a><a class="btn btn-ghost" href="/blog/saved">Saved bookmarks</a></div></div>` +
      `<nav class="vault-stats" aria-label="Filter collection by rarity">${filterLinks}</nav>` +
      cardsHTML + pager(items.length);
  }

  if (view === 'writing') {
    const rows = await query('writing', { offset: off });
    box.innerHTML = '<h1>My writing</h1><a class="btn btn-primary" href="/blog/new">New post</a>' +
      rows.map(d =>
        `<article class="workspace-row"><span class="eyebrow">${e(d.kind)} / ${e(d.state)} / V${d.version}${d.scheduled_for ? ' / ' + e(d.scheduled_for) : ''}</span><h2><a href="/blog/draft/${d.id}">${e(d.title)}</a></h2>${d.review_note ? `<p class="muted">Feedback: ${e(d.review_note)}</p>` : ''}${d.post_id ? `<a href="/blog/${d.post_id}">Published post</a>` : ''}</article>`
      ).join('') + pager(rows.length);
  }

  if (view === 'saved') {
    const rows = await query('saved', { offset: off });
    box.innerHTML = '<h1>Saved privately</h1>' + list(rows) + pager(rows.length);
  }

  if (view === 'notifications') {
    const rows = await query('notifications', { offset: off });
    const hasUnread = rows.some(n => !n.read);
    box.innerHTML = `<div class="community-heading"><h1>Notifications</h1>${hasUnread ? '<button type="button" class="btn btn-ghost" data-action="read_all_notifications">Mark all read</button>' : ''}</div>` +
      (rows.map(n => {
        const href = n.post_id ? (n.post_slug ? `/blog/${n.post_id}/${n.post_slug}` : `/blog/${n.post_id}`) : '/blog/writing';
        return `<article class="workspace-row${n.read ? '' : ' unread'}"><a href="${href}">${e(n.message)}</a> <span class="meta">${e(new Date(n.created).toISOString().slice(0, 10))}</span> ${n.read ? '<span class="meta">Read</span>' : `<button class="btn btn-ghost btn-sm" data-action="read_notification" data-id="${n.id}">Mark read</button>`}</article>`;
      }).join('') || '<p class="empty">No notifications yet.</p>') + pager(rows.length);
  }

  if (view === 'settings') {
    const [m, subs, tokData] = await Promise.all([query('me'), query('subscriptions'), request('/blog/api/tokens').catch(() => ({ tokens: [] }))]);
    const tokens = tokData.tokens || [];
    const tokenRows = tokens.map(t => {
      const revoked = Boolean(t.revoked_at);
      return `<div class="workspace-row token-row"><div><strong>${e(t.name)}</strong> <code class="num">${e(t.token_prefix)}…</code> <span class="meta">scopes: ${e((t.scopes || []).join(', '))}${t.last_used ? ' · last used ' + e(new Date(t.last_used).toISOString().slice(0, 10)) : ' · never used'}${t.expires ? ' · expires ' + e(new Date(t.expires).toISOString().slice(0, 10)) : ''}${revoked ? ' · REVOKED' : ''}</span></div>${revoked ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-revoke-token="${t.id}">Revoke</button>`}</div>`;
    }).join('') || '<p class="muted">No personal agent tokens created yet.</p>';

    box.innerHTML =
      `<h1>Your settings</h1><p>Private preferences. Your bio and website are public. No password is stored here.</p>` +
      `<form id="profile-form"><label class="field">Display name<input name="name" required maxlength="80" value="${e(m.name)}"></label><label class="field">Bio<textarea name="bio" maxlength="1000">${e(m.bio)}</textarea></label><label class="field">Website (https://)<input name="website" type="url" value="${e(m.website)}"></label><label class="field"><input type="checkbox" name="activity" ${m.activity ? 'checked' : ''}> Show public activity</label><label class="field"><input type="checkbox" name="notifications" ${m.notifications ? 'checked' : ''}> Receive in-app notifications</label><button class="btn btn-primary">Save settings</button></form>` +
      `<section class="agent-tokens-box"><h2>Personal Agent Tokens (Context → Private Draft)</h2><p>Connect your local coding agent (<code>hearth-companion</code> plugin) so it can capture session experiments as <strong>private drafts</strong>. Tokens are strictly scoped to <code>read</code> and <code>draft:write</code> — an agent can <strong>never</strong> publish publicly on your behalf.</p><form id="token-create-form" class="schedule-box"><label class="field">Token label<input name="name" required maxlength="60" placeholder="e.g. MacBook Claude Code"></label><label class="field">Expires in (days, 1–365)<input name="expires_days" type="number" min="1" max="365" value="90"></label><button class="btn btn-primary" type="submit">Create agent token</button></form><div id="token-reveal"></div><div id="token-list">${tokenRows}</div></section>` +
      `<section><h2>Followed authors</h2>${subs.authors.map(a => `<div class="workspace-row"><a href="/blog/member/${a.id}">${e(a.name)}</a> <span class="meta">@${e(a.login)}</span> <button class="btn btn-ghost btn-sm" data-action="follow_author" data-id="${a.id}" data-enabled="false">Unfollow</button></div>`).join('') || '<p class="muted">Not following any authors yet.</p>'}</section>` +
      `<section><h2>Followed tags</h2>${subs.tags.map(t => `<div class="workspace-row"><a href="/blog?tag=${encodeURIComponent(t)}">#${e(t)}</a> <button class="btn btn-ghost btn-sm" data-action="follow_tag" data-tag="${e(t)}" data-enabled="false">Unfollow</button></div>`).join('') || '<p class="muted">Not following any tags yet.</p>'}</section>` +
      `<section class="danger-zone"><h2>Your data &amp; account</h2><p>Export all of your community profile, drafts, posts, replies, saves, collections, watches, subscriptions, and notifications as JSON.</p><p><a class="btn btn-ghost" href="/blog/api/export">Download my data (JSON)</a></p>${m.role === 'member' ? `<form id="delete-account-form"><p>Deleting your account clears your display name, bio, website, private drafts, saves, collections, watches, subscriptions, agent tokens, and notifications, and signs you out immediately. Published posts remain attributed to "Former member".</p><label class="field">Type your login (<code>${e(m.login)}</code>) to confirm<input name="confirm_login" required autocomplete="off"></label><button class="btn btn-ghost" type="submit">Delete my account</button></form>` : '<p class="muted">Staff accounts require operator demotion before deletion.</p>'}</section>`;

    $('#profile-form').onsubmit = async ev => {
      ev.preventDefault();
      const f = ev.target.elements;
      try {
        const r = await command('profile', { version: m.version, name: f.name.value, bio: f.bio.value, website: f.website.value, activity: f.activity.checked, notifications: f.notifications.checked });
        m.version = r.version;
        say('Settings saved.');
      } catch (err) { say(err.message); }
    };

    if ($('#token-create-form')) {
      $('#token-create-form').onsubmit = async ev => {
        ev.preventDefault();
        const f = ev.target.elements;
        try {
          const r = await request('/blog/api/tokens', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-csrf-token': state.csrf },
            body: JSON.stringify({ name: f.name.value, expires_days: Number(f.expires_days.value) || 90 }),
          });
          f.name.value = '';
          $('#token-reveal').innerHTML = `<div class="token-reveal"><strong>Copy your Personal Agent Token now (shown once):</strong><pre><code>export BUILDGUILD_HEARTH_ORIGIN="${e(location.origin)}"\nexport BUILDGUILD_HEARTH_TOKEN="${e(r.token)}"</code></pre><p class="muted">${e(r.notice)}</p></div>`;
          say('Personal agent token created (private drafts only).');
        } catch (err) { say(err.message); }
      };
    }

    box.addEventListener('click', async ev => {
      const btn = ev.target.closest('[data-revoke-token]');
      if (!btn) return;
      btn.disabled = true;
      try {
        await request('/blog/api/tokens/revoke', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': state.csrf },
          body: JSON.stringify({ id: Number(btn.dataset.revokeToken) }),
        });
        location.reload();
      } catch (err) {
        say(err.message);
        btn.disabled = false;
      }
    });

    if ($('#delete-account-form')) {
      $('#delete-account-form').onsubmit = async ev => {
        ev.preventDefault();
        const confirmLogin = ev.target.elements.confirm_login.value;
        if (!confirm('Delete your community account and clear all private data?')) return;
        try {
          await command('delete_account', { confirm_login: confirmLogin });
          location.href = '/blog';
        } catch (err) { say(err.message); }
      };
    }
  }

  if (view === 'admin') {
    const data = await query('admin');
    box.innerHTML =
      `<p class="eyebrow">STAFF / ${e(state.user.role)}</p><h1>Keep the workshop useful.</h1>` +
      `<h2>Review queue</h2>${data.review.map(d => `<article class="workspace-row"><span class="eyebrow">${e(d.kind)}</span><h3><a href="/blog/draft/${d.id}">${e(d.title)}</a></h3><p>Submitted version ${d.version}. Open to review, publish, schedule, or return.</p></article>`).join('') || '<p>No submitted work available to this role.</p>'}` +
      `<h2>Scheduled publications</h2>${(data.scheduled || []).map(d => `<article class="workspace-row"><span class="eyebrow">${e(d.kind)} / ${e(d.scheduled_for)}</span><h3><a href="/blog/draft/${d.id}">${e(d.title)}</a></h3></article>`).join('') || '<p>No scheduled drafts.</p>'}` +
      `${['moderator', 'admin'].includes(state.user.role) ? `<h2>Moderation</h2>${moderationForm()}<h2>Reports</h2>${data.reports.map(r => `<article class="workspace-row"><a href="/blog/${r.post_id}">Post #${r.post_id}</a><p>${e(r.reason)}</p>${r.resolved ? 'Resolved' : `<button class="btn btn-ghost" data-action="resolve" data-id="${r.id}">Resolve report</button>`}</article>`).join('') || '<p>No reports.</p>'}<h2>Members</h2>${data.members.map(m => `<div class="workspace-row">${e(m.name)} · ${e(m.role)} · #${m.id}${m.deleted ? ' · deleted' : ''} ${m.role === 'member' && !m.deleted ? `<button class="btn btn-ghost" data-action="${m.suspended ? 'unsuspend' : 'suspend'}" data-id="${m.id}">${m.suspended ? 'Unsuspend' : 'Suspend'}</button>` : ''}</div>`).join('')}<h2>Audit (latest 50)</h2><div class="audit">${data.audit.map(a => `<p>${e(a.created)} · #${a.actor} · ${e(a.action)} #${a.target} · ${e(a.reason)}</p>`).join('')}</div>` : ''}`;
    bindModeration();
  }
}

function moderationForm(id = '') {
  return `<form class="staff" id="moderation-form"><label class="field">Target<select name="target"><option value="post">Post / answer</option><option value="comment">Reply</option></select></label><label class="field">Target ID<input name="id" type="number" min="1" required value="${id}"></label><label class="field">Action<select name="action">${['hide', 'restore', 'lock', 'unlock', 'pin', 'unpin'].map(a => `<option>${a}</option>`).join('')}</select></label><label class="field">Pin scope<select name="scope"><option value="home">Home (root posts)</option><option value="tag">Tag feed</option><option value="thread">Thread (answers / replies)</option></select></label><label class="field">Tag for tag pin<input name="tag" maxlength="30"></label><label class="field">Pin expiry (optional)<input name="expires" type="datetime-local"></label><label class="field">Reason<input name="reason" minlength="3" maxlength="1000" required></label><button class="btn btn-ghost">Apply moderation</button></form>`;
}

function bindModeration() {
  if (!$('#moderation-form')) return;
  $('#moderation-form').onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target.elements;
    try {
      await command('moderate', { id: Number(f.id.value), target: f.target.value, action: f.action.value, scope: f.scope.value, tag: f.tag.value, expires: f.expires.value ? new Date(f.expires.value).toISOString() : null, reason: f.reason.value });
      say('Moderation saved. Reload to see the resulting state.');
    } catch (err) { say(err.message); }
  };
}

document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-action]');
  if (!b) return;
  const a = b.dataset.action, id = Number(b.dataset.id);
  b.disabled = true;
  try {
    if (a === 'reply-to') {
      const f = $('#reply-form');
      if (!f) throw Error('This thread is read-only.');
      f.elements.parent_id.value = id;
      $('#reply-context').textContent = 'to reply #' + id;
      f.elements.body.focus();
      return;
    }
    if (a === 'edit-post') {
      const { post: p } = await query('thread', { id });
      const d = await command('draft_create', { post_id: p.id, kind: p.kind, parent_id: p.parent_id, title: p.title, body: p.body, tags: p.tags, refs: p.refs || [] });
      location.href = '/blog/draft/' + d.id;
      return;
    }
    if (a === 'history') {
      const rows = await query('history', { id });
      let box = $('#publication-history');
      if (!box) { box = document.createElement('section'); box.id = 'publication-history'; b.closest('.actions').after(box); }
      box.innerHTML = '<h2>Publication history (latest 20)</h2>' + rows.map(r => `<details><summary>Version ${r.version} · ${e(r.title)}</summary><div class="prose">${markdown(r.body)}</div></details>`).join('');
      return;
    }
    let args = { id }, op = a;
    if (a === 'vote') {
      args = { id, target: b.dataset.target, value: Number(b.dataset.value) };
      if (b.classList) { b.classList.remove('spark-pop'); void b.offsetWidth; b.classList.add('spark-pop'); }
    }
    if (a === 'save' || a === 'watch' || a === 'follow_author') args = { id, enabled: b.dataset.enabled === 'true' };
    if (a === 'follow_tag') args = { tag: b.dataset.tag, enabled: b.dataset.enabled === 'true' };
    if (a === 'read_all_notifications') args = {};
    if (a === 'accept') args.answer_id = Number(b.dataset.answer) || null;
    if (a === 'report') { args.reason = prompt('Why should staff review this post?'); if (!args.reason) return; }
    if (['withdraw', 'comment_withdraw'].includes(a) && !confirm('Withdraw this content from public view? Staff can restore it.')) return;
    if (a === 'comment_edit') { args.body = prompt('Replacement reply text (Markdown):'); if (!args.body) return; }
    if (a.startsWith('comment_')) args.version = Number(b.dataset.version);
    if (['suspend', 'unsuspend', 'resolve'].includes(a)) {
      op = 'moderate'; args.action = a;
      args.reason = prompt('Reason (required for the audit trail):');
      if (!args.reason) return;
    }
    await command(op, args);
    location.reload();
  } catch (err) { say(err.message); }
  finally { b.disabled = false; }
});

if ($('#reply-form')) {
  $('#reply-form').onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target.elements;
    try {
      await command('comment', { id: Number(ev.target.dataset.post), body: f.body.value, parent_id: Number(f.parent_id.value) || null });
      location.reload();
    } catch (err) { say(err.message); }
  };
}

if ($('#more-thread')) {
  const off = Number(new URL(location.href).searchParams.get('offset') || 0);
  $('#more-thread').href = '?offset=' + (off + 20);
}

try {
  initForgeDraw();
  initAgentModal();
  if ($('#composer')) await composer();
  if ($('#workspace')) await workspace();
  if ($('#staff-controls') && ['moderator', 'admin'].includes(state.user?.role)) {
    $('#staff-controls').innerHTML = '<h2>Staff controls</h2>' + moderationForm($('#staff-controls').dataset.id);
    bindModeration();
  }
} catch (err) { say(err.message); }
