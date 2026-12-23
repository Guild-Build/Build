import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { excerpt, extractHeadings, markdown, readingTime, safeNext, slugify, validateConfig } from '../lib/core.mjs';
import { challenge, OAuthStates } from '../lib/auth.mjs';
import { createAuthBridge, verifySignedSessionCookie } from '../lib/auth-bridge.mjs';

test('rich safe Markdown renders constructs while blocking XSS and unsafe URLs', () => {
  assert(!markdown('<script>alert(1)</script>').includes('<script>'));
  assert(!markdown('<img src=x onerror=alert(1)>').includes('<img'));
  assert(!markdown('![alt](https://evil.test/tracker.png)').includes('<img'));
  assert(!markdown('[click](javascript:alert(1))').includes('href="javascript:'));
  assert(!markdown('[http](http://insecure.example)').includes('href="http://'));
  assert(!markdown('[x](https://example.test/" onmouseover="evil)').includes('onmouseover="'));

  const rendered = markdown([
    '# Heading One',
    '## Heading One',
    'Paragraph with **bold**, *italic*, ~~strike~~, and `**literal** [x](https://a.test)`.',
    '',
    '- First item',
    '- Second [link](https://buildguild.gg/builds/)',
    '',
    '1. Step one',
    '2. Step two',
    '',
    '> Quoted wisdom',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '---',
    '',
    '```js',
    'const x = 1 < 2;',
    '```',
  ].join('\n'));

  assert(rendered.includes('<h2 id="heading-one">Heading One</h2>'));
  assert(rendered.includes('<h3 id="heading-one-2">Heading One</h3>'));
  assert(rendered.includes('<strong>bold</strong>'));
  assert(rendered.includes('<em>italic</em>'));
  assert(rendered.includes('<del>strike</del>'));
  assert(rendered.includes('<code>**literal** [x](https://a.test)</code>'));
  assert(rendered.includes('<ul><li>First item</li><li>Second <a href="https://buildguild.gg/builds/" rel="nofollow ugc noreferrer">link</a></li></ul>'));
  assert(rendered.includes('<ol><li>Step one</li><li>Step two</li></ol>'));
  assert(rendered.includes('<blockquote><p>Quoted wisdom</p></blockquote>'));
  assert(rendered.includes('<div class="table-wrap"><table><thead><tr><th>Col A</th><th>Col B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></div>'));
  assert(rendered.includes('<hr>'));
  assert(rendered.includes('<pre><code class="language-js">const x = 1 &lt; 2;</code></pre>'));

  // Unsafe fence language attribute injection must be stripped.
  assert(!markdown('```js" onclick="evil\nhi\n```').includes('onclick'));

  const headings = extractHeadings('# Intro\n## Details\n## Details');
  assert.deepEqual(headings.map(h => h.id), ['intro', 'details', 'details-2']);
});

test('slugify, excerpt, readingTime, and safeNext behave deterministically', () => {
  assert.equal(slugify('Hello, BuildGuild! 2026 — Café'), 'hello-buildguild-2026-cafe');
  assert.equal(slugify('!!!'), 'post');
  assert(slugify('a'.repeat(120)).length <= 80);
  assert.equal(excerpt('Short note', 50), 'Short note');
  assert(excerpt('word '.repeat(60), 40).endsWith('…'));
  assert.equal(readingTime('word '.repeat(450)).minutes, 3);

  for (const bad of ['//evil', 'https://evil', '/\\evil', '/blog/auth/callback', '/blog/auth/login', '/blog/api/export', '/blog/assets/app.mjs', '/blog/health', '/blog/../auth/login']) {
    assert.equal(safeNext(bad), '/blog');
  }
  assert.equal(safeNext('/blog/12/my-post'), '/blog/12/my-post');
});

test('validateConfig enforces loopback demo and PostgreSQL-only production rules', () => {
  const secret = 'a'.repeat(40);
  assert.throws(() => validateConfig({ mode: 'demo', nodeEnv: 'production', origin: 'http://127.0.0.1:55840', sessionSecret: secret, storageBackend: 'sqlite' }));
  assert.throws(() => validateConfig({ mode: 'production', nodeEnv: 'production', origin: 'https://buildguild.gg', sessionSecret: secret, storageBackend: 'postgres' }));
  assert.throws(() => validateConfig({
    mode: 'production', nodeEnv: 'production', storageBackend: 'sqlite',
    origin: 'https://buildguild.gg', sessionSecret: secret, githubClientId: 'id', githubClientSecret: 'sec',
  }));
  const okSqlite = validateConfig({ mode: 'demo', nodeEnv: 'development', storageBackend: 'sqlite', origin: 'http://127.0.0.1:55840', sessionSecret: secret });
  assert.equal(okSqlite.storageBackend, 'sqlite');
});

test('OAuth state, PKCE, expiry and replay fail safely', () => {
  const states = new OAuthStates();
  const s = states.create('/blog');
  const v = states.consume(s.state, s.state);
  assert.equal(s.challenge, challenge(v.verifier));
  assert.equal(v.next, '/blog');
  assert.throws(() => states.consume(s.state, s.state));

  const mismatch = states.create('/blog');
  assert.throws(() => states.consume(mismatch.state, 'wrong'));

  const expired = states.create('/blog');
  states.states.get(expired.state).expires = 0;
  assert.throws(() => states.consume(expired.state, expired.state));
});

test('auth bridge fails closed when disabled and verifies HMAC signed cookies when enabled', async () => {
  const secret = 's'.repeat(48);
  const sid = 'sess_1234567890abcdef';
  const sig = createHmac('sha256', secret).update(sid).digest('base64url');
  const validCookie = `${sid}.${sig}`;

  assert.equal(verifySignedSessionCookie(validCookie, secret), sid);
  assert.equal(verifySignedSessionCookie(`${sid}.tampered_${'a'.repeat(32)}`, secret), null);
  assert.equal(verifySignedSessionCookie('malformed', secret), null);
  assert.equal(verifySignedSessionCookie(validCookie, 'short'), null);

  const disabled = createAuthBridge();
  assert.equal(await disabled.resolve({ headers: { cookie: `bg_session=${validCookie}` } }), null);

  assert.throws(() => createAuthBridge({ mode: 'signed-cookie', secret: 'too-short' }));

  const enabled = createAuthBridge({
    mode: 'signed-cookie',
    secret,
    async resolveSessionId(id) {
      return id === sid ? { id: 900001, csrf: 'bridged-csrf-token' } : null;
    },
  });
  const resolved = await enabled.resolve({ headers: { cookie: `bg_session=${validCookie}` } });
  assert.deepEqual(resolved, { id: 900001, csrf: 'bridged-csrf-token', bridged: true });
  assert.equal(await enabled.resolve({ headers: { cookie: 'bg_session=bad.token' } }), null);
});
