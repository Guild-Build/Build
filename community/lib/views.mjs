// Pure server-rendered HTML templates for BuildGuild · The Hearth (/blog).
// Merges Knowledge Notes (KNs), Guild Guides, Field Notes, Assays & Q&A, and Hall Discussions
// under one pull-based Hearth hub using collision-free /blog/* paths.
import { escapeHTML as e, excerpt, extractHeadings, markdown, readingTime, slugify } from './core.mjs';
import { ipRightsObject } from './ip-guard.mjs';
import { ascensionBarSvg, rarityLegendStrip, recordFlowSvg, resolvePostRarity, seasonHeatBar, telemetryStrip } from './visuals.mjs';

export const link = p => `/blog/${p.id}/${p.slug || slugify(p.title)}`;

const brand = () =>
  `<a class="brand" href="https://buildguild.gg/" aria-label="BuildGuild home">` +
  `<img class="crest-night" src="/blog/assets/brand/bg-crest.svg" alt="" width="27" height="30">` +
  `<img class="crest-day" src="/blog/assets/brand/crest/bg-crest-light.svg" alt="" width="27" height="30">` +
  `<span>BuildGuild</span></a>`;

const CHRONICLE_KEYS = [
  ['Draw a dispatch', 'D'],
  ['Next card or reply', 'J'],
  ['Previous card or reply', 'K'],
  ['Open focused card', 'Enter'],
  ['Focus search', '/'],
  ['New post', 'N'],
];

const SITE_KEYS = [['Switch night and day', 'T'], ['This list', '?'], ['Close it', 'Esc']];

function keysDialog(keys = CHRONICLE_KEYS) {
  return `<dialog class="keys" id="keys" aria-labelledby="keys-title"><div class="keys-body"><h2 class="keys-title" id="keys-title">Keyboard</h2><dl>${[...keys, ...SITE_KEYS].map(([what, key]) => `<div><dt>${e(what)}</dt><dd><kbd>${e(key)}</kbd></dd></div>`).join('')}</dl><label class="check keys-switch"><input type="checkbox" data-keys-enabled checked> Single-key shortcuts on. Switch them off if they get in the way of a screen reader or voice control.</label><div class="keys-foot"><span class="muted">Esc closes this list.</span><button type="button" class="btn btn-ghost btn-sm" data-keys-close autofocus>Close</button></div></div></dialog>`;
}

function agentModalDialog(origin) {
  return `<dialog class="agent-modal" id="agent-modal" data-origin="${e(origin)}" aria-labelledby="agent-modal-title">` +
    `<div class="agent-modal-body">` +
    `<div class="agent-modal-head">` +
    `<div><p class="eyebrow"><span class="rune r-smith chronicle-rune" aria-hidden="true"></span>BUILDGUILD · HEARTH COMPANION</p><h2 id="agent-modal-title">Connect your Agent (Claude Code &amp; Codex)</h2></div>` +
    `<button type="button" class="btn btn-ghost btn-sm" data-agent-close aria-label="Close dialog">✕</button>` +
    `</div>` +
    `<div class="agent-tabs" role="tablist" aria-label="Agent companion actions">` +
    `<button type="button" class="agent-tab is-active" role="tab" aria-selected="true" data-agent-tab="install">1. Install Plugin</button>` +
    `<button type="button" class="agent-tab" role="tab" aria-selected="false" data-agent-tab="apply">2. Apply Knowledge (hearth-apply)</button>` +
    `<button type="button" class="agent-tab" role="tab" aria-selected="false" data-agent-tab="capture">3. Capture Context (hearth-capture)</button>` +
    `</div>` +
    `<div id="agent-modal-panel" class="agent-modal-panel"></div>` +
    `<div class="agent-modal-foot"><span class="muted">Personal IP first: drafts default to All-Rights-Reserved and agents can never auto-publish.</span><button type="button" class="btn btn-ghost btn-sm" data-agent-close>Close</button></div>` +
    `</div></dialog>`;
}

const SITE = {
  name: 'BuildGuild',
  tagline: 'Agent builds, ranked by evidence.',
  oath: 'Votes surface useful notes; Build tiers move only on accepted trial evidence.',
  description: 'The Hearth: measured knowledge notes (KNs), guild guides, field notes, season notes, questions, and build discussions grounded in BuildGuild records.',
  community: 'https://github.com/Guild-Build/Guild/discussions',
  company: 'https://www.guildbuild.ca',
};

export function kindMeta(p) {
  const tags = p?.tags || [];
  if (p?.source_kind === 'kn') {
    return { label: 'Knowledge Note', rune: 'r-book', lane: 'kn' };
  }
  if (p?.source_kind === 'guide') {
    return { label: 'Guild Guide', rune: 'r-flamekeeper', lane: 'guide' };
  }
  if (p?.kind === 'article' && tags.includes('season-notes')) {
    return { label: 'Season Note', rune: 'r-spark', lane: 'season' };
  }
  if (p?.kind === 'article') return { label: 'Field Note', rune: 'r-spark', lane: 'field' };
  if (p?.kind === 'question') return { label: 'Assay & Question', rune: 'r-lens', lane: 'assay' };
  if (p?.kind === 'answer') return { label: 'Answer', rune: 'r-anvil', lane: 'grounded' };
  return { label: 'Hall Discussion', rune: 'r-party', lane: 'hall' };
}

function sourceBadge(p) {
  if (!p?.source_id) return '';
  if (p.source_kind === 'kn') {
    return `<span class="kn-id">${e(p.source_id)}</span>`;
  }
  return '';
}

function claimBadge(p, resolvedCount) {
  if (p?.source_kind === 'kn') {
    const stage = p.source_stage || 'Measured';
    return `<span class="chip chip-kn">${e(stage)} KN</span>${resolvedCount > 0 ? `<span class="chip chip-measured">Cites ${resolvedCount}</span>` : ''}`;
  }
  if (p?.source_kind === 'guide') {
    const stage = p.source_stage || 'Canon';
    return `<span class="chip chip-guide">${e(stage)} Guide</span>`;
  }
  if (resolvedCount > 0) {
    return `<span class="chip chip-measured">Cites ${resolvedCount} ${resolvedCount === 1 ? 'record' : 'records'}</span>`;
  }
  if (p.kind === 'article' || p.kind === 'discussion') {
    return '<span class="chip chip-hypothesis">Field hypothesis</span>';
  }
  return '';
}

function recordRune(type) {
  if (type === 'build') return 'r-anvil';
  if (type === 'trial') return 'r-assayer';
  if (type === 'module') return 'r-smith';
  return 'r-flamekeeper';
}

function siteFooter(season = null) {
  return `<footer class="site-footer">
  <div class="wrap footer-grid">
    <div>${brand()}<p>By night, the forge is open to all.</p><p class="muted">${e(SITE.tagline)} No pay-to-rank.</p>${season ? `<p class="footer-season"><a href="https://buildguild.gg/seasons/">${e(season.name)}</a> · ${e(season.start)} to ${e(season.end)}</p>` : ''}</div>
    <div><strong>Guild</strong><a href="/blog">The Hearth · Knowledge</a><a href="https://buildguild.gg/guides/">Guide Archive</a><a href="https://buildguild.gg/builds/">The Forge · Builds</a><a href="https://buildguild.gg/modules/">Modules</a><a href="https://buildguild.gg/planner/">Planner</a><a href="https://buildguild.gg/downloads/">Downloads</a><a href="https://buildguild.gg/trials/">Proving Grounds · Trials</a><a href="https://buildguild.gg/tiers/">Tier list</a><a href="https://buildguild.gg/seasons/">Seasons</a><a href="https://buildguild.gg/parties">Raid Finder · Parties</a><a href="https://buildguild.gg/members/">Members</a></div>
    <div><strong>Take part</strong><a href="/blog">The Hearth · Draw &amp; Discuss</a><a href="/blog/feed.xml">Hearth Atom Feed</a><a href="/blog/llms.txt">Hearth llms.txt</a><a href="https://buildguild.gg/submit/">Submit a build</a><a href="https://buildguild.gg/join/">Join the guild</a><a href="${SITE.community}" rel="noopener">Discussions</a><a href="https://buildguild.gg/llms.txt">llms.txt</a><a href="https://buildguild.gg/pricing/">Plans</a></div>
    <div><strong>Rules of the hall</strong><a href="https://buildguild.gg/oaths/">The guild's oaths</a><a href="https://buildguild.gg/code-of-conduct/">Code of conduct</a><a href="https://buildguild.gg/about/">About</a><a href="https://buildguild.gg/privacy/">Privacy</a><a href="https://buildguild.gg/terms/">Terms</a></div>
    <div><strong>Need it done by day?</strong><span>GuildBuild takes professional contracts.</span><a class="gb" href="${SITE.company}" rel="noopener">guildbuild.ca</a></div>
  </div>
  <div class="wrap legal">© <span data-year>2026</span> BuildGuild, by GuildBuild Inc. · Toronto, Ontario · Builds and guides are Apache-2.0 unless a page says otherwise. · The ? button lists the keyboard shortcuts.</div>
</footer>`;
}

function serializeJsonLd(items) {
  if (!items || !items.length) return '';
  return items.map(obj => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`).join('');
}

export function page(title, content, mode, meta = {}) {
  const origin = meta.origin || 'https://buildguild.gg';
  const canonical = meta.path ? origin + meta.path : origin + '/blog';
  const description = meta.description || SITE.description;
  const ogType = meta.ogType || 'website';
  const season = meta.season || null;
  const articleMeta = ogType === 'article'
    ? `${meta.publishedTime ? `<meta property="article:published_time" content="${e(meta.publishedTime)}">` : ''}` +
      `${meta.modifiedTime ? `<meta property="article:modified_time" content="${e(meta.modifiedTime)}">` : ''}` +
      `${(meta.tags || []).map(t => `<meta property="article:tag" content="${e(t)}">`).join('')}`
    : '';
  const progressBar = meta.reading ? '<div class="read-progress" id="read-progress" aria-hidden="true"><div class="read-progress-fill"></div></div>' : '';

  return `<!doctype html><html lang="en-CA" class="community-page"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(title)} · BuildGuild</title><meta name="description" content="${e(description)}"><link rel="canonical" href="${e(canonical)}">${meta.noindex ? '<meta name="robots" content="noindex">' : ''}<meta name="theme-color" content="#0E0B09"><meta property="og:type" content="${e(ogType)}"><meta property="og:site_name" content="${SITE.name}"><meta property="og:title" content="${e(title)} · BuildGuild"><meta property="og:description" content="${e(description)}"><meta property="og:url" content="${e(canonical)}">${articleMeta}<meta name="twitter:card" content="summary"><link rel="alternate" type="application/atom+xml" title="BuildGuild · The Hearth (Atom)" href="/blog/feed.xml"><link rel="alternate" type="application/rss+xml" title="BuildGuild · The Hearth (RSS)" href="/blog/rss.xml"><link rel="alternate" type="application/feed+json" title="BuildGuild · The Hearth (JSON Feed)" href="/blog/feed.json"><script src="/blog/assets/js/theme.js"></script><link rel="preload" href="/blog/assets/fonts/archivo-latin.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/blog/assets/css/site.css"><link rel="stylesheet" href="/blog/assets/style.css">${serializeJsonLd(meta.jsonld)}<script src="/blog/assets/js/site-controls.js" defer></script><script src="/blog/assets/account-header.js" defer></script><script type="module" src="/blog/assets/app.mjs"></script></head><body class="community"><a class="skip" href="#main">Skip to content</a>
<header class="site-header"><div class="wrap community-header">${brand()}<button type="button" class="btn btn-ghost btn-sm nav-toggle" aria-expanded="false" aria-controls="site-menu">Menu</button><div class="site-menu" id="site-menu"><nav class="nav" aria-label="Main"><a href="/blog" aria-current="page">The Hearth <span>Knowledge</span></a><a href="https://buildguild.gg/builds/">The Forge <span>Builds</span></a><a href="https://buildguild.gg/trials/">Proving Grounds <span>Trials</span></a><a href="https://buildguild.gg/parties">Raid Finder <span>Parties</span></a><a href="https://buildguild.gg/downloads/">Downloads</a><a href="https://buildguild.gg/pricing/">Plans</a></nav><div class="header-tools"><div class="theme-switch" role="group" aria-label="Theme"><button type="button" data-theme-set="night" aria-pressed="true">Night</button><button type="button" data-theme-set="day" aria-pressed="false">Day</button></div><button type="button" class="btn btn-ghost btn-sm btn-key" data-keys-open aria-haspopup="dialog" aria-label="Keyboard shortcuts" title="Keyboard shortcuts">?</button></div></div></div><nav class="wrap account" id="account" aria-label="Your community account"><a href="/blog/auth/login">Sign in with GitHub</a></nav>${progressBar}</header>
<div class="wrap community-shell">${mode === 'demo' ? '<aside class="demo"><span><strong>LOCAL DEMO</strong> · Synthetic accounts and content; not the live site.</span><label class="field">Try a role<select id="actor"><option value="">Choose…</option><option value="river">River · member</option><option value="moss">Moss · member</option><option value="editor">Ellis · editor</option><option value="moderator">Morgan · moderator</option><option value="admin">Alex · admin</option></select></label></aside>' : ''}<div id="status" role="status" aria-live="polite"></div><main id="main" class="community-main">${content}</main></div>${siteFooter(season)}${keysDialog(meta.keys || CHRONICLE_KEYS)}${agentModalDialog(origin)}</body></html>`;
}

export function card(p, catalog = null, { featured = false, index = 0 } = {}) {
  const rt = readingTime(p.body);
  const km = kindMeta(p);
  const rr = resolvePostRarity(p);
  const resolved = catalog ? catalog.resolvePostRefs(p) : [];
  const displayRefs = resolved.length ? resolved.map(r => r.ref) : (p.refs || []);
  const shownRefs = displayRefs.slice(0, featured ? 4 : 2);
  const moreRefs = displayRefs.length - shownRefs.length;
  const shownTags = (p.tags || []).slice(0, 3);
  const ansNote = p.kind === 'question' ? ` · ${p.answers_count ?? 0} ans` : '';
  const refRow = shownRefs.length
    ? `<div class="ref-row">${shownRefs.map(r => `<a class="ref-chip ref-${e(r.split(':')[0])}" href="/blog?ref=${encodeURIComponent(r)}">${e(r)}</a>`).join('')}${moreRefs > 0 ? `<span class="ref-more">+${moreRefs}</span>` : ''}</div>`
    : '';
  const stagger = `s${Math.min(11, Math.max(0, index))}`;

  const summaryText = p.source_digest || excerpt(p.body, featured ? 200 : 135);
  return `<article class="card lane-${e(km.lane)} rar-${e(rr.rarity)}${featured ? ' card-featured' : ''} ${stagger}" tabindex="0">` +
    `<div class="card-head"><div class="eyebrow lane-eyebrow"><span class="rune ${e(km.rune)} chronicle-rune" aria-hidden="true"></span>${sourceBadge(p)}${e(km.label)}${featured ? ' · FEATURED' : p.pinned ? ' · PINNED' : ''}${p.locked ? ' · LOCKED' : ''}</div><div class="card-badges"><span class="rarity-pill rar-${e(rr.rarity)}">${e(rr.rarity_label)}</span>${p.collected ? '<span class="chip-collected">Collected</span>' : ''}${claimBadge(p, displayRefs.length)}</div></div>` +
    `<h2><a href="${link(p)}">${e(p.title)}</a></h2>` +
    `<p class="card-excerpt">${e(summaryText)}</p>` +
    refRow +
    `<div class="card-foot"><div class="card-foot-left">${ascensionBarSvg(p, { compact: true })}<span class="meta num"><a href="/blog/member/${p.author}">${e(p.name)}</a> · ${e(new Date(p.created).toISOString().slice(5, 10))} · ${e(rt.minutes + 'm')} · ↑ ${p.score}${ansNote} · ${p.replies} ${p.replies === 1 ? 'reply' : 'replies'}</span></div>` +
    `<div class="tags">${shownTags.map(t => `<a href="/blog?tag=${encodeURIComponent(t)}">#${e(t)}</a>`).join('')}</div></div>` +
    `</article>`;
}

function forgeDrawStage(stats, user, { compact = false } = {}) {
  const total = Math.max(0, Number(stats?.total) || 0);
  const pools = [
    ['all', 'All Hearth'],
    ['kn', 'Knowledge (KN)'],
    ['guides', 'Guides'],
    ['notes', 'Field Notes'],
    ['assay', 'Assays & Q&A'],
    ['hall', 'Discussions'],
    ['grounded', 'Grounded'],
  ];
  return `<section class="draw-stage${compact ? ' is-compact' : ''}" id="draw-stage" aria-label="Hearth Draw">` +
    `<div class="draw-stage-head">` +
    `<div class="draw-copy">` +
    `<div class="eyebrow draw-eyebrow"><span class="rune r-flamekeeper chronicle-rune" aria-hidden="true"></span>HEARTH DRAW · KNOWLEDGE &amp; FIELD PULL</div>` +
    `<h2>Pull a card from the Hearth.</h2>` +
    `<p class="draw-sub">Skip the feed scroll — draw a measured KN, guild guide, field note, or Q&amp;A weighted by rarity. Useful votes, bookmarks, and replies collect cards into your Vault and level them up over time.</p>` +
    `</div>` +
    `<div class="draw-controls">` +
    `<div class="draw-pools" role="group" aria-label="Draw pool">${pools.map(([k, lbl], i) => `<button type="button" class="pool-pill${i === 0 ? ' is-active' : ''}" data-draw-pool="${k}" aria-pressed="${i === 0 ? 'true' : 'false'}">${e(lbl)}</button>`).join('')}</div>` +
    `<div class="draw-actions">` +
    `<button type="button" class="btn btn-primary btn-draw" id="draw-one" data-draw-count="1">Draw 1 Card <kbd>D</kbd></button>` +
    `<button type="button" class="btn btn-ghost btn-pack" id="draw-pack" data-draw-count="3">Open 3-Card Pack</button>` +
    `${user ? '<a class="btn btn-ghost" href="/blog/collection">My Collection</a>' : ''}` +
    `</div>` +
    `</div>` +
    `</div>` +
    `<div class="draw-tray" id="draw-tray" aria-live="polite">` +
    `<button type="button" class="deck-card" id="draw-deck-trigger" aria-label="Pull a random Hearth knowledge card">` +
    `<span class="deck-crest" aria-hidden="true"><img class="crest-night" src="/blog/assets/brand/bg-crest.svg" alt="" width="36" height="40"><img class="crest-day" src="/blog/assets/brand/crest/bg-crest-light.svg" alt="" width="36" height="40"></span>` +
    `<span class="eyebrow">BUILDGUILD · THE HEARTH</span>` +
    `<strong>Tap to pull from ${total} ${total === 1 ? 'card' : 'cards'}</strong>` +
    `<span class="deck-hint">KNs, Guides, Field Notes &amp; Q&amp;A · Common → Mythic</span>` +
    `<span class="deck-pips" aria-hidden="true"><i class="pip-rar rar-common"></i><i class="pip-rar rar-rare"></i><i class="pip-rar rar-epic"></i><i class="pip-rar rar-legendary"></i><i class="pip-rar rar-mythic"></i></span>` +
    `</button>` +
    `</div>` +
    `<div class="draw-stage-foot">${rarityLegendStrip(stats?.by_rarity)}<a class="draw-browse-link" href="#browse-hearth">Browse the Hearth ↓</a></div>` +
    `</section>`;
}

export function feedHTML(posts, args = {}, heading = true, opts = {}) {
  const off = Math.max(0, Number(args.offset) || 0);
  const params = new URLSearchParams(args);
  params.set('offset', String(off + 20));
  const next = params.toString();
  params.set('offset', String(Math.max(0, off - 20)));
  const prev = params.toString();
  const activeTag = (args.tag || '').trim().toLowerCase();
  const activeRef = (args.ref || '').trim().toLowerCase();
  const activeSource = (args.source || '').trim().toLowerCase();
  const onlyCited = args.cited === '1' || args.cited === 'true';
  const popularTags = (opts.tags || []).slice(0, 8);
  const user = opts.user || null;
  const catalog = opts.catalog || null;
  const stats = opts.stats || {
    total: posts.length,
    kn: posts.filter(p => p.source_kind === 'kn').length,
    guides: posts.filter(p => p.source_kind === 'guide').length,
    community_notes: posts.filter(p => p.kind === 'article' && (p.source_kind || 'community') === 'community').length,
    season_notes: posts.filter(p => p.kind === 'article' && (p.source_kind || 'community') === 'community' && (p.tags || []).includes('season-notes')).length,
    field_notes: posts.filter(p => p.kind === 'article' && (p.source_kind || 'community') === 'community' && !(p.tags || []).includes('season-notes')).length,
    questions: posts.filter(p => p.kind === 'question').length,
    discussions: posts.filter(p => p.kind === 'discussion').length,
    grounded: posts.filter(p => (p.refs || []).length > 0 || p.source_kind === 'kn' || p.source_kind === 'guide').length,
  };
  const season = catalog?.activeSeason || null;
  const activeTagInfo = activeTag ? popularTags.find(t => t.tag === activeTag) : null;
  const resolvedFilterRef = activeRef && catalog ? catalog.resolveRef(activeRef) : null;
  const followingChecked = args.following === '1' || args.following === 'true';
  const isUnfilteredFirstPage = off === 0 && !args.q && !args.kind && !activeSource && !activeTag && !activeRef && !onlyCited && !followingChecked;
  const communityNotesCount = stats.community_notes ?? ((stats.season_notes ?? 0) + (stats.field_notes ?? 0));

  const hallTiles = [
    { lane: 'kn', rune: 'r-book', title: 'Knowledge (KN)', cue: 'Measured fleet research', count: stats.kn ?? 0, active: activeSource === 'kn', href: activeSource === 'kn' ? '/blog' : '/blog?source=kn' },
    { lane: 'guide', rune: 'r-flamekeeper', title: 'Guild Guides', cue: 'How the guild works', count: stats.guides ?? 0, active: activeSource === 'guide', href: activeSource === 'guide' ? '/blog' : '/blog?source=guide' },
    { lane: 'field', rune: 'r-spark', title: 'Field & Season Notes', cue: 'Measured runs & shifts', count: communityNotesCount, active: args.kind === 'article' && activeSource === 'community', href: args.kind === 'article' && activeSource === 'community' ? '/blog' : '/blog?kind=article&source=community' },
    { lane: 'assay', rune: 'r-lens', title: 'Assays & Q&A', cue: 'Debug & reproduce', count: stats.questions ?? 0, active: args.kind === 'question', href: args.kind === 'question' ? '/blog' : '/blog?kind=question' },
    { lane: 'hall', rune: 'r-party', title: 'Discussions', cue: 'Design tradeoffs', count: stats.discussions ?? 0, active: args.kind === 'discussion', href: args.kind === 'discussion' ? '/blog' : '/blog?kind=discussion' },
  ];

  const hallBoard = `<nav class="hall-board hall-board-5" aria-label="Hearth lanes">${hallTiles.map((t, idx) =>
    `<a class="hall-tile lane-${t.lane}${t.active ? ' is-active' : ''} s${idx}" href="${t.href}"${t.active ? ' aria-current="page"' : ''}>` +
    `<div class="hall-top"><span class="rune ${t.rune} hall-rune" aria-hidden="true"></span><span class="hall-count num">${t.count}</span></div>` +
    `<strong>${e(t.title)}</strong><span>${e(t.cue)}</span></a>`
  ).join('')}</nav>`;

  const refBanner = activeRef
    ? `<div class="tag-banner lane-grounded"><span>Entries citing <strong>${e(resolvedFilterRef ? `${resolvedFilterRef.name} (${activeRef})` : activeRef)}</strong></span>${resolvedFilterRef ? `<a href="${e(resolvedFilterRef.url)}">Open record →</a>` : ''}<a href="/blog">Clear</a></div>`
    : '';

  const tagBanner = activeTag
    ? `<div class="tag-banner"><span>Topic <strong>#${e(activeTag)}</strong></span>${user ? `<button type="button" class="btn btn-ghost btn-sm" data-action="follow_tag" data-tag="${e(activeTag)}" data-enabled="${!activeTagInfo?.following}">${activeTagInfo?.following ? 'Unfollow tag' : 'Follow tag'}</button>` : ''}<a href="/blog">Clear</a></div>`
    : '';

  const tagBar = popularTags.length
    ? `<nav class="tag-strip" aria-label="Topics"><span class="eyebrow">Topics</span>${popularTags.map(t => `<a class="tag-pill${t.tag === activeTag ? ' active' : ''}" href="/blog?tag=${encodeURIComponent(t.tag)}">#${e(t.tag)} <span class="num">${t.count}</span></a>`).join('')}</nav>`
    : '';

  const moreActive = Boolean(activeTag || followingChecked || onlyCited);

  const feedCards = posts.length
    ? posts.map((p, i) => card(p, catalog, { featured: isUnfilteredFirstPage && i === 0 && Boolean(p.pinned), index: i })).join('')
    : '<p class="empty">Nothing matches this view. Clear filters or start a measured note.</p>';

  const utilityStrip = `<aside class="chronicle-utility"><span>${e(SITE.oath)}</span><span class="feed-links"><a href="/blog/feed.xml">Atom</a> · <a href="/blog/rss.xml">RSS</a> · <a href="/blog/feed.json">JSON</a> · <a href="/blog/llms.txt">llms.txt</a></span></aside>`;

  const agentDock = `<section class="agent-dock" id="agent-dock" aria-label="Agent companion plugin">` +
    `<div class="agent-dock-copy">` +
    `<span class="eyebrow agent-dock-eyebrow"><span class="rune r-smith chronicle-rune" aria-hidden="true"></span>AGENT READY · CLAUDE CODE &amp; CODEX</span>` +
    `<p>Install <strong>hearth-companion</strong> to capture session work as IP-protected private drafts (<code>hearth-capture</code>) or try any KN/post in your repo (<code>hearth-apply</code>).</p>` +
    `</div>` +
    `<div class="agent-dock-actions">` +
    `<button type="button" class="btn btn-primary btn-sm" data-agent-modal="install">Install Plugin</button>` +
    `<button type="button" class="btn btn-ghost btn-sm" data-agent-modal="apply">Use hearth-apply</button>` +
    `<button type="button" class="btn btn-ghost btn-sm" data-agent-modal="capture">Use hearth-capture</button>` +
    `</div>` +
    `</section>`;

  return `${heading ? `<section class="community-heading"><div class="heading-left"><h1 class="h2">The Hearth</h1>${seasonHeatBar(season)}</div><a class="btn btn-primary new-post" href="/blog/new">New post</a></section>${agentDock}${forgeDrawStage(stats, user, { compact: !isUnfilteredFirstPage })}<div class="browse-divider" id="browse-hearth"><span class="eyebrow">Browse the Hearth</span><span class="meta">Explore Knowledge Notes (KNs), Guild Guides, Field Notes, Q&amp;A, and Discussions</span></div>${hallBoard}${telemetryStrip(stats, { activeCited: onlyCited })}<form class="filters filters-slim" method="get" action="/blog"><label class="field search-field"><span class="sr">Search</span><input name="q" type="search" maxlength="200" value="${e(args.q || '')}" placeholder="Search KN-01, compaction, hooks, builds, or trials… (press /)"></label><label class="field sort-field"><span class="sr">Order</span><select name="sort"><option value="latest">Latest</option><option value="top" ${args.sort === 'top' ? 'selected' : ''}>Top (Forge Power)</option></select></label>${args.kind ? `<input type="hidden" name="kind" value="${e(args.kind)}">` : ''}${activeSource ? `<input type="hidden" name="source" value="${e(activeSource)}">` : ''}${activeRef ? `<input type="hidden" name="ref" value="${e(activeRef)}">` : ''}<details class="more-filters"${moreActive ? ' open' : ''}><summary>Filters${moreActive ? ' ●' : ''}</summary><div class="more-filters-body"><label class="field">Tag<input name="tag" maxlength="30" value="${e(args.tag || '')}" placeholder="e.g. hooks"></label><label class="field field-check"><input type="checkbox" name="cited" value="1" ${onlyCited ? 'checked' : ''}> Grounded &amp; KNs only</label>${user ? `<label class="field field-check"><input type="checkbox" name="following" value="1" ${followingChecked ? 'checked' : ''}> Following</label>` : ''}</div></details><button class="btn btn-ghost">Go</button></form>${refBanner}${tagBanner}${tagBar}` : ''}<div class="feed${heading ? ' feed-grid' : ''}">${feedCards}</div>${heading ? `<nav class="pagination" aria-label="Feed pages">${off ? `<a href="/blog?${e(prev)}">← Previous</a>` : ''}${posts.length === 20 ? `<a href="/blog?${e(next)}">Next →</a>` : ''}</nav>${utilityStrip}` : ''}`;
}

function recordCardsHTML(resolvedRefs) {
  if (!resolvedRefs.length) return '';
  return `<section class="record-ledger" aria-label="Referenced BuildGuild records"><div class="eyebrow">Referenced BuildGuild records</div>${recordFlowSvg(resolvedRefs)}<div class="record-grid">${resolvedRefs.map((r, i) => {
    const sub = r.type === 'build'
      ? `${r.kind} build${r.version ? ' · v' + r.version : ''}${r.category ? ' · ' + r.category : ''}`
      : r.type === 'trial'
        ? `trial${r.version ? ' · v' + r.version : ''} · ${r.casesCount} cases${r.ranked ? ' · Ranked' : ''}`
        : r.type === 'module'
          ? `${r.moduleType} module · ${r.status}`
          : `${r.start} to ${r.end}`;
    const links = [
      `<a href="${e(r.url)}">Open record →</a>`,
      ...(r.plannerUrl ? [`<a href="${e(r.plannerUrl)}">Fork in Planner</a>`] : []),
      `<a href="/blog?ref=${encodeURIComponent(r.ref)}">Related notes</a>`,
    ].join(' · ');
    return `<article class="record-card rec-${e(r.type)} s${i}"><div class="eyebrow"><span class="rune ${e(recordRune(r.type))} chronicle-rune" aria-hidden="true"></span>${e(r.ref)}</div><h3><a href="${e(r.url)}">${e(r.name)}</a></h3><p class="meta">${e(sub)}</p>${r.summary ? `<p>${e(excerpt(r.summary, 115))}</p>` : ''}<p class="record-links">${links}</p></article>`;
  }).join('')}</div></section>`;
}

function equipStripHTML(resolvedRefs, catalog) {
  if (!catalog || !resolvedRefs.length) return '';
  const cmds = catalog.equipCommands(resolvedRefs);
  if (!cmds) return '';
  return `<section class="equip-strip" aria-label="Equip and verify"><div class="eyebrow">Equip &amp; Verify</div><p class="muted">Install the cited build or run the cited trial locally — tiers move only on reproduced evidence.</p><pre><code class="language-sh">${e(cmds)}</code></pre></section>`;
}

function citeBoxHTML(p, origin) {
  if (p.parent_id) return '';
  const url = origin + link(p);
  const rights = ipRightsObject(p);
  const dateStr = new Date(p.created).toISOString().slice(0, 10);
  const idPart = p.source_id ? `${p.source_id}, ` : '';
  const plain = `${p.name} (${dateStr}). "${p.title}" (${idPart}v${p.version}, ${rights.license}). BuildGuild · The Hearth. ${url}`;
  const md = `[${p.title}](${url}) — ${p.name}, BuildGuild · The Hearth (${idPart}${dateStr}, v${p.version}, ${rights.license})`;

  return `<details class="cite-box"><summary>Cite this entry</summary><div class="cite-grid"><div><span class="eyebrow">Plain text</span><pre><code>${e(plain)}</code></pre></div><div><span class="eyebrow">Markdown</span><pre><code>${e(md)}</code></pre></div></div></details>`;
}

function actions(p, user, target = 'post') {
  const canAuthorEdit = user && user.id === p.author && !p.source_id;
  return `<div class="actions"><span class="num">${p.score} useful</span>${user ? `<button class="btn btn-ghost btn-vote" data-action="vote" data-id="${p.id}" data-target="${target}" data-value="${p.own_vote === 1 ? 0 : 1}" aria-pressed="${p.own_vote === 1}">↑ Useful</button><button class="btn btn-ghost" data-action="vote" data-id="${p.id}" data-target="${target}" data-value="${p.own_vote === -1 ? 0 : -1}" aria-pressed="${p.own_vote === -1}">↓</button>${target === 'post' ? `<button class="btn btn-ghost" data-action="save" data-id="${p.id}" data-enabled="${!p.saved}">${p.saved ? 'Collected · Unsave' : 'Collect &amp; Save'}</button><button class="btn btn-ghost" data-action="watch" data-id="${p.id}" data-enabled="${!p.watching}">${p.watching ? 'Unwatch' : 'Watch replies'}</button><button class="btn btn-ghost" data-action="report" data-id="${p.id}">Report</button>${canAuthorEdit ? `<button class="btn btn-ghost" data-action="edit-post" data-id="${p.id}">Edit</button><button class="btn btn-ghost" data-action="history" data-id="${p.id}">Publication history</button><button class="btn btn-ghost" data-action="withdraw" data-id="${p.id}">Withdraw</button>` : ''}` : `<button class="btn btn-ghost" data-action="reply-to" data-id="${p.id}">Reply</button>${user.id === p.author ? `<button class="btn btn-ghost" data-action="comment_edit" data-id="${p.id}" data-version="${p.version}">Edit reply</button><button class="btn btn-ghost" data-action="comment_withdraw" data-id="${p.id}" data-version="${p.version}">Withdraw reply</button>` : ''}`}` : '<a href="/blog/auth/login">Sign in to participate</a>'}</div>`;
}

export function threadHTML(t, user, { catalog = null, origin = 'https://buildguild.gg' } = {}) {
  const p = t.post;
  const km = kindMeta(p);
  const rr = resolvePostRarity(p);
  const rights = ipRightsObject(p);
  const rt = readingTime(p.body);
  const resolvedRefs = catalog ? catalog.resolvePostRefs(p) : [];
  const headings = p.kind === 'article' ? extractHeadings(p.body) : [];
  const toc = headings.length >= 2
    ? `<nav class="toc" aria-label="On this page"><strong class="eyebrow">On this page</strong><ul>${headings.map(h => `<li class="toc-l${h.level}"><a href="#${e(h.id)}">${e(h.text)}</a></li>`).join('')}</ul></nav>`
    : '';
  const dateStr = new Date(p.created).toISOString().slice(0, 10);
  const digestBlock = p.source_digest
    ? `<p class="kn-digest">${e(p.source_digest)}</p>`
    : '';
  const sourceCell = p.source_id
    ? `<div><dt>Catalogue</dt><dd class="num">${p.source_url ? `<a href="${e(p.source_url)}" rel="noopener">${e(p.source_id)}</a>` : e(p.source_id)}${p.source_stage ? ` · ${e(p.source_stage)}` : ''}${p.source_version > 1 ? ` · v${p.source_version}` : ''}</dd></div>`
    : '';
  const syncNote = p.source_id
    ? '<p class="oath-line">Git-synced from BuildGuild Knowledge Catalogue — reply below with reproductions, counter-evidence, or follow-up questions.</p>'
    : '';
  const ipBadge = `<span class="badge-ip" title="${e(rights.policy)}">© ${e(rights.copyright_holder)} · ${e(rights.license)}</span>${rights.ai_assisted ? '<span class="badge-ai">Agent-assisted</span>' : ''}`;
  const refKey = p.source_id || String(p.id);
  const mdPath = link(p) + '.md';
  const postAgentBar = `<section class="post-agent-bar" aria-label="Use with your coding agent">` +
    `<div class="post-agent-copy"><span class="eyebrow agent-dock-eyebrow"><span class="rune r-smith chronicle-rune" aria-hidden="true"></span>USE WITH YOUR AGENT</span><span>Try <strong>${e(refKey)}</strong> in Claude Code or Codex, or capture your own results back to the Hearth.</span></div>` +
    `<div class="post-agent-actions">` +
    `<button type="button" class="btn btn-primary btn-sm" data-agent-modal="apply" data-agent-ref="${e(refKey)}" data-agent-title="${e(p.title)}" data-agent-md="${e(origin + mdPath)}" data-agent-license="${e(rights.license)}" data-agent-holder="${e(rights.copyright_holder)}">Apply with Agent</button>` +
    `<button type="button" class="btn btn-ghost btn-sm" data-agent-modal="install">Install Plugin</button>` +
    `<button type="button" class="btn btn-ghost btn-sm" data-copy-md="${e(mdPath)}">Copy .md</button>` +
    `<a class="btn btn-ghost btn-sm" href="${e(mdPath)}">Raw .md</a>` +
    `<a class="btn btn-ghost btn-sm" href="/blog/api/agent/posts/${encodeURIComponent(refKey)}">JSON</a>` +
    `</div></section>`;

  return `<article class="reading lane-${e(km.lane)} rar-${e(rr.rarity)}"><a href="/blog">← The Hearth</a><div class="card-head"><p class="eyebrow lane-eyebrow"><span class="rune ${e(km.rune)} chronicle-rune" aria-hidden="true"></span>${sourceBadge(p)}${e(km.label)}${p.pinned ? ' / PINNED' : ''}${p.locked ? ' / LOCKED' : ''}</p><div class="card-badges"><span class="rarity-pill rar-${e(rr.rarity)}">${e(rr.rarity_label)}</span>${p.collected ? '<span class="chip-collected">In your Collection</span>' : ''}${claimBadge(p, resolvedRefs.length || (p.refs || []).length)}</div></div><h1>${e(p.title)}</h1>${digestBlock}${postAgentBar}<dl class="reading-ledger"><div><dt>Author</dt><dd><a href="/blog/member/${p.author}">${e(p.name)}</a></dd></div>${sourceCell}<div><dt>Personal IP &amp; License</dt><dd>${ipBadge}</dd></div><div><dt>Published</dt><dd class="num">${e(dateStr)}</dd></div><div><dt>Reading</dt><dd class="num">${e(rt.label)}</dd></div><div><dt>Views</dt><dd class="num">${Number(p.views) || 0}</dd></div><div><dt>Rarity · Forge Power</dt><dd>${ascensionBarSvg(p)}</dd></div><div><dt>Records</dt><dd>${resolvedRefs.length ? `${resolvedRefs.length} linked` : (p.source_kind === 'kn' || p.source_kind === 'guide' ? 'Measured Hearth entry' : 'Field hypothesis')}</dd></div></dl>${toc}<div class="prose">${markdown(p.body)}</div>${recordCardsHTML(resolvedRefs)}${equipStripHTML(resolvedRefs, catalog)}<div class="tags">${(p.tags || []).map(x => `<a href="/blog?tag=${encodeURIComponent(x)}">#${e(x)}</a>`).join('')}</div>${actions(p, user)}${syncNote}<p class="oath-line">${e(SITE.oath)} Forge Power (${rr.forge_power} FP): Useful ×3 · Bookmarks ×4 · Replies ×2 · Answers ×4 · Grounded/Measured +4 · Accepted +3 · Views (capped log₂).</p>${citeBoxHTML(p, origin)}${p.kind === 'question' ? `<section><h2>Answers</h2>${t.answers.map(a => `<article class="answer${p.accepted_id === a.id ? ' answer-accepted' : ''}" tabindex="0" id="answer-${a.id}"><p class="eyebrow"><span class="rune r-anvil chronicle-rune" aria-hidden="true"></span>${p.accepted_id === a.id ? 'ACCEPTED ANSWER' : 'ANSWER'}${a.pinned ? ' / PINNED' : ''}</p><h3><a href="${link(a)}">${e(a.title)}</a></h3><div class="prose">${markdown(a.body)}</div><a href="/blog/member/${a.author}">${e(a.name)}</a>${actions(a, user)}${user?.id === p.author ? `<button class="btn btn-ghost" data-action="accept" data-id="${p.id}" data-answer="${p.accepted_id === a.id ? '' : a.id}">${p.accepted_id === a.id ? 'Clear accepted' : 'Accept answer'}</button>` : ''}</article>`).join('') || '<p>No answers yet.</p>'}${user && !p.locked ? `<a class="btn btn-primary" href="/blog/new?parent=${p.id}">Write an answer</a>` : ''}</section>` : ''}<section><h2>Replies</h2>${t.comments.map(c => `<article class="reply ${c.parent_id ? 'nested' : ''}" tabindex="0" id="reply-${c.id}">${c.parent_id ? `<a class="meta" href="#reply-${c.parent_id}">In reply to #${c.parent_id}</a>` : ''}<div class="prose">${markdown(c.body)}</div><span class="meta">${e(c.name)}${c.pinned ? ' · PINNED' : ''}</span>${actions(c, user, 'comment')}</article>`).join('') || '<p>No replies yet.</p>'}${t.comments.length === 20 || t.answers.length === 20 ? `<a id="more-thread" href="?offset=20">More answers / replies →</a>` : ''}${user && !p.locked ? `<form id="reply-form" data-post="${p.id}"><label class="field">Your reply <span id="reply-context"></span><textarea name="body" maxlength="16000" required rows="5"></textarea></label><input name="parent_id" type="hidden"><button class="btn btn-primary">Post reply</button></form>` : '<p class="meta">Sign in to reply. Locked threads are read-only.</p>'}</section><section id="staff-controls" data-id="${p.id}"></section></article>`;
}

export function profileHTML(m, user, catalog = null) {
  const canFollow = user && user.id !== m.id && !m.deleted;
  return `<section class="profile-head"><div><h1>${e(m.name)}</h1><p class="eyebrow">${e(m.role)} · @${e(m.login)} · ${m.follower_count ?? 0} followers</p></div>${canFollow ? `<button type="button" class="btn btn-ghost" data-action="follow_author" data-id="${m.id}" data-enabled="${!m.following}">${m.following ? 'Unfollow author' : 'Follow author'}</button>` : ''}</section>${m.deleted ? '<p class="muted">This member account has been deleted.</p>' : `<div class="prose">${markdown(m.bio)}</div>${m.website ? `<p><a href="${e(m.website)}" rel="nofollow ugc noreferrer">Website</a></p>` : ''}`}<h2>Public Hearth activity</h2>${feedHTML(m.posts || [], {}, false, { catalog })}`;
}

export function threadJsonLd(t, origin) {
  const p = t.post;
  const url = origin + link(p);
  const author = { '@type': 'Person', name: p.name, url: `${origin}/blog/member/${p.author}` };
  if (p.kind === 'question') {
    const accepted = t.answers.find(a => a.id === p.accepted_id);
    const suggested = t.answers.filter(a => a.id !== p.accepted_id).slice(0, 5);
    return {
      '@context': 'https://schema.org',
      '@type': 'QAPage',
      mainEntity: {
        '@type': 'Question',
        name: p.title,
        text: excerpt(p.body, 500),
        dateCreated: p.created,
        dateModified: p.updated || p.created,
        upvoteCount: p.score,
        answerCount: t.answers.length,
        author,
        ...(accepted ? {
          acceptedAnswer: {
            '@type': 'Answer',
            text: excerpt(accepted.body, 500),
            dateCreated: accepted.created,
            upvoteCount: accepted.score,
            url: origin + link(accepted),
            author: { '@type': 'Person', name: accepted.name, url: `${origin}/blog/member/${accepted.author}` },
          },
        } : {}),
        ...(suggested.length ? {
          suggestedAnswer: suggested.map(a => ({
            '@type': 'Answer',
            text: excerpt(a.body, 500),
            dateCreated: a.created,
            upvoteCount: a.score,
            url: origin + link(a),
            author: { '@type': 'Person', name: a.name, url: `${origin}/blog/member/${a.author}` },
          })),
        } : {}),
      },
    };
  }
  const rights = ipRightsObject(p);
  return {
    '@context': 'https://schema.org',
    '@type': p.kind === 'article' ? 'BlogPosting' : 'DiscussionForumPosting',
    headline: p.title,
    description: p.source_digest || excerpt(p.body, 220),
    datePublished: p.created,
    dateModified: p.updated || p.created,
    url,
    mainEntityOfPage: url,
    keywords: [...(p.tags || []), ...(p.refs || [])].join(', '),
    author,
    copyrightHolder: author,
    ...(rights.license_url ? { license: rights.license_url } : {}),
    publisher: { '@type': 'Organization', name: SITE.name, url: 'https://buildguild.gg/' },
  };
}
