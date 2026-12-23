// Real PostgreSQL 17 + PostgREST 14 CI test suite.
// Executed automatically by `node scripts/ci.mjs --postgres` (COMMUNITY_PG_CI=1).
// Skips cleanly during Dockerless `Build` CI runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { config, sql } from '../scripts/runtime.mjs';
import { jwt } from '../lib/auth.mjs';

const enabled = process.env.COMMUNITY_PG_CI === '1';

test('PostgreSQL + PostgREST closed-RPC lockdown, triggers, slugs, scheduling, and maintenance', { skip: !enabled }, async () => {
  const c = await config(false, { backend: 'postgres' });
  const base = c.origin;

  // Direct PostgREST table endpoints must remain closed.
  for (const path of ['/members', '/drafts', '/sessions', '/receipts', '/revisions', '/author_follows', '/tag_follows']) {
    const r = await fetch(c.api + path);
    assert([401, 404].includes(r.status), `${path}: ${r.status}`);
  }

  // Unauthenticated session/command/maintenance RPCs must fail closed.
  for (const [rpcName, body] of [
    ['session', { op: 'lookup', args: { token: 'x' } }],
    ['command', { op: 'profile', args: {}, key: randomUUID() }],
    ['maintenance', { op: 'publish_due', args: {} }],
  ]) {
    const r = await fetch(`${c.api}/rpc/${rpcName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 401, rpcName);
  }

  // Cross-schema content-profile request rejected.
  const priv = await fetch(`${c.api}/rpc/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-profile': 'private' },
    body: JSON.stringify({ op: 'me', args: {} }),
  });
  assert.equal(priv.status, 406);

  // Structural DB checks: zero schema privilege for bg_user, zero password columns, canonical slugs present.
  assert.equal((await sql("SELECT has_schema_privilege('bg_user','private','usage');")).trim(), 'f');
  assert.equal((await sql("SELECT count(*) FROM information_schema.columns WHERE table_schema='private' AND column_name LIKE '%password%';")).trim(), '0');
  assert.equal((await sql("SELECT count(*) FROM private.posts WHERE slug = '';")).trim(), '0');

  // Database triggers reject invalid answer parents and cross-post replies.
  await assert.rejects(sql("BEGIN; INSERT INTO private.posts(kind,parent_id,author,title,body) VALUES('answer',1,900001,'bad','bad'); ROLLBACK;"));
  await assert.rejects(sql("BEGIN; INSERT INTO private.comments(post_id,parent_id,author,body) VALUES(3,1,900001,'bad'); ROLLBACK;"));

  // Authenticated maintenance RPC via bg_auth succeeds.
  const maint = await fetch(`${c.api}/rpc/maintenance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + jwt(c.jwtSecret, 'bg_auth') },
    body: JSON.stringify({ op: 'publish_due', args: {} }),
  });
  assert.equal(maint.status, 200);

  // Live HTTP canonical redirect & feeds over PostgreSQL backend.
  const r1 = await fetch(base + '/blog/1', { redirect: 'manual' });
  assert.equal(r1.status, 301);
  assert.match(r1.headers.get('location'), /^\/blog\/1\/[a-z0-9-]+$/);
  assert.equal((await fetch(base + '/blog/feed.xml')).status, 200);
  assert.equal((await fetch(base + '/blog/sitemap.xml')).status, 200);
});
