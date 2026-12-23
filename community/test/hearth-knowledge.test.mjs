// Tests for unified The Hearth: Bunker KN + Guild Guides parsing, version resolution,
// idempotent sync preserving community interactions, Forge Power bonus, and Hearth routing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadBunkerKnowledge, loadGuildGuides, parseFrontmatter, syncKnowledgeToStore } from '../lib/knowledge-sync.mjs';
import { computeForgePower } from '../lib/rarity.mjs';
import { createApp } from '../server.mjs';
import { createSqliteStore } from '../lib/sqlite-store.mjs';

async function startTestApp() {
  const sessionSecret = 'h'.repeat(48);
  const store = createSqliteStore({ dbPath: ':memory:', seed: true });
  const probe = createApp({
    config: { mode: 'demo', nodeEnv: 'development', storageBackend: 'sqlite', origin: 'http://127.0.0.1:0', sessionSecret, instance: 'hearth-test' },
    store,
    duePublishIntervalMs: 0,
  });
  await new Promise(ok => probe.server.listen(0, '127.0.0.1', ok));
  const { port } = probe.server.address();
  const base = `http://127.0.0.1:${port}`;
  await new Promise(ok => probe.server.close(ok));
  const app = createApp({
    config: { mode: 'demo', nodeEnv: 'development', storageBackend: 'sqlite', origin: base, sessionSecret, instance: 'hearth-test' },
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

test('parseFrontmatter handles indented Bunker YAML and standard Guild Guide YAML', () => {
  const bunkerSample = `---\n  id: KN-01\n  title: Real guards versus prose\n  digest: "A rule backed by a hook holds."\n  version: 2\n---\n\n# Headline\nBody text.`;
  const parsed1 = parseFrontmatter(bunkerSample);
  assert.equal(parsed1.frontmatter.id, 'KN-01');
  assert.equal(parsed1.frontmatter.title, 'Real guards versus prose');
  assert.equal(parsed1.frontmatter.digest, 'A rule backed by a hook holds.');
  assert.equal(parsed1.frontmatter.version, '2');
  assert.equal(parsed1.body, '# Headline\nBody text.');

  const guideSample = `---\ntitle: How tiers are earned\nsection: guild\ntags: [tiers, trials]\n---\n\nGuide body.`;
  const parsed2 = parseFrontmatter(guideSample);
  assert.deepEqual(parsed2.frontmatter.tags, ['tiers', 'trials']);
  assert.equal(parsed2.frontmatter.section, 'guild');
});

test('loadBunkerKnowledge resolves multi-version KNs, skips drafts by default, and reads catalogue stages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-bunker-fixture-'));
  try {
    mkdirSync(join(dir, 'knowledge'), { recursive: true });
    mkdirSync(join(dir, 'catalogue'), { recursive: true });
    writeFileSync(join(dir, 'catalogue', 'J-blogpost.md'), [
      '## Knowledge',
      '| ID | Name | Stage | Evidence |',
      '|---|---|---|---|',
      '| [KN-01](../knowledge/KN-01-hooks.md) | Real guards | Measured | 31 sessions |',
      '| [KN-24](../knowledge/KN-24-orders.md) | Orders | Built | 1 session |',
    ].join('\n'));
    writeFileSync(join(dir, 'knowledge', 'KN-01-hooks.md'), `---\n  id: KN-01\n  title: Real guards\n  digest: Hooks enforce rules reliably.\n---\n\n# Your agent read the rule. Did it follow it?\n\nMeasured with [[build:runbook-first]].\n`);
    writeFileSync(join(dir, 'knowledge', 'KN-24-orders.md'), `---\n  id: KN-24\n  title: Orders v1\n  digest: First version published.\n---\n\n# Published order count\n\nBody v1.\n`);
    writeFileSync(join(dir, 'knowledge', 'KN-24-orders-v2.md'), `---\n  id: KN-24\n  title: Orders v2\n  digest: Draft v2 not ready.\n  status: Draft for review, not published\n  version: 2\n---\n\n# Draft v2 headline\n\nBody v2.\n`);
    writeFileSync(join(dir, 'knowledge', 'KN-78-models.md'), `---\n  id: KN-78\n  title: Models v1\n  digest: Ready v1.\n  status: Ready\n---\n\n# Models v1\n\nOld text.\n`);
    writeFileSync(join(dir, 'knowledge', 'KN-78-models-v3.md'), `---\n  id: KN-78\n  title: Models v3\n  digest: Ready v3 wins.\n  status: Ready\n---\n\n# Will the next model fix bad habits?\n\nLatest text.\n`);

    const pub = loadBunkerKnowledge(dir, { includeDrafts: false });
    assert.equal(pub.skippedDrafts, 1);
    assert.deepEqual(pub.items.map(x => x.source_id), ['KN-01', 'KN-24', 'KN-78']);
    assert.equal(pub.items[0].title, 'Your agent read the rule. Did it follow it?');
    assert.equal(pub.items[0].source_stage, 'Measured');
    assert.deepEqual(pub.items[0].refs, ['build:runbook-first']);
    assert(!pub.items[0].body.startsWith('# '), 'Duplicate leading H1 should be stripped from body');
    assert.equal(pub.items[1].source_version, 1);
    assert.equal(pub.items[1].source_stage, 'Built');
    assert.equal(pub.items[2].source_version, 3);
    assert.equal(pub.items[2].title, 'Will the next model fix bad habits?');

    const withDrafts = loadBunkerKnowledge(dir, { includeDrafts: true });
    const kn24Draft = withDrafts.items.find(x => x.source_id === 'KN-24');
    assert.equal(kn24Draft.source_version, 2);
    assert.equal(kn24Draft.source_stage, 'Draft');

    // Guild Guides loader maps sections accurately.
    const gDir = join(dir, 'guides');
    mkdirSync(gDir, { recursive: true });
    writeFileSync(join(gDir, 'install-guide.md'), `---\ntitle: Install a build\nsection: guild\ndigest: Step by step install guide for Claude Code.\npublished: 2026-10-01\ntags: [install, builds]\n---\n\nRun the plugin install command.\n`);
    const guides = loadGuildGuides(gDir);
    assert.equal(guides.items.length, 1);
    assert.equal(guides.items[0].source_kind, 'guide');
    assert.equal(guides.items[0].source_id, 'GUIDE:install-guide');
    assert.equal(guides.items[0].source_url, 'https://buildguild.gg/guides/install-guide/');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Forge Power awards single +4 grounded/measured bonus to KNs without double-counting refs', () => {
  const knNoRefs = computeForgePower({ source_kind: 'kn', refs_count: 0 });
  const knWithRefs = computeForgePower({ source_kind: 'kn', refs_count: 3 });
  assert.equal(knNoRefs.forge_power, 4);
  assert.equal(knNoRefs.rarity, 'common');
  assert.equal(knWithRefs.forge_power, 4);
  const knPlusView = computeForgePower({ source_kind: 'kn', views: 1 });
  assert.equal(knPlusView.forge_power, 5);
  assert.equal(knPlusView.rarity, 'rare');
});

test('HTTP & SQLite end-to-end: idempotent KN sync preserves votes/saves/collections/replies, blocks web edits, and /hearth redirects', async () => {
  const h = await startTestApp();
  try {
    // /hearth redirects 301 -> /blog preserving query params.
    const redir = await h.raw('/hearth?source=kn');
    assert.equal(redir.status, 301);
    assert.equal(redir.headers.get('location'), '/blog?source=kn');

    // Sync a fresh KN into the store.
    const itemV1 = {
      source_id: 'KN-99',
      source_kind: 'kn',
      source_stage: 'Measured',
      source_digest: 'Fresh measured insight on agent compaction.',
      source_url: 'https://github.com/Guild-Build/bunker/blob/main/knowledge/KN-99-test.md',
      source_version: 1,
      source_hash: 'a'.repeat(64),
      title: 'What survives a long session compaction?',
      body: '## Measurement\nMeasured across 10 sessions.\n\n## What to do with it\n1. Reload root cards.',
      tags: ['kn', 'measured', 'compaction'],
      refs: ['build:runbook-first'],
      published_at: '2026-11-01T12:00:00.000Z',
    };
    const r1 = await syncKnowledgeToStore(h.store, [itemV1]);
    assert.equal(r1.created, 1);
    const knPostId = r1.results[0].id;

    // Second identical sync is a clean no-op.
    const r2 = await syncKnowledgeToStore(h.store, [itemV1]);
    assert.equal(r2.unchanged, 1);

    // Community interacts with KN-99: River upvotes, bookmarks, and replies -> KN-99 ascends from Common (4) -> Epic (13)!
    const river = await h.login('river');
    await h.good(h.cmd(river, 'save', { id: knPostId, enabled: true }));
    await h.good(h.cmd(river, 'vote', { id: knPostId, target: 'post', value: 1 }));
    await h.good(h.cmd(river, 'comment', { id: knPostId, body: 'Confirmed on Claude Code 2.1 as well.' }));
    const beforeUpdate = (await h.good(h.q(river, 'thread', { id: knPostId }))).post;
    assert.equal(beforeUpdate.score, 1);
    assert.equal(beforeUpdate.saves_count, 1);
    assert.equal(beforeUpdate.replies, 1);
    assert.equal(beforeUpdate.forge_power, 13); // 4 grounded + 3 vote + 4 save + 2 reply
    assert.equal(beforeUpdate.rarity, 'epic');

    // Syncing v2 of KN-99 bumps post revision while PRESERVING votes, saves, replies, and River's Collection!
    const itemV2 = {
      ...itemV1,
      source_version: 2,
      source_hash: 'b'.repeat(64),
      body: itemV1.body + '\n\n## Season 0 Addendum\nVerified again in December.',
    };
    const r3 = await syncKnowledgeToStore(h.store, [itemV2]);
    assert.equal(r3.updated, 1);
    assert.equal(r3.results[0].version, 2);

    const afterUpdate = await h.good(h.q(river, 'thread', { id: knPostId }));
    assert.equal(afterUpdate.post.version, 2);
    assert.equal(afterUpdate.post.source_version, 2);
    assert.equal(afterUpdate.post.score, 1);
    assert.equal(afterUpdate.post.saves_count, 1);
    assert.equal(afterUpdate.post.replies, 1);
    assert.equal(afterUpdate.post.collected, true);
    assert.equal(afterUpdate.comments.length, 1);

    // Web composer refuses forking Git-synced KN into an edit draft (even by an editor/admin).
    const editor = await h.login('editor');
    const editAttempt = await h.cmd(editor, 'draft_create', {
      post_id: knPostId, kind: 'article', title: 'Hijack', body: 'Nope', tags: ['kn'],
    });
    assert.equal(editAttempt.status, 403);

    // Hearth Draw pool=kn and pool=guides return strictly matching source_kind cards.
    const knDraw = await h.good(h.q({}, 'draw', { count: '3', pool: 'kn' }));
    assert(knDraw.cards.length >= 2 && knDraw.cards.every(c => c.source_kind === 'kn'));

    const guideDraw = await h.good(h.q({}, 'draw', { count: '3', pool: 'guides' }));
    assert(guideDraw.cards.length >= 1 && guideDraw.cards.every(c => c.source_kind === 'guide'));

    // Rendered KN reading page shows KN-99 badge, digest callout, and zero inline style attributes.
    const knHtml = await h.raw(`/blog/${knPostId}/${afterUpdate.post.slug}`);
    assert.equal(knHtml.status, 200);
    assert(knHtml.text.includes('KN-99'));
    assert(knHtml.text.includes('class="kn-digest"'));
    assert(!/style="/.test(knHtml.text), 'KN page must emit zero inline style attributes under strict CSP');
  } finally {
    await h.app.close();
  }
});
