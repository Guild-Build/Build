// Unit + HTTP end-to-end tests for Personal IP protection, scoped Personal Agent Tokens,
// private-draft-only capture, secret refusal, and clean Agent Markdown / JSON endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DEFAULT_MEMBER_LICENSE, ipRightsObject, normalizeLicense, redactLocalPaths, scanForSecretsAndLeaks } from '../lib/ip-guard.mjs';
import { createApp } from '../server.mjs';
import { createSqliteStore } from '../lib/sqlite-store.mjs';

async function startTestApp() {
  const sessionSecret = 'a'.repeat(48);
  const store = createSqliteStore({ dbPath: ':memory:', seed: true });
  const probe = createApp({
    config: { mode: 'demo', nodeEnv: 'development', storageBackend: 'sqlite', origin: 'http://127.0.0.1:0', sessionSecret, instance: 'agent-ip-test' },
    store,
    duePublishIntervalMs: 0,
  });
  await new Promise(ok => probe.server.listen(0, '127.0.0.1', ok));
  const { port } = probe.server.address();
  const base = `http://127.0.0.1:${port}`;
  await new Promise(ok => probe.server.close(ok));
  const app = createApp({
    config: { mode: 'demo', nodeEnv: 'development', storageBackend: 'sqlite', origin: base, sessionSecret, instance: 'agent-ip-test' },
    store,
    duePublishIntervalMs: 0,
  });
  await new Promise(ok => app.server.listen(port, '127.0.0.1', ok));

  async function raw(path, { cookie = '', csrf, token = '', method = 'GET', data, headers = {}, redirect = 'manual' } = {}) {
    const r = await fetch(base + path, {
      method,
      redirect,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(method === 'POST' ? { 'content-type': 'application/json', ...(cookie ? { origin: base } : {}), 'idempotency-key': randomUUID() } : {}),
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
    const r = await raw('/blog/auth/demo', { method: 'POST', data: { actor }, headers: { origin: base } });
    assert.equal(r.status, 200);
    return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.body.csrf };
  }

  const good = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  return { app, store, base, raw, login, good };
}

test('ip-guard blocks credentials/tokens, flags local paths & emails, and redacts home directories', () => {
  assert.equal(DEFAULT_MEMBER_LICENSE, 'All-Rights-Reserved');
  assert.equal(normalizeLicense('all-rights-reserved'), 'All-Rights-Reserved');
  assert.equal(normalizeLicense('cc-by-4.0'), 'CC-BY-4.0');
  assert.equal(normalizeLicense('apache-2.0'), 'Apache-2.0');
  assert.equal(normalizeLicense('WTFPL', null), null);

  const clean = scanForSecretsAndLeaks('Measured hook latency dropped from 420ms to 18ms across 50 runs.');
  assert.equal(clean.ok, true);
  assert.equal(clean.blockers.length, 0);
  assert.equal(clean.warnings.length, 0);

  const leak = scanForSecretsAndLeaks('Key sk-ant-api03-1234567890abcdef1234567890 and ghp_abcdefghijklmnopqrstuvwxyz123456');
  assert.equal(leak.ok, false);
  assert(leak.blockers.some(b => b.code === 'anthropic_key'));
  assert(leak.blockers.some(b => b.code === 'github_token'));

  const patLeak = scanForSecretsAndLeaks('Token bg_pat_abcdefghijklmnopqrstuvwxyz1234567890');
  assert.equal(patLeak.ok, false);
  assert(patLeak.blockers.some(b => b.code === 'hearth_token'));

  const pathAdv = scanForSecretsAndLeaks('Ran from /Users/alice/secret-client/app.mjs and emailed dev@company.example');
  assert.equal(pathAdv.ok, true);
  assert(pathAdv.warnings.some(w => w.code === 'local_unix_path'));
  assert(pathAdv.warnings.some(w => w.code === 'email_address'));
  assert.equal(redactLocalPaths('/Users/alice/project/a.js'), '~/project/a.js');

  const rights = ipRightsObject({ name: 'River Chen', license: 'All-Rights-Reserved', ai_assisted: true });
  assert.equal(rights.copyright_holder, 'River Chen');
  assert.equal(rights.redistribution_allowed, false);
  assert.equal(rights.ai_training_allowed, false);
  assert.equal(rights.ai_assisted, true);
});

test('HTTP end-to-end: Personal IP defaults, scoped draft-only Agent Tokens, secret refusal, and clean .md/Agent JSON', async () => {
  const h = await startTestApp();
  try {
    const river = await h.login('river');

    // 1. Mint a Personal Agent Token in browser session.
    const tokRes = await h.good(h.raw('/blog/api/tokens', {
      ...river, method: 'POST', data: { name: 'Local Claude Code', expires_days: 30 },
    }));
    assert(tokRes.token.startsWith('bg_pat_'));
    assert.deepEqual(tokRes.meta.scopes, ['read', 'draft:write']);

    // Listing tokens never returns the raw token or hash.
    const listRes = await h.good(h.raw('/blog/api/tokens', river));
    assert.equal(listRes.tokens.length, 1);
    assert.equal(listRes.tokens[0].token, undefined);
    assert.equal(listRes.tokens[0].token_hash, undefined);

    // 2. Agent can pull cards & fetch clean Markdown + JSON (including by KN source_id!).
    const agentDraw = await h.good(h.raw('/blog/api/agent/draw?pool=kn&count=1', { token: tokRes.token }));
    assert.equal(agentDraw.cards.length, 1);
    assert(agentDraw.cards[0].md_url.endsWith('.md'));
    assert.equal(agentDraw.cards[0].ip_rights.license, 'CC-BY-4.0');

    const knJson = await h.good(h.raw('/blog/api/agent/posts/KN-DEMO-01', { token: tokRes.token }));
    assert.equal(knJson.post.source_id, 'KN-DEMO-01');
    assert.equal(knJson.ip_rights.license, 'CC-BY-4.0');

    const mdRedir = await h.raw('/blog/1.md');
    assert.equal(mdRedir.status, 301);
    assert(mdRedir.headers.get('location').endsWith('.md'));

    const mdDoc = await h.raw(mdRedir.headers.get('location'));
    assert.equal(mdDoc.status, 200);
    assert.match(mdDoc.headers.get('content-type'), /text\/markdown/);
    assert(mdDoc.text.includes('copyright_holder:'));
    assert(mdDoc.text.includes('license: "All-Rights-Reserved"'));
    assert(mdDoc.text.includes('## Equip & Verify'));

    // Content negotiation: Accept: text/markdown on canonical URL serves clean Markdown too.
    const canonPath = mdRedir.headers.get('location').slice(0, -3);
    const mdAccept = await h.raw(canonPath, { headers: { accept: 'text/markdown' } });
    assert.equal(mdAccept.status, 200);
    assert.match(mdAccept.headers.get('content-type'), /text\/markdown/);

    // 3. Agent draft endpoint refuses unauthenticated requests and refuses secret leaks (422).
    const noAuth = await h.raw('/blog/api/agent/drafts', { method: 'POST', data: { title: 'Hi', body: 'Body' } });
    assert.equal(noAuth.status, 401);

    const secretBlocked = await h.raw('/blog/api/agent/drafts', {
      method: 'POST',
      token: tokRes.token,
      data: {
        title: 'Accidental key dump',
        body: 'Leaked key sk-ant-api03-1234567890abcdef1234567890 here.',
      },
    });
    assert.equal(secretBlocked.status, 422);
    assert.match(secretBlocked.body.error, /Blocked potential secret/i);

    // 4. Agent creates a PRIVATE draft ONLY — defaults to All-Rights-Reserved + ai_assisted: true!
    const created = await h.good(h.raw('/blog/api/agent/drafts', {
      method: 'POST',
      token: tokRes.token,
      data: {
        kind: 'article',
        title: 'Session finding: scoped git diff cuts hook latency 14x',
        body: '## Context\nMeasured on ~/repo/monorepo.\n\n## Observed Delta\n420ms -> 28ms across 30 runs.',
        tags: ['field-notes', 'hooks'],
        refs: ['build:measured-delivery'],
      },
    }));
    assert.equal(created.state, 'private');
    assert.equal(created.license, 'All-Rights-Reserved');
    assert.equal(created.ai_assisted, true);
    assert.equal(created.edit_url, `${h.base}/blog/draft/${created.id}`);

    // Verify the draft is NOT in the public feed and Bearer token CANNOT call /blog/api/command to publish!
    const feed = await h.good(h.raw('/blog/api/agent/feed?q=scoped+git+diff'));
    assert.equal(feed.items.length, 0);

    const illegalPublish = await h.raw('/blog/api/command', {
      method: 'POST',
      token: tokRes.token,
      headers: { origin: h.base },
      data: { op: 'publish', args: { id: created.id, version: created.version } },
    });
    assert.equal(illegalPublish.status, 401, 'Bearer agent token must never access /blog/api/command');

    // 5. Human reviews & publishes a CC-BY-4.0 discussion in browser, and HTML reading page shows IP + Agent box with zero inline style=.
    const dDraft = await h.good(h.raw('/blog/api/command', {
      ...river, method: 'POST',
      data: {
        op: 'draft_create',
        args: {
          kind: 'discussion',
          title: 'Personal IP verification discussion',
          body: 'Testing default All-Rights-Reserved then opt-in CC-BY-4.0.',
          tags: ['building'],
          license: 'CC-BY-4.0',
          ai_assisted: true,
        },
      },
    }));
    assert.equal(dDraft.license, 'CC-BY-4.0');
    assert.equal(dDraft.ai_assisted, true);

    const dPub = await h.good(h.raw('/blog/api/command', {
      ...river, method: 'POST',
      data: { op: 'publish', args: { id: dDraft.id, version: dDraft.version } },
    }));
    const pubHtml = await h.raw(`/blog/${dPub.id}/${dPub.slug}`);
    assert.equal(pubHtml.status, 200);
    assert(pubHtml.text.includes('Personal IP &amp; License'));
    assert(pubHtml.text.includes('CC-BY-4.0'));
    assert(pubHtml.text.includes('Agent-assisted'));
    assert(pubHtml.text.includes('class="post-agent-bar"'));
    assert(pubHtml.text.includes('id="agent-modal"'));
    assert(pubHtml.text.indexOf('class="post-agent-bar"') < pubHtml.text.indexOf('class="reading-ledger"'), 'Agent bar must appear above reading ledger at top of post');
    assert(pubHtml.text.includes('https://creativecommons.org/licenses/by/4.0/'));
    assert(!/style="/.test(pubHtml.text), 'Reading page must emit zero inline style attributes under strict CSP');

    const indexHtml = await h.raw('/blog');
    assert.equal(indexHtml.status, 200);
    assert(indexHtml.text.includes('id="agent-dock"'));
    assert(indexHtml.text.indexOf('id="agent-dock"') < indexHtml.text.indexOf('id="draw-stage"'), 'Agent dock must sit at top above Hearth Draw');
    assert(indexHtml.text.includes('id="agent-modal"'));
    assert(!/style="/.test(indexHtml.text), 'Index page must emit zero inline style attributes under strict CSP');

    // 6. Revoking token immediately blocks further agent writes.
    await h.good(h.raw('/blog/api/tokens/revoke', {
      ...river, method: 'POST', data: { id: tokRes.meta.id },
    }));
    const afterRevoke = await h.raw('/blog/api/agent/drafts', {
      method: 'POST', token: tokRes.token, data: { title: 'After revoke', body: 'Should fail' },
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await h.app.close();
  }
});
