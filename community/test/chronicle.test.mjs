import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { extractInlineRefs, markdown, normalizeRef } from '../lib/core.mjs';
import { loadCatalog } from '../lib/catalog.mjs';
import { llmsTxt } from '../lib/feeds.mjs';
import { recordFlowSvg, seasonHeatBar, telemetryStrip } from '../lib/visuals.mjs';
import { card, feedHTML, kindMeta, page, threadHTML } from '../lib/views.mjs';

test('normalizeRef and extractInlineRefs validate BuildGuild citations and ignore code blocks', () => {
  assert.equal(normalizeRef('build:runbook-first'), 'build:runbook-first');
  assert.equal(normalizeRef('TRIAL:Client-Deployment-V1'), 'trial:client-deployment-v1');
  assert.equal(normalizeRef('module:hook/operating-docs-notice'), 'module:hook/operating-docs-notice');
  assert.equal(normalizeRef('season:season-0'), 'season:season-0');

  for (const bad of ['build:../etc', 'module:unknown/foo', 'javascript:alert(1)', 'build:', 'foo:bar']) {
    assert.equal(normalizeRef(bad), null, bad);
  }

  const md = [
    'We tested [[build:runbook-first]] on [[trial:client-deployment-v1]].',
    'Inline `[[build:bare-runtime]]` should stay literal.',
    '```sh',
    'echo [[trial:guild-smoke-v1]]',
    '```',
  ].join('\n');

  assert.deepEqual(extractInlineRefs(md), ['build:runbook-first', 'trial:client-deployment-v1']);
  const html = markdown(md);
  assert(html.includes('href="https://buildguild.gg/builds/runbook-first/"'));
  assert(html.includes('href="https://buildguild.gg/trials/client-deployment-v1/"'));
  assert(html.includes('<code>[[build:bare-runtime]]</code>'));
  assert(!html.includes('href="https://buildguild.gg/trials/guild-smoke-v1/"'));
});

test('loadCatalog reads Build content records and degrades cleanly when missing', () => {
  const catalog = loadCatalog();
  assert(catalog.activeSeason && catalog.activeSeason.slug === 'season-0');
  assert(catalog.builds.has('runbook-first'));
  assert(catalog.trials.has('client-deployment-v1'));
  assert(catalog.modules.has('hook/operating-docs-notice'));

  const resolved = catalog.resolvePostRefs({
    refs: ['build:runbook-first', 'trial:client-deployment-v1'],
    body: 'Also mentions [[module:hook/operating-docs-notice]] and [[build:nonexistent-slug]].',
  });
  assert.deepEqual(resolved.map(r => r.ref), [
    'build:runbook-first',
    'trial:client-deployment-v1',
    'module:hook/operating-docs-notice',
  ]);

  const cmds = catalog.equipCommands(resolved);
  assert(cmds.includes('claude plugin install runbook-first@buildguild'));
  assert(cmds.includes('node cli/buildguild.mjs test runbook-first --trial client-deployment-v1'));

  const empty = loadCatalog({ contentDir: '/nonexistent/path/buildguild-empty' });
  assert.equal(empty.activeSeason, null);
  assert.equal(empty.builds.size, 0);
  assert.deepEqual(empty.resolvePostRefs({ refs: ['build:runbook-first'], body: '' }), []);
});

test('Chronicle views render guild runes, claim transparency badges, record cards, Equip & Verify, and Cite this', () => {
  const catalog = loadCatalog();
  const seasonNote = {
    id: 1, kind: 'article', title: 'Season 0 note', slug: 'season-0-note',
    body: '## Hypothesis\nTesting [[build:runbook-first]].\n\n## Result\nDetails.',
    author: 900003, name: 'Ellis', tags: ['season-notes'],
    refs: ['build:runbook-first', 'trial:client-deployment-v1'],
    created: '2026-12-01T10:00:00.000Z', updated: '2026-12-01T10:00:00.000Z',
    score: 3, replies: 1, version: 1,
  };
  const hypothesisPost = {
    id: 2, kind: 'discussion', title: 'Early idea', slug: 'early-idea',
    body: 'Just thinking aloud.', author: 900002, name: 'Moss', tags: ['discussion'],
    refs: [], created: '2026-12-02T10:00:00.000Z', updated: '2026-12-02T10:00:00.000Z',
    score: 0, replies: 0, version: 1,
  };

  assert.deepEqual(kindMeta(seasonNote), { label: 'Season Note', rune: 'r-spark', lane: 'season' });
  assert.deepEqual(kindMeta({ kind: 'article', tags: ['field-notes'] }), { label: 'Field Note', rune: 'r-spark', lane: 'field' });
  assert.deepEqual(kindMeta({ kind: 'article', source_kind: 'kn' }), { label: 'Knowledge Note', rune: 'r-book', lane: 'kn' });
  assert.deepEqual(kindMeta({ kind: 'article', source_kind: 'guide' }), { label: 'Guild Guide', rune: 'r-flamekeeper', lane: 'guide' });
  assert.deepEqual(kindMeta({ kind: 'question' }), { label: 'Assay & Question', rune: 'r-lens', lane: 'assay' });
  assert.deepEqual(kindMeta(hypothesisPost), { label: 'Hall Discussion', rune: 'r-party', lane: 'hall' });

  const c1 = card(seasonNote, catalog);
  assert(c1.includes('r-spark'));
  assert(c1.includes('lane-season'));
  assert(c1.includes('Cites 2 records'));
  assert(c1.includes('/blog?ref=build%3Arunbook-first'));

  const c2 = card(hypothesisPost, catalog);
  assert(c2.includes('lane-hall'));
  assert(c2.includes('Field hypothesis'));

  const feed = feedHTML([seasonNote, hypothesisPost], {}, true, { catalog });
  assert(feed.includes('The Hearth'));
  assert(feed.includes('Season 0 · First Fire'));
  assert(feed.includes('class="hall-board hall-board-5"'));
  assert(feed.includes('class="telemetry-strip"'));
  assert(feed.includes('class="feed feed-grid"'));
  assert(feed.includes('Votes surface useful notes; Build tiers move only on accepted trial evidence.'));
  assert(!/style="/.test(feed), 'Feed HTML/SVG must emit zero inline style attributes under strict CSP');

  const thread = threadHTML({ post: seasonNote, answers: [], comments: [] }, null, { catalog, origin: 'https://buildguild.gg' });
  assert(thread.includes('class="reading-ledger"'));
  assert(thread.includes('class="record-ledger"'));
  assert(thread.includes('class="viz-flow"'));
  assert(thread.includes('class="equip-strip"'));
  assert(thread.includes('claude plugin install runbook-first@buildguild'));
  assert(thread.includes('class="cite-box"'));
  assert(thread.includes('https://buildguild.gg/planner/?from=runbook-first'));
  assert(!/style="/.test(thread), 'Thread HTML/SVG must emit zero inline style attributes under strict CSP');

  // Verify reading progress bar appears only on reading pages.
  const readingPage = page(seasonNote.title, thread, 'demo', { reading: true });
  const indexPage = page('The Chronicle', feed, 'demo', { reading: false });
  assert(readingPage.includes('id="read-progress"'));
  assert(!indexPage.includes('id="read-progress"'));

  // Direct SVG visual helpers produce strict-CSP markup.
  const heat = seasonHeatBar(catalog.activeSeason, new Date('2026-12-22T00:00:00Z'));
  assert(heat.includes('viz-season') && !/style="/.test(heat));
  const tel = telemetryStrip({ total: 5, season_notes: 1, field_notes: 1, questions: 1, discussions: 2, grounded: 4 });
  assert(tel.includes('80%') && tel.includes('4/5 Grounded') && !/style="/.test(tel));
  const flow = recordFlowSvg(catalog.resolvePostRefs(seasonNote));
  assert(flow.includes('flow-build') && flow.includes('flow-trial') && !/style="/.test(flow));

  const txt = llmsTxt([seasonNote], { origin: 'https://buildguild.gg', catalog });
  assert(txt.includes('# BuildGuild · The Hearth'));
  assert(txt.includes('Season 0 · First Fire'));
  assert(txt.includes('cites: build:runbook-first, trial:client-deployment-v1'));
});

test('Chronicle single-key keyboard navigation (J/K/Enter///N) works and respects input guards & bg-keys', async () => {
  const control = await readFile(new URL('../public/assets/js/site-controls.js', import.meta.url), 'utf8');
  let active = null;
  const focused = [];
  const makeCard = href => {
    const el = {
      tagName: 'ARTICLE',
      classList: { contains: c => c === 'card' },
      focus() { active = el; focused.push(href); },
      scrollIntoView() {},
      querySelector: s => s === 'h2 a[href]' ? { getAttribute: () => href } : null,
    };
    return el;
  };
  const cards = [makeCard('/blog/1/first'), makeCard('/blog/2/second')];
  const searchInput = { tagName: 'INPUT', focus() { focused.push('SEARCH'); } };
  const location = { pathname: '/blog', href: 'http://127.0.0.1:55840/blog' };
  const events = {};
  const toggle = { checked: true, addEventListener(_, fn) { this.onchange = fn; } };

  runInNewContext(control, {
    document: {
      documentElement: { dataset: {} },
      get activeElement() { return active; },
      querySelector: s => s === 'input[name="q"]' ? searchInput : s === '[data-keys-enabled]' ? toggle : null,
      getElementById: () => null,
      querySelectorAll: s => s === '.feed .card, .answer, .reply' ? cards : [],
    },
    window: { addEventListener: (ev, fn) => { events[ev] = fn; } },
    location,
    localStorage: { getItem: () => null, setItem() {} },
  });

  const press = (key, target = { tagName: 'BODY' }) => {
    let prevented = false;
    events.keydown({ key, target, preventDefault() { prevented = true; } });
    return prevented;
  };

  assert.equal(press('j'), true);
  assert.equal(active, cards[0]);
  assert.equal(press('j'), true);
  assert.equal(active, cards[1]);
  assert.equal(press('k'), true);
  assert.equal(active, cards[0]);
  assert.equal(press('Enter', cards[0]), true);
  assert.equal(location.href, '/blog/1/first');
  assert.equal(press('/'), true);
  assert.equal(focused.at(-1), 'SEARCH');
  assert.equal(press('n'), true);
  assert.equal(location.href, '/blog/new');

  // Guarded inside text inputs and when bg-keys switch is off.
  location.href = 'http://127.0.0.1:55840/blog';
  assert.equal(press('n', { tagName: 'TEXTAREA' }), false);
  assert.equal(location.href, 'http://127.0.0.1:55840/blog');
  toggle.checked = false; toggle.onchange();
  assert.equal(press('j'), false);
  assert.equal(press('n'), false);
});
