// Full end-to-end HTTP + native node:sqlite integration suite (zero Docker required).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createApp } from '../server.mjs';
import { createSqliteStore } from '../lib/sqlite-store.mjs';
import { assets } from '../lib/static-assets.mjs';

async function startTestApp({ dbPath = ':memory:', seed = true, nowFn } = {}) {
  const sessionSecret = 't'.repeat(48);
  const store = createSqliteStore({ dbPath, seed, nowFn });
  const app = createApp({
    config: {
      mode: 'demo',
      nodeEnv: 'development',
      storageBackend: 'sqlite',
      origin: 'http://127.0.0.1:0',
      sessionSecret,
      instance: 'test-instance',
    },
    store,
    duePublishIntervalMs: 0,
  });
  await new Promise(ok => app.server.listen(0, '127.0.0.1', ok));
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;
  // Re-create cleanly bound to exact port origin so exact Host/Origin enforcement runs unmodified.
  await new Promise(ok => app.server.close(ok));
  const realApp = createApp({
    config: {
      mode: 'demo',
      nodeEnv: 'development',
      storageBackend: 'sqlite',
      origin: base,
      sessionSecret,
      instance: 'test-instance',
    },
    store,
    duePublishIntervalMs: 0,
  });
  await new Promise(ok => realApp.server.listen(port, '127.0.0.1', ok));

  async function raw(path, { cookie = '', csrf, origin = base, method = 'GET', data, key = randomUUID(), headers = {}, redirect = 'manual' } = {}) {
    const r = await fetch(base + path, {
      method,
      redirect,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(method === 'POST' ? { 'content-type': 'application/json', origin, 'idempotency-key': key } : {}),
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
        ...headers,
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
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.body.csrf };
  }

  const q = (u, op, args = {}) => raw('/blog/api/query?' + new URLSearchParams({ op, ...args }), u);
  const cmd = (u, op, args, key) => raw('/blog/api/command', { ...u, method: 'POST', data: { op, args }, key });
  const good = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const bad = async (p, status) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); return r; };

  return { app: realApp, store, base, raw, login, q, cmd, good, bad };
}

test('assets, CSP, traversal blocking, canonical redirects, feeds, and sitemap over HTTP', async () => {
  const h = await startTestApp();
  try {
    // Health endpoint reports sqlite backend.
    const health = await h.raw('/blog/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.backend, 'sqlite');

    // Every allowlisted asset serves exact GET bytes and HEAD metadata.
    for (const [route, [file, type]] of assets) {
      const expected = await readFile(new URL('../' + file, import.meta.url));
      const r = await fetch(h.base + route);
      assert.equal(r.status, 200, route);
      assert.equal(r.headers.get('content-type'), type);
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), expected, route);
      const head = await fetch(h.base + route, { method: 'HEAD' });
      assert.equal(head.status, 200, route);
      assert.equal(head.headers.get('content-length'), String(expected.length));
    }

    // Traversal and unallowlisted paths return 404.
    for (const badPath of [
      '/blog/assets/../.local/config.json',
      '/blog/assets/%2e%2e/server.mjs',
      '/blog/assets/fonts/unknown.woff2',
      '/.local/config.json',
    ]) {
      const status = await new Promise((ok, no) => {
        const req = http.get(h.base, { path: badPath }, res => { res.resume(); res.on('end', () => ok(res.statusCode)); });
        req.on('error', no);
      });
      assert.equal(status, 404, badPath);
    }

    // Canonical slug 301 redirects from /blog/1 and /blog/1/wrong-slug.
    const rShort = await h.raw('/blog/1');
    assert.equal(rShort.status, 301);
    const canon1 = '/blog/1/season-0-field-note-what-runbook-first-actually-moves-on-client-deployment';
    assert.equal(rShort.headers.get('location'), canon1);

    const rStale = await h.raw('/blog/1/outdated-slug?offset=20');
    assert.equal(rStale.status, 301);
    assert.equal(rStale.headers.get('location'), canon1 + '?offset=20');

    const rCanon = await h.raw(canon1);
    assert.equal(rCanon.status, 200);
    assert(rCanon.text.includes('class="toc"'));
    assert(rCanon.text.includes('class="record-ledger"'));
    assert(rCanon.text.includes('class="equip-strip"'));
    assert(rCanon.text.includes('class="cite-box"'));
    assert(rCanon.text.includes('Cites 4 records'));
    assert(rCanon.headers.get('content-security-policy').includes("frame-ancestors 'none'"));

    // Clean tag alias redirect.
    const rTag = await h.raw('/blog/tag/hooks');
    assert.equal(rTag.status, 301);
    assert.equal(rTag.headers.get('location'), '/blog?tag=hooks');

    // Public catalog JSON, llms.txt, and ?ref= / ?cited=1 filters.
    const cat = await h.raw('/blog/api/catalog');
    assert.equal(cat.status, 200);
    assert.equal(cat.body.season.slug, 'season-0');
    assert(cat.body.builds.some(b => b.slug === 'runbook-first'));

    const llms = await h.raw('/blog/llms.txt');
    assert.equal(llms.status, 200);
    assert.match(llms.headers.get('content-type'), /text\/plain/);
    assert(llms.text.includes(canon1));

    const refFeed = await h.good(h.q({}, 'feed', { ref: 'build:runbook-first' }));
    assert.equal(refFeed.length, 2);
    assert(refFeed.some(p => p.id === 1));

    const citedFeed = await h.good(h.q({}, 'feed', { cited: '1' }));
    assert.equal(citedFeed.length, 6);

    const stats = await h.good(h.q({}, 'stats'));
    assert.deepEqual(stats, {
      total: 7, kn: 1, guides: 1, season_notes: 1, field_notes: 1, community_notes: 2, articles: 4, questions: 1, discussions: 2, grounded: 6,
      by_rarity: { mythic: 0, legendary: 1, epic: 2, rare: 2, common: 2 },
    });

    // Syndication feeds & sitemap.
    const atom = await h.raw('/blog/feed.xml');
    assert.equal(atom.status, 200);
    assert.match(atom.headers.get('content-type'), /application\/atom\+xml/);
    assert(atom.text.includes(canon1));

    const rss = await h.raw('/blog/rss.xml');
    assert.equal(rss.status, 200);
    assert.match(rss.headers.get('content-type'), /application\/rss\+xml/);

    const jf = await h.raw('/blog/feed.json');
    assert.equal(jf.status, 200);
    assert.equal(jf.body.version, 'https://jsonfeed.org/version/1.1');
    assert.equal(jf.body.items.length, 7);

    const sm = await h.raw('/blog/sitemap.xml');
    assert.equal(sm.status, 200);
    assert(sm.text.includes(canon1));

    // HEAD requests work cleanly on health, feeds, llms.txt, catalog, and canonical pages/redirects.
    for (const [p, expectedStatus] of [['/blog/health', 200], ['/blog/1', 301], ['/blog/feed.xml', 200], ['/blog/llms.txt', 200], ['/blog/api/catalog', 200], ['/blog', 200]]) {
      const head = await fetch(h.base + p, { method: 'HEAD', redirect: 'manual' });
      assert.equal(head.status, expectedStatus, 'HEAD ' + p);
      assert.equal((await head.arrayBuffer()).byteLength, 0);
    }
  } finally {
    await h.app.close();
  }
});

test('host, origin, forwarding spoof, CSRF, UTF-8 chunk boundaries, and production startup refusal', async () => {
  const h = await startTestApp();
  try {
    await h.bad(h.raw('/blog/auth/demo', { method: 'POST', origin: 'https://evil.test', data: { actor: 'admin' } }), 403);
    await h.bad(h.raw('/blog/auth/demo', { method: 'POST', data: { actor: 'admin' }, headers: { 'x-forwarded-host': 'evil.test' } }), 403);
    const wrongHost = await new Promise((ok, no) => {
      const req = http.get(h.base + '/blog/health', { headers: { host: 'evil.test' } }, r => { r.resume(); ok(r.statusCode); });
      req.on('error', no);
    });
    assert.equal(wrongHost, 403);
    await h.bad(h.raw('/blog/auth/demo', { method: 'POST', data: { actor: 'toString' } }), 422);

    const river = await h.login('river');
    await h.bad(h.cmd({ cookie: river.cookie }, 'draft_create', { kind: 'question', title: 'x', body: 'x' }), 403);

    // Real chunked TCP multibyte UTF-8 split and malformed byte rejection.
    async function chunked(path, chunks, user = {}) {
      return new Promise((ok, no) => {
        const req = http.request(h.base + path, {
          method: 'POST',
          headers: { origin: h.base, 'content-type': 'application/json', ...user, 'idempotency-key': randomUUID() },
        }, res => {
          const bufs = [];
          res.on('data', b => bufs.push(b));
          res.on('end', () => ok({ status: res.statusCode, body: JSON.parse(Buffer.concat(bufs).toString('utf8')) }));
        });
        req.on('error', no);
        req.setNoDelay(true);
        (async () => {
          for (let i = 0; i < chunks.length; i++) {
            if (i === chunks.length - 1) req.end(chunks[i]);
            else { req.write(chunks[i]); await new Promise(r => setTimeout(r, 10)); }
          }
        })().catch(no);
      });
    }

    const userHeaders = { cookie: river.cookie, 'x-csrf-token': river.csrf };
    for (const char of ['é', '☃', '🛠']) {
      const expected = 'UTF-8 chunk test ' + char + ' ok';
      const payload = Buffer.from(JSON.stringify({ op: 'draft_create', args: { kind: 'question', title: 'UTF8 ' + randomUUID(), body: expected, tags: ['test'] } }));
      const idx = payload.indexOf(Buffer.from(char));
      const r = await chunked('/blog/api/command', [payload.subarray(0, idx + 1), payload.subarray(idx + 1)], userHeaders);
      assert.equal(r.status, 200);
      assert.equal(r.body.body, expected);
    }
    const malformed = await chunked('/blog/api/command', [
      Buffer.from('{"op":"draft_create","args":{"kind":"question","title":"bad","body":"'),
      Buffer.from([0xed, 0xa0, 0x80]),
      Buffer.from('"}}'),
    ], userHeaders);
    assert.equal(malformed.status, 400);

    const exact = Buffer.from('{"actor":"unknown","pad":""}');
    const pad = 'x'.repeat(150000 - exact.length);
    const atLimit = Buffer.from(`{"actor":"unknown","pad":"${pad}"}`);
    assert.equal(atLimit.length, 150000);
    assert.equal((await chunked('/blog/auth/demo', [atLimit.subarray(0, 75000), atLimit.subarray(75000)])).status, 422);
    assert.equal((await chunked('/blog/auth/demo', [atLimit, Buffer.from(' ')])).status, 413);

    // Production startup refuses --demo, missing secrets, and sqlite backend.
    for (const [args, envExtra] of [
      [['server.mjs', '--demo'], {}],
      [['server.mjs'], { STORAGE_BACKEND: 'postgres' }],
      [['server.mjs'], { STORAGE_BACKEND: 'sqlite', GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'sec', SESSION_SECRET: 's'.repeat(40) }],
    ]) {
      const code = await new Promise((ok, no) => {
        const p = spawn(process.execPath, args, {
          cwd: new URL('../', import.meta.url),
          windowsHide: true,
          env: {
            ...process.env,
            NODE_ENV: 'production',
            PUBLIC_ORIGIN: 'https://community.example.test',
            POSTGREST_URL: 'http://127.0.0.1:55841',
            GITHUB_CLIENT_ID: '',
            GITHUB_CLIENT_SECRET: '',
            JWT_SECRET: '',
            SESSION_SECRET: '',
            ...envExtra,
          },
          stdio: 'ignore',
        });
        p.on('error', no);
        p.on('exit', ok);
      });
      assert.notEqual(code, 0);
    }
  } finally {
    await h.app.close();
  }
});

test('full lifecycle: editorial review, rejection note, scheduled publication, subscriptions, Q&A, moderation, export, deletion, maintenance', async () => {
  let clockMs = Date.parse('2026-12-22T12:00:00.000Z');
  const h = await startTestApp({ nowFn: () => new Date(clockMs) });
  try {
    const river = await h.login('river');
    const moss = await h.login('moss');
    const editor = await h.login('editor');
    const mod = await h.login('moderator');
    const admin = await h.login('admin');

    // 1. Subscriptions: Moss follows River and tag 'field-notes'.
    await h.bad(h.cmd(moss, 'follow_author', { id: 900002, enabled: true }), 422);
    await h.good(h.cmd(moss, 'follow_author', { id: 900001, enabled: true }));
    await h.good(h.cmd(moss, 'follow_tag', { tag: 'field-notes', enabled: true }));
    const subs = await h.good(h.q(moss, 'subscriptions'));
    assert.equal(subs.authors.length, 1);
    assert.deepEqual(subs.tags, ['field-notes']);

    // Following feed requires auth when anonymous.
    await h.bad(h.q({}, 'feed', { following: '1' }), 401);
    const followingFeed = await h.good(h.q(moss, 'feed', { following: '1' }));
    assert(followingFeed.some(p => p.author === 900001));
    assert(followingFeed.some(p => p.tags.includes('field-notes')));

    // 2. Editorial review + rejection note + scheduling + due publish + record refs validation.
    await h.bad(h.cmd(river, 'draft_create', {
      kind: 'article', title: 'Bad ref test', body: 'Body', tags: ['test'], refs: ['invalid:ref'],
    }), 422);
    const artDraft = await h.good(h.cmd(river, 'draft_create', {
      kind: 'article',
      title: 'Measured Hook Benchmarks',
      body: '## Setup\nDetails here.\n\n## Findings\nNumbers here.',
      tags: ['field-notes', 'hooks'],
      refs: ['build:runbook-first', 'trial:client-deployment-v1'],
    }));
    assert.deepEqual(artDraft.refs, ['build:runbook-first', 'trial:client-deployment-v1']);
    await h.bad(h.q(moss, 'draft', { id: artDraft.id }), 404);
    await h.bad(h.cmd(river, 'publish', { id: artDraft.id, version: artDraft.version }), 403);
    await h.bad(h.cmd(river, 'schedule', { id: artDraft.id, version: artDraft.version, scheduled_for: '2026-12-22T14:00:00.000Z' }), 403);

    const submitted = await h.good(h.cmd(river, 'submit', { id: artDraft.id, version: artDraft.version }));
    await h.bad(h.cmd(mod, 'publish', { id: artDraft.id, version: submitted.version }), 404);

    // Editor returns draft with feedback note.
    const rejected = await h.good(h.cmd(editor, 'reject', { id: artDraft.id, version: submitted.version, reason: 'Add baseline runtime comparison.' }));
    assert.equal(rejected.state, 'rejected');
    assert.equal(rejected.review_note, 'Add baseline runtime comparison.');
    const riverNotifs = await h.good(h.q(river, 'notifications'));
    assert(riverNotifs.some(n => n.message.includes('Add baseline runtime comparison.')));

    // River revises, re-submits, editor schedules and tests unschedule + re-schedule.
    const revised = await h.good(h.cmd(river, 'draft_save', {
      id: artDraft.id,
      version: rejected.version,
      title: 'Measured Hook Benchmarks v2',
      body: '## Setup\nWith baseline.\n\n## Findings\nDelta +12%.',
      tags: ['field-notes', 'hooks'],
    }));
    assert.equal(revised.review_note, '');
    const resubmitted = await h.good(h.cmd(river, 'submit', { id: artDraft.id, version: revised.version }));

    // Past timestamp refused.
    await h.bad(h.cmd(editor, 'schedule', { id: artDraft.id, version: resubmitted.version, scheduled_for: '2026-12-22T11:00:00.000Z' }), 422);

    const scheduled = await h.good(h.cmd(editor, 'schedule', { id: artDraft.id, version: resubmitted.version, scheduled_for: '2026-12-22T13:00:00.000Z' }));
    assert.equal(scheduled.state, 'scheduled');
    assert((await h.good(h.q(editor, 'admin'))).scheduled.some(d => d.id === artDraft.id));

    const unscheduled = await h.good(h.cmd(editor, 'unschedule', { id: artDraft.id, version: scheduled.version }));
    assert.equal(unscheduled.state, 'private');
    const resub2 = await h.good(h.cmd(river, 'submit', { id: artDraft.id, version: unscheduled.version }));
    const sched2 = await h.good(h.cmd(editor, 'schedule', { id: artDraft.id, version: resub2.version, scheduled_for: '2026-12-22T13:00:00.000Z' }));
    assert.equal(sched2.state, 'scheduled');

    // Before scheduled time, publish_due publishes nothing.
    let dueRes = await h.store.rpc('maintenance', { op: 'publish_due', args: {} }, null, true);
    assert.deepEqual(dueRes, { published: [], failed: [] });

    // Advance clock past 13:00 UTC -> publish_due publishes atomically and notifies Moss (follower) once!
    clockMs = Date.parse('2026-12-22T13:05:00.000Z');
    dueRes = await h.store.rpc('maintenance', { op: 'publish_due', args: {} }, null, true);
    assert.equal(dueRes.published.length, 1);
    const pubId = dueRes.published[0];
    const pubThread = await h.good(h.q({}, 'thread', { id: pubId }));
    assert.equal(pubThread.post.slug, 'measured-hook-benchmarks-v2');

    // Moss received a single deduplicated follower notification (even though Moss follows BOTH River and #field-notes).
    const mossNotifs = await h.good(h.q(moss, 'notifications'));
    const followerNotifs = mossNotifs.filter(n => n.post_id === pubId);
    assert.equal(followerNotifs.length, 1);
    const mossSession = await h.good(h.raw('/blog/api/session', moss));
    assert(mossSession.user.unread_notifications >= 1);

    // Mark all read clears unread count.
    const bulkRead = await h.good(h.cmd(moss, 'read_all_notifications', {}));
    assert(bulkRead.count >= 1);
    assert.equal((await h.good(h.raw('/blog/api/session', moss))).user.unread_notifications, 0);

    // 3. Edit published post + publication history + stale edit 409.
    const editDraft = await h.good(h.cmd(river, 'draft_create', {
      post_id: pubId, kind: 'article', title: 'Measured Hook Benchmarks v3', body: 'Updated body', tags: ['hooks'],
    }));
    const staleDraft = await h.good(h.cmd(river, 'draft_create', {
      post_id: pubId, kind: 'article', title: 'Stale title', body: 'Stale body', tags: ['hooks'],
    }));
    assert.equal((await h.good(h.q({}, 'thread', { id: pubId }))).post.title, 'Measured Hook Benchmarks v2');
    const esub = await h.good(h.cmd(river, 'submit', { id: editDraft.id, version: editDraft.version }));
    await h.good(h.cmd(editor, 'publish', { id: editDraft.id, version: esub.version }));
    const hist = await h.good(h.q(river, 'history', { id: pubId }));
    assert.equal(hist.length, 2);
    await h.bad(h.q(moss, 'history', { id: pubId }), 404);
    const ssub = await h.good(h.cmd(river, 'submit', { id: staleDraft.id, version: staleDraft.version }));
    await h.bad(h.cmd(editor, 'publish', { id: staleDraft.id, version: ssub.version }), 409);

    // 4. Q&A, votes, idempotent concurrency, saves, watches.
    const qDraft = await h.good(h.cmd(river, 'draft_create', { kind: 'question', title: 'Question for test', body: 'How?', tags: ['questions'] }));
    const qPub = await h.good(h.cmd(river, 'publish', { id: qDraft.id, version: qDraft.version }));
    const aDraft = await h.good(h.cmd(moss, 'draft_create', { kind: 'answer', parent_id: qPub.id, title: 'Answer for test', body: 'Like this.', tags: ['questions'] }));
    const aPub = await h.good(h.cmd(moss, 'publish', { id: aDraft.id, version: aDraft.version }));
    await h.good(h.cmd(river, 'accept', { id: qPub.id, answer_id: aPub.id }));
    await h.bad(h.cmd(moss, 'accept', { id: qPub.id, answer_id: aPub.id }), 403);

    const voteKey = randomUUID();
    await Promise.all(Array.from({ length: 4 }, () => h.good(h.cmd(moss, 'vote', { id: qPub.id, target: 'post', value: 1 }, voteKey))));
    assert.equal((await h.good(h.q({}, 'thread', { id: qPub.id }))).post.score, 1);
    await h.bad(h.cmd(moss, 'vote', { id: qPub.id, target: 'post', value: -1 }, voteKey), 409);
    await h.bad(h.cmd(river, 'vote', { id: qPub.id, target: 'post', value: 1 }), 403);

    // 5. Moderation, role separation, hide/restore cascade.
    await h.bad(h.cmd(editor, 'moderate', { id: qPub.id, action: 'hide', reason: 'Not allowed' }), 403);
    await h.good(h.cmd(mod, 'moderate', { id: qPub.id, action: 'hide', reason: 'Moderation check' }));
    await h.bad(h.q({}, 'thread', { id: qPub.id }), 404);
    await h.bad(h.q({}, 'thread', { id: aPub.id }), 404);
    await h.bad(h.raw(`/blog/${qPub.id}`), 404); // Never leaks slug of hidden post.
    await h.good(h.cmd(mod, 'moderate', { id: qPub.id, action: 'restore', reason: 'Restored after review' }));
    assert.equal((await h.good(h.q({}, 'thread', { id: qPub.id }))).post.id, qPub.id);

    // Suspended author's scheduled draft safely fails on publish_due instead of publishing.
    const suspDraft = await h.good(h.cmd(moss, 'draft_create', { kind: 'discussion', title: 'Will be blocked', body: 'Body', tags: ['discussion'] }));
    await h.good(h.cmd(moss, 'schedule', { id: suspDraft.id, version: suspDraft.version, scheduled_for: '2026-12-22T14:00:00.000Z' }));
    await h.good(h.cmd(mod, 'moderate', { id: 900002, action: 'suspend', reason: 'Temporary test suspension' }));
    await h.bad(h.q(moss, 'me'), 401);
    clockMs = Date.parse('2026-12-22T14:05:00.000Z');
    const failDue = await h.store.rpc('maintenance', { op: 'publish_due', args: {} }, null, true);
    assert.deepEqual(failDue, { published: [], failed: [suspDraft.id] });
    await h.good(h.cmd(mod, 'moderate', { id: 900002, action: 'unsuspend', reason: 'Restore member' }));

    // 6. Data export & confirmed self-service account deletion.
    const moss2 = await h.login('moss');
    const exp = await h.raw('/blog/api/export', moss2);
    assert.equal(exp.status, 200);
    assert.match(exp.headers.get('content-disposition'), /attachment; filename="buildguild-community-export\.json"/);
    assert.equal(exp.body.member.id, 900002);
    assert(exp.body.posts.length >= 1);
    assert(!exp.body.drafts.some(d => d.author !== 900002));

    // Staff cannot self-delete; member requires exact login confirmation.
    await h.bad(h.cmd(admin, 'delete_account', { confirm_login: 'demo-admin' }), 403);
    await h.bad(h.cmd(moss2, 'delete_account', { confirm_login: 'DEMO-MOSS' }), 422);

    const delRes = await h.raw('/blog/api/command', {
      ...moss2,
      method: 'POST',
      data: { op: 'delete_account', args: { confirm_login: 'demo-moss' } },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.deleted, true);
    assert(delRes.headers.get('set-cookie').includes('Max-Age=0'));
    await h.bad(h.q(moss2, 'me'), 401);

    // Public profile shows tombstoned former member and empty activity; published post remains readable.
    const mossProf = await h.good(h.q({}, 'profile', { id: 900002 }));
    assert.equal(mossProf.name, 'Former member');
    assert.equal(mossProf.deleted, true);
    assert.deepEqual(mossProf.posts, []);
    assert.equal((await h.good(h.q({}, 'thread', { id: aPub.id }))).post.name, 'Former member');

    // Re-signing in restores the account with clean defaults.
    const mossRestored = await h.login('moss');
    const restoredMe = await h.good(h.q(mossRestored, 'me'));
    assert.equal(restoredMe.deleted_at, null);
    assert.equal(restoredMe.name, 'demo-moss');

    // 7. Maintenance cleanup prunes old receipts & expired sessions.
    clockMs = Date.parse('2027-02-15T12:00:00.000Z');
    const cleaned = await h.store.rpc('maintenance', { op: 'cleanup', args: { receipt_retention_days: 30 } }, null, true);
    assert(cleaned.sessions_deleted >= 1);
    assert(cleaned.receipts_deleted >= 1);
  } finally {
    await h.app.close();
  }
});

test('file-backed SQLite store persists identical snapshot across reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-community-sqlite-'));
  const dbPath = join(dir, 'community.sqlite');
  try {
    const h1 = await startTestApp({ dbPath, seed: true });
    const river = await h1.login('river');
    const d = await h1.good(h1.cmd(river, 'draft_create', { kind: 'discussion', title: 'Restart persistence check', body: 'Survives restart', tags: ['building'] }));
    await h1.good(h1.cmd(river, 'publish', { id: d.id, version: d.version }));
    const snapBefore = h1.store.snapshot();
    await h1.app.close();

    const h2 = await startTestApp({ dbPath, seed: false });
    const snapAfter = h2.store.snapshot();
    assert.equal(snapBefore, snapAfter);
    const feed = await h2.good(h2.q({}, 'feed', { q: 'Restart persistence' }));
    assert.equal(feed.length, 1);
    assert.equal(feed[0].slug, 'restart-persistence-check');
    await h2.app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
