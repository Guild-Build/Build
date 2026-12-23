// Unit + end-to-end HTTP tests for Forge Draw, Forge Power rarity ascension, views, and Living Collection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { computeForgePower, RARITY_TIERS, rarityMeta, rarityRank, weightedDraw } from '../lib/rarity.mjs';
import { ascensionBarSvg, rarityLegendStrip } from '../lib/visuals.mjs';
import { card, feedHTML, threadHTML } from '../lib/views.mjs';
import { createApp } from '../server.mjs';
import { createSqliteStore } from '../lib/sqlite-store.mjs';

async function startTestApp() {
  const sessionSecret = 'f'.repeat(48);
  const store = createSqliteStore({ dbPath: ':memory:', seed: true });
  const probe = createApp({
    config: { mode: 'demo', nodeEnv: 'development', storageBackend: 'sqlite', origin: 'http://127.0.0.1:0', sessionSecret, instance: 'draw-test' },
    store,
    duePublishIntervalMs: 0,
  });
  await new Promise(ok => probe.server.listen(0, '127.0.0.1', ok));
  const { port } = probe.server.address();
  const base = `http://127.0.0.1:${port}`;
  await new Promise(ok => probe.server.close(ok));
  const app = createApp({
    config: { mode: 'demo', nodeEnv: 'development', storageBackend: 'sqlite', origin: base, sessionSecret, instance: 'draw-test' },
    store,
    duePublishIntervalMs: 0,
  });
  await new Promise(ok => app.server.listen(port, '127.0.0.1', ok));

  async function raw(path, { cookie = '', csrf, method = 'GET', data, key = randomUUID(), redirect = 'manual' } = {}) {
    const r = await fetch(base + path, {
      method,
      redirect,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(method === 'POST' ? { 'content-type': 'application/json', origin: base, 'idempotency-key': key } : {}),
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
      },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    });
    const text = await r.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body, text, headers: r.headers };
  }

  async function login(actor) {
    const r = await raw('/blog/auth/demo', { method: 'POST', data: { actor } });
    assert.equal(r.status, 200);
    return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.body.csrf };
  }

  const q = (u, op, args = {}) => raw('/blog/api/query?' + new URLSearchParams({ op, ...args }), u);
  const cmd = (u, op, args, key) => raw('/blog/api/command', { ...u, method: 'POST', data: { op, args }, key });
  const good = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

  return { app, store, base, raw, login, q, cmd, good };
}

test('computeForgePower calculates deterministic rarity tiers, progress, and view cap', () => {
  assert.equal(RARITY_TIERS.length, 5);
  assert.equal(rarityRank('common'), 0);
  assert.equal(rarityRank('mythic'), 4);
  assert.equal(rarityMeta('unknown').key, 'common');

  // 0 interactions -> Common (0/5 FP)
  const c0 = computeForgePower({});
  assert.equal(c0.forge_power, 0);
  assert.equal(c0.rarity, 'common');
  assert.equal(c0.next_threshold, 5);
  assert.equal(c0.rarity_progress_pct, 0);

  // Negative score floors at 0; grounded (+4) + 1 view (+1) = 5 -> Rare
  const r1 = computeForgePower({ score: -3, refs_count: 2, views: 1 });
  assert.equal(r1.forge_power, 5);
  assert.equal(r1.rarity, 'rare');
  assert.equal(r1.next_rarity, 'epic');

  // Epic boundary (12 FP)
  const e1 = computeForgePower({ score: 2, saves_count: 1, replies: 1 }); // 6 + 4 + 2 = 12
  assert.equal(e1.forge_power, 12);
  assert.equal(e1.rarity, 'epic');

  // Legendary boundary (25 FP) with accepted answer (+3) + grounded (+4)
  const l1 = computeForgePower({ score: 3, saves_count: 1, answers_count: 1, refs_count: 1, accepted_id: 9, views: 3 });
  // 9 + 4 + 4 + 4 + 3 + floor(log2(4))=2 => 26
  assert.equal(l1.forge_power, 26);
  assert.equal(l1.rarity, 'legendary');

  // Mythic boundary (50+ FP) and logarithmic view cap at 8
  const m1 = computeForgePower({ score: 10, saves_count: 3, views: 1000000 }); // 30 + 12 + 8 = 50
  assert.equal(m1.breakdown.views, 8);
  assert.equal(m1.forge_power, 50);
  assert.equal(m1.rarity, 'mythic');
  assert.equal(m1.next_threshold, null);
  assert.equal(m1.rarity_progress_pct, 100);
});

test('weightedDraw samples without replacement and respects pool size and uncollected boost', () => {
  const items = [
    { id: 1, rarity: 'common', collected: true },
    { id: 2, rarity: 'rare', collected: false },
    { id: 3, rarity: 'epic', collected: false },
    { id: 4, rarity: 'legendary', collected: false },
  ];
  let seed = 0.13;
  const rng = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const pack = weightedDraw(items, 3, rng);
  assert.equal(pack.length, 3);
  assert.equal(new Set(pack.map(x => x.id)).size, 3);

  // Requesting more than pool clamps cleanly.
  assert.equal(weightedDraw(items.slice(0, 2), 3, rng).length, 2);

  // Uncollected item is picked strictly more often than identical collected item.
  const pair = [
    { id: 10, rarity: 'epic', collected: false },
    { id: 20, rarity: 'epic', collected: true },
  ];
  let uncollectedWins = 0;
  for (let i = 0; i < 1000; i++) {
    const [picked] = weightedDraw(pair, 1, () => i / 1000);
    if (picked.id === 10) uncollectedWins++;
  }
  assert(uncollectedWins > 600, `Expected uncollected boost (~64%), got ${uncollectedWins}/1000`);
});

test('Forge Draw stage, ascension bar SVGs, and rarity pills emit zero inline style attributes', () => {
  const sample = {
    id: 2, kind: 'question', title: 'Fast pre-tool hook', slug: 'fast-pre-tool-hook',
    body: 'Testing [[build:measured-delivery]].', author: 900001, name: 'River',
    tags: ['hooks'], refs: ['build:measured-delivery'],
    created: '2026-12-01T10:00:00.000Z', updated: '2026-12-01T10:00:00.000Z',
    score: 2, saves_count: 1, replies: 2, answers_count: 1, views: 18, version: 1, collected: true,
  };
  const bar = ascensionBarSvg(sample);
  assert(bar.includes('viz-ascend') && bar.includes('FP') && !/style="/.test(bar));
  const legend = rarityLegendStrip({ mythic: 0, legendary: 1, epic: 2, rare: 1, common: 1 });
  assert(legend.includes('Mythic') && legend.includes('Legendary') && !/style="/.test(legend));
  const cHtml = card(sample);
  assert(cHtml.includes('rarity-pill') && cHtml.includes('Collected') && !/style="/.test(cHtml));
  const fHtml = feedHTML([sample], {}, true, {
    stats: { total: 5, season_notes: 1, field_notes: 1, questions: 1, discussions: 2, grounded: 4, by_rarity: { mythic: 0, legendary: 1, epic: 2, rare: 1, common: 1 } },
  });
  assert(fHtml.includes('id="draw-stage"') && fHtml.includes('Open 3-Card Pack') && !/style="/.test(fHtml));
  const tHtml = threadHTML({ post: sample, answers: [], comments: [] }, null);
  assert(tHtml.includes('Rarity · Forge Power') && tHtml.includes('Views') && !/style="/.test(tHtml));
});

test('HTTP end-to-end: Forge Draw pools, session cycle reset, deduped views, and Living Collection ascension', async () => {
  const h = await startTestApp();
  try {
    // 1. Anonymous Hearth Draw works for 1-card and 3-card pack without duplicates.
    const d1 = await h.good(h.q({}, 'draw', { count: '1', pool: 'all' }));
    assert.equal(d1.cards.length, 1);
    assert.equal(d1.total_eligible, 7);
    assert.equal(d1.cycle_reset, false);

    const d3 = await h.good(h.q({}, 'draw', { count: '3', pool: 'all' }));
    assert.equal(d3.cards.length, 3);
    assert.equal(new Set(d3.cards.map(c => c.id)).size, 3);

    // Pool filtering works accurately.
    const assayDraw = await h.good(h.q({}, 'draw', { count: '3', pool: 'assay' }));
    assert.equal(assayDraw.cards.length, 1);
    assert.equal(assayDraw.cards[0].kind, 'question');

    const groundedDraw = await h.good(h.q({}, 'draw', { count: '3', pool: 'grounded' }));
    assert.equal(groundedDraw.total_eligible, 6);
    assert(groundedDraw.cards.every(c => c.refs.length > 0 || c.source_kind === 'kn' || c.source_kind === 'guide'));

    // Excluding all eligible IDs resets the cycle cleanly.
    const resetDraw = await h.good(h.q({}, 'draw', { count: '1', pool: 'all', exclude: '1,2,3,5,6,7,8' }));
    assert.equal(resetDraw.cycle_reset, true);
    assert.equal(resetDraw.cards.length, 1);

    // 2. View counting: 301 redirect and HEAD do not increment; 1st canonical GET increments; 2nd immediate GET is deduped.
    const before6 = (await h.good(h.q({}, 'thread', { id: 6 }))).post;
    assert.equal(before6.views, 3);
    const canon6 = `/blog/6/${before6.slug}`;
    assert.equal((await h.raw('/blog/6')).status, 301);
    assert.equal((await h.raw(canon6, { method: 'HEAD' })).status, 200);
    assert.equal((await h.good(h.q({}, 'thread', { id: 6 }))).post.views, 3);

    const firstGet = await h.raw(canon6);
    assert.equal(firstGet.status, 200);
    assert.equal((await h.good(h.q({}, 'thread', { id: 6 }))).post.views, 4);
    await h.raw(canon6); // Same IP within TTL -> deduped
    assert.equal((await h.good(h.q({}, 'thread', { id: 6 }))).post.views, 4);

    // 3. Collection workspace requires sign-in.
    assert.equal((await h.raw('/blog/collection')).status, 303);

    const river = await h.login('river');
    const moss = await h.login('moss');
    const editor = await h.login('editor');
    const mod = await h.login('moderator');

    assert.equal((await h.raw('/blog/collection', river)).status, 200);

    // River's seeded collection shows Early Spotter ascension on Post 1 (Common -> Legendary).
    const riverCol = await h.good(h.q(river, 'collection'));
    assert.equal(riverCol.summary.total, 2);
    assert.equal(riverCol.summary.upgraded, 1);
    const post1Item = riverCol.items.find(x => x.id === 1);
    assert(post1Item);
    assert.equal(post1Item.collected_rarity, 'common');
    assert.equal(post1Item.rarity, 'legendary');
    assert.equal(post1Item.upgraded, true);
    assert.equal(post1Item.tiers_gained, 3);

    const upgradedOnly = await h.good(h.q(river, 'collection', { upgraded: '1' }));
    assert.equal(upgradedOnly.items.length, 1);
    assert.equal(upgradedOnly.items[0].id, 1);

    // 4. Live card creation -> Moss collects as Common -> Guild interacts -> Card ascends to Rare & Epic -> Moss sees upgrade!
    const freshDraft = await h.good(h.cmd(river, 'draft_create', {
      kind: 'discussion',
      title: 'Live Forge Ascension Experiment',
      body: 'Starting from zero interactions.',
      tags: ['building'],
      refs: [],
    }));
    const freshPub = await h.good(h.cmd(river, 'publish', { id: freshDraft.id, version: freshDraft.version }));
    const freshPost = (await h.good(h.q({}, 'thread', { id: freshPub.id }))).post;
    assert.equal(freshPost.rarity, 'common');
    assert.equal(freshPost.forge_power, 0);

    // Moss saves it: save returns updated post (+4 FP, still Common, now collected).
    const saveRes = await h.good(h.cmd(moss, 'save', { id: freshPost.id, enabled: true }));
    assert.equal(saveRes.post.forge_power, 4);
    assert.equal(saveRes.post.rarity, 'common');
    assert.equal(saveRes.post.collected, true);

    // Moss also upvotes (+3 FP -> 7 FP -> Rare!).
    const voteRes = await h.good(h.cmd(moss, 'vote', { id: freshPost.id, target: 'post', value: 1 }));
    assert.equal(voteRes.post.forge_power, 7);
    assert.equal(voteRes.post.rarity, 'rare');

    // Editor saves (+4 FP -> 11) and upvotes (+3 FP -> 14 -> Epic!).
    await h.good(h.cmd(editor, 'save', { id: freshPost.id, enabled: true }));
    const edVote = await h.good(h.cmd(editor, 'vote', { id: freshPost.id, target: 'post', value: 1 }));
    assert.equal(edVote.post.forge_power, 14);
    assert.equal(edVote.post.rarity, 'epic');

    // Moss's Collection now flags this post as Early Spotter Ascended (Common -> Epic, +2 tiers!).
    const mossCol = await h.good(h.q(moss, 'collection', { rarity: 'epic' }));
    const freshInCol = mossCol.items.find(x => x.id === freshPost.id);
    assert(freshInCol);
    assert.equal(freshInCol.collected_rarity, 'common');
    assert.equal(freshInCol.rarity, 'epic');
    assert.equal(freshInCol.upgraded, true);
    assert.equal(freshInCol.tiers_gained, 2);
    assert.deepEqual([...freshInCol.collected_via].sort(), ['saved', 'upvoted']);

    // Unsaving & clearing upvote removes a non-replied card from Collection cleanly (test via Moderator).
    await h.good(h.cmd(mod, 'save', { id: freshPost.id, enabled: true }));
    assert((await h.good(h.q(mod, 'collection'))).items.some(x => x.id === freshPost.id));
    await h.good(h.cmd(mod, 'save', { id: freshPost.id, enabled: false }));
    assert(!(await h.good(h.q(mod, 'collection'))).items.some(x => x.id === freshPost.id));

    // Answering a question auto-collects the parent question into the answerer's Collection.
    const qDraft = await h.good(h.cmd(editor, 'draft_create', { kind: 'question', title: 'Collection auto-collect question', body: 'Does answering collect?', tags: ['questions'] }));
    const qPub = await h.good(h.cmd(editor, 'publish', { id: qDraft.id, version: qDraft.version }));
    const aDraft = await h.good(h.cmd(mod, 'draft_create', { kind: 'answer', parent_id: qPub.id, title: 'Yes it collects', body: 'Auto-collected via reply.', tags: ['questions'] }));
    await h.good(h.cmd(mod, 'publish', { id: aDraft.id, version: aDraft.version }));
    const modCol = await h.good(h.q(mod, 'collection'));
    const parentInModCol = modCol.items.find(x => x.id === qPub.id);
    assert(parentInModCol && parentInModCol.collected_via.includes('replied'));

    // Data export includes collections.
    const exp = await h.good(h.raw('/blog/api/export', river));
    assert(Array.isArray(exp.collections) && exp.collections.length >= 2);
  } finally {
    await h.app.close();
  }
});
