import http from 'node:http';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, config as loadLocalConfig } from './scripts/runtime.mjs';
import { escapeHTML as e, excerpt, safeNext, validateConfig } from './lib/core.mjs';
import { equal, OAuthStates, random } from './lib/auth.mjs';
import { createAuthBridge, parseCookies } from './lib/auth-bridge.mjs';
import { loadCatalog } from './lib/catalog.mjs';
import { createStore } from './lib/storage.mjs';
import { atomFeed, canonicalPath, jsonFeed, llmsTxt, postToAgentMarkdown, rssFeed, sitemapXml } from './lib/feeds.mjs';
import { feedHTML, page, profileHTML, threadHTML, threadJsonLd } from './lib/views.mjs';
import { DEFAULT_MEMBER_LICENSE, ipRightsObject, normalizeLicense, scanForSecretsAndLeaks } from './lib/ip-guard.mjs';
import { computeForgePower } from './lib/rarity.mjs';
import { assets } from './lib/static-assets.mjs';

const QUERIES = new Set([
  'feed', 'draw', 'thread', 'profile', 'tags', 'sitemap', 'stats',
  'me', 'collection', 'writing', 'draft', 'saved', 'notifications', 'subscriptions', 'admin', 'history', 'export',
]);

const COMMANDS = new Set([
  'draft_create', 'draft_save', 'submit', 'schedule', 'unschedule', 'publish', 'reject',
  'comment', 'comment_edit', 'comment_withdraw', 'vote', 'save', 'watch', 'accept', 'withdraw', 'report',
  'profile', 'read_notification', 'read_all_notifications', 'follow_author', 'follow_tag', 'delete_account', 'moderate',
]);

const DEMO_ACTORS = {
  river: [900001, 'demo-river'],
  moss: [900002, 'demo-moss'],
  editor: [900003, 'demo-editor'],
  moderator: [900004, 'demo-moderator'],
  admin: [900005, 'demo-admin'],
};

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

async function body(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 150000) throw Object.assign(Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  // Network chunks need not end at Unicode boundaries. Bound raw bytes first,
  // then decode once, rejecting malformed UTF-8 instead of storing replacements.
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
  } catch {
    throw Object.assign(Error('Invalid UTF-8'), { status: 400 });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(Error('Invalid JSON'), { status: 400 });
  }
}

export function createApp({
  config: rawConfig,
  store: injectedStore = null,
  authBridge: injectedBridge = null,
  catalog: injectedCatalog = null,
  duePublishIntervalMs = 30000,
} = {}) {
  const c = validateConfig(rawConfig);
  const demo = c.mode === 'demo';
  const origin = new URL(c.origin);
  const store = injectedStore || createStore(c);
  const authBridge = injectedBridge || createAuthBridge({ mode: 'disabled' });
  const catalog = injectedCatalog || loadCatalog();
  const states = new OAuthStates();
  const rates = new Map();
  const viewSeen = new Map();
  const VIEW_TTL_MS = 3600000;
  const VIEW_MAX_ENTRIES = 10000;
  const cookieName = demo ? 'bg_demo_session' : '__Host-bg_community';
  const tokenHash = s => createHmac('sha256', c.sessionSecret).update(s).digest('hex');

  function shouldRecordView(req, user, postId) {
    const now = Date.now();
    const actorKey = user ? `u:${user.id}` : `ip:${req.socket.remoteAddress || 'anon'}`;
    const key = `${actorKey}:${postId}`;
    const prev = viewSeen.get(key);
    if (prev && now - prev < VIEW_TTL_MS) return false;
    if (viewSeen.size >= VIEW_MAX_ENTRIES) {
      for (const [k, ts] of viewSeen) {
        if (now - ts >= VIEW_TTL_MS) viewSeen.delete(k);
        if (viewSeen.size < VIEW_MAX_ENTRIES) break;
      }
      if (viewSeen.size >= VIEW_MAX_ENTRIES) {
        const oldest = viewSeen.keys().next().value;
        if (oldest !== undefined) viewSeen.delete(oldest);
      }
    }
    viewSeen.set(key, now);
    return true;
  }

  let lastDueCheck = 0;
  async function maybePublishDue() {
    if (duePublishIntervalMs <= 0) return;
    const now = Date.now();
    if (now - lastDueCheck < duePublishIntervalMs) return;
    lastDueCheck = now;
    try {
      await store.rpc('maintenance', { op: 'publish_due', args: {} }, null, true);
    } catch {
      // Non-fatal on read path; explicit scripts/maintenance.mjs handles operator retries.
    }
  }

  function getCookie(req, name) {
    return parseCookies(req.headers.cookie || '').get(name) || '';
  }

  function setCookie(res, name, value, maxAge = 28800) {
    res.setHeader('Set-Cookie', `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${demo ? '' : '; Secure'}`);
  }

  async function resolveSession(req) {
    const token = getCookie(req, cookieName);
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
      const localUser = await store.rpc('session', { op: 'lookup', args: { token: tokenHash(token) } }, null, true);
      if (localUser) return localUser;
    }
    return authBridge.resolve(req);
  }

  async function resolveAgentToken(req) {
    const auth = String(req.headers.authorization || '');
    const m = /^Bearer\s+(bg_pat_[A-Za-z0-9_-]{32,64})$/.exec(auth.trim());
    if (!m) return null;
    return store.rpc('session', { op: 'token_lookup', args: { token_hash: tokenHash(m[1]) } }, null, true);
  }

  function agentCardSummary(p) {
    const resolved = catalog.resolvePostRefs(p);
    const canon = canonicalPath(p);
    return {
      id: p.id,
      source_id: p.source_id || null,
      source_kind: p.source_kind || 'community',
      source_stage: p.source_stage || '',
      kind: p.kind,
      title: p.title,
      digest: p.source_digest || excerpt(p.body, 200),
      author: p.name,
      created: p.created,
      rarity: p.rarity,
      rarity_label: p.rarity_label,
      forge_power: p.forge_power,
      score: p.score,
      replies: p.replies,
      views: p.views,
      tags: p.tags || [],
      refs: p.refs || [],
      equip_commands: catalog.equipCommands(resolved) || null,
      ip_rights: ipRightsObject(p),
      url: c.origin + canon,
      md_url: c.origin + canon + '.md',
    };
  }

  async function login(res, id, loginName) {
    const token = random();
    const csrf = random();
    await store.rpc('session', { op: 'create', args: { id, login: loginName, token: tokenHash(token), csrf } }, null, true);
    setCookie(res, cookieName, token);
    return { csrf };
  }

  function send(res, status, data, type = 'application/json', extraHeaders = {}, headOnly = false) {
    const payload = type === 'application/json' || type === 'application/feed+json' ? JSON.stringify(data) : data;
    const buf = Buffer.from(payload, 'utf8');
    res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'content-length': buf.length, ...extraHeaders });
    res.end(headOnly ? undefined : buf);
  }

  function redirect(res, location, status = 303) {
    res.writeHead(status, { location });
    res.end();
  }

  function requireOrigin(req) {
    if (req.headers.origin !== c.origin || req.headers['sec-fetch-site'] === 'cross-site') {
      throw Object.assign(Error('Same-origin request required'), { status: 403 });
    }
  }

  function checkRate(req, path) {
    if (!path.startsWith('/blog/auth') && req.method !== 'POST') return;
    const key = req.socket.remoteAddress || 'unknown';
    const now = Math.floor(Date.now() / 60000);
    const r = rates.get(key);
    const count = r?.minute === now ? r.count + 1 : 1;
    rates.set(key, { minute: now, count });
    if (count > 600) throw Object.assign(Error('Please slow down'), { status: 429 });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', CSP);

    try {
      const hasForwarding = Object.keys(req.headers).some(k => k === 'forwarded' || k.startsWith('x-forwarded-'));
      if (req.headers.host !== origin.host || hasForwarding) {
        throw Object.assign(Error('Invalid host or forwarding headers'), { status: 403 });
      }
      if (demo && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
        throw Object.assign(Error('Loopback required'), { status: 403 });
      }
      if (req.url.length > 4096) throw Object.assign(Error('URL too long'), { status: 414 });

      const url = new URL(req.url, c.origin);
      const path = url.pathname;
      checkRate(req, path);

      const isHead = req.method === 'HEAD';
      // Health check (collision-free /blog/health plus /health alias for standalone container probes).
      if ((path === '/blog/health' || path === '/health') && ['GET', 'HEAD'].includes(req.method)) {
        await store.rpc('query', { op: 'feed', args: { limit: 1 } });
        return send(res, 200, {
          status: 'ready',
          mode: c.mode,
          backend: store.backend,
          ...(demo ? { pid: process.pid, instance: c.instance } : {}),
        }, 'application/json', {}, isHead);
      }

      // Scoped static assets (/blog/assets/*).
      if (assets.has(path) && ['GET', 'HEAD'].includes(req.method)) {
        const [file, type] = assets.get(path);
        const bytes = await readFile(resolve(root, file));
        res.writeHead(200, { 'content-type': type, 'content-length': bytes.length });
        res.end(req.method === 'HEAD' ? undefined : bytes);
        return;
      }

      // Demo actor switcher (loopback demo mode only; 404 in production).
      if (path === '/blog/auth/demo' && req.method === 'POST') {
        if (!demo) throw Object.assign(Error('Not found'), { status: 404 });
        requireOrigin(req);
        const data = await body(req);
        if (!Object.hasOwn(DEMO_ACTORS, data.actor)) {
          throw Object.assign(Error('Unknown demo actor'), { status: 422 });
        }
        const old = getCookie(req, cookieName);
        if (old) await store.rpc('session', { op: 'delete', args: { token: tokenHash(old) } }, null, true);
        return send(res, 200, await login(res, ...DEMO_ACTORS[data.actor]));
      }

      // GitHub OAuth start (PKCE S256 + state cookie).
      if (path === '/blog/auth/login' && req.method === 'GET') {
        if (!c.githubClientId) {
          throw Object.assign(Error('GitHub is not configured in this local demo. Use the labeled demo actors.'), { status: 503 });
        }
        const s = states.create(safeNext(url.searchParams.get('next')));
        setCookie(res, 'bg_oauth_state', s.state, 600);
        const u = new URL('https://github.com/login/oauth/authorize');
        u.search = new URLSearchParams({
          client_id: c.githubClientId,
          redirect_uri: `${c.origin}/blog/auth/callback`,
          state: s.state,
          code_challenge: s.challenge,
          code_challenge_method: 'S256',
          scope: 'read:user',
        });
        return redirect(res, u.href);
      }

      // GitHub OAuth callback.
      if (path === '/blog/auth/callback' && req.method === 'GET') {
        let s;
        try {
          s = states.consume(url.searchParams.get('state'), getCookie(req, 'bg_oauth_state'));
        } catch {
          throw Object.assign(Error('Login state expired or invalid; start again'), { status: 400 });
        }
        setCookie(res, 'bg_oauth_state', '', 0);
        const code = url.searchParams.get('code');
        if (!code || code.length > 1000 || url.searchParams.has('error')) {
          throw Object.assign(Error('Provider login declined'), { status: 400 });
        }
        const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({
            client_id: c.githubClientId,
            client_secret: c.githubClientSecret,
            code,
            code_verifier: s.verifier,
            redirect_uri: `${c.origin}/blog/auth/callback`,
          }),
          signal: AbortSignal.timeout(10000),
        });
        const token = await tokenResponse.json();
        if (!tokenResponse.ok || !token.access_token) {
          throw Object.assign(Error('Provider authentication failed'), { status: 502 });
        }
        const profileResponse = await fetch('https://api.github.com/user', {
          headers: {
            authorization: 'Bearer ' + token.access_token,
            accept: 'application/vnd.github+json',
            'user-agent': 'BuildGuild-Community',
          },
          signal: AbortSignal.timeout(10000),
        });
        const p = await profileResponse.json();
        if (!profileResponse.ok || !Number.isSafeInteger(p.id) || p.id <= 0 || !p.login || p.login.length > 80) {
          throw Object.assign(Error('Provider identity unavailable'), { status: 502 });
        }
        const old = getCookie(req, cookieName);
        if (old) await store.rpc('session', { op: 'delete', args: { token: tokenHash(old) } }, null, true);
        await login(res, p.id, p.login);
        return redirect(res, s.next);
      }

      const user = await resolveSession(req);

      // Public read-only BuildGuild catalog JSON for composer record picker & agent clients.
      if (path === '/blog/api/catalog' && ['GET', 'HEAD'].includes(req.method)) {
        return send(res, 200, catalog.toPublicJSON(), 'application/json', { 'cache-control': 'public, max-age=300' }, isHead);
      }

      // Session info endpoint.
      if (path === '/blog/api/session' && req.method === 'GET') {
        return send(res, 200, {
          user: user ? await store.rpc('query', { op: 'me', args: {} }, user) : null,
          csrf: user?.csrf,
          mode: c.mode,
          backend: store.backend,
          authBridge: authBridge.mode,
        });
      }

      // Query API.
      if (path === '/blog/api/query' && req.method === 'GET') {
        const op = url.searchParams.get('op');
        if (!QUERIES.has(op)) throw Object.assign(Error('Unknown query'), { status: 404 });
        if (op === 'feed' || op === 'admin' || op === 'draw') await maybePublishDue();
        const args = Object.fromEntries([...url.searchParams].filter(([k]) => k !== 'op'));
        return send(res, 200, await store.rpc('query', { op, args }, user));
      }

      // Self-service data export download.
      if (path === '/blog/api/export' && req.method === 'GET') {
        if (!user) throw Object.assign(Error('Sign in required'), { status: 401 });
        const exported = await store.rpc('query', { op: 'export', args: {} }, user);
        return send(res, 200, exported, 'application/json', {
          'content-disposition': 'attachment; filename="buildguild-community-export.json"',
        });
      }

      // Personal Agent Token management (browser session + CSRF only; tokens are strictly draft:write + read).
      if (path === '/blog/api/tokens' && req.method === 'GET') {
        if (!user) throw Object.assign(Error('Sign in required'), { status: 401 });
        const tokens = await store.rpc('session', { op: 'token_list', args: { member_id: user.id } }, null, true);
        return send(res, 200, { tokens });
      }
      if (path === '/blog/api/tokens' && req.method === 'POST') {
        requireOrigin(req);
        if (!user) throw Object.assign(Error('Sign in required'), { status: 401 });
        if (!equal(req.headers['x-csrf-token'], user.csrf)) {
          throw Object.assign(Error('CSRF token required'), { status: 403 });
        }
        const data = await body(req);
        const name = String(data.name || '').trim();
        const expDays = data.expires_days === null || data.expires_days === '' || data.expires_days === undefined
          ? 90
          : Number(data.expires_days);
        if (!name || name.length > 60 || !Number.isFinite(expDays) || expDays < 1 || expDays > 365) {
          throw Object.assign(Error('Token name (1-60 chars) and expiry (1-365 days) required'), { status: 422 });
        }
        const rawToken = 'bg_pat_' + random();
        const expires = new Date(Date.now() + Math.round(expDays) * 86400 * 1000).toISOString();
        const meta = await store.rpc('session', {
          op: 'token_create',
          args: {
            member_id: user.id,
            name,
            token_hash: tokenHash(rawToken),
            token_prefix: rawToken.slice(0, 14),
            expires,
          },
        }, null, true);
        return send(res, 200, {
          token: rawToken,
          meta,
          notice: 'Copy this token now — it is shown once. Scopes are strictly limited to reading public entries and saving PRIVATE drafts (agents can never publish publicly).',
        });
      }
      if (path === '/blog/api/tokens/revoke' && req.method === 'POST') {
        requireOrigin(req);
        if (!user) throw Object.assign(Error('Sign in required'), { status: 401 });
        if (!equal(req.headers['x-csrf-token'], user.csrf)) {
          throw Object.assign(Error('CSRF token required'), { status: 403 });
        }
        const data = await body(req);
        const id = Number(data.id);
        if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(Error('Valid token ID required'), { status: 422 });
        return send(res, 200, await store.rpc('session', { op: 'token_revoke', args: { member_id: user.id, id } }, null, true));
      }

      // Agent-friendly JSON API (/blog/api/agent/*): machine-readable reads + private-draft-only capture.
      if (path === '/blog/api/agent/draw' && ['GET', 'HEAD'].includes(req.method)) {
        await maybePublishDue();
        const agentUser = await resolveAgentToken(req) || user;
        const args = Object.fromEntries(url.searchParams);
        const drawn = await store.rpc('query', { op: 'draw', args }, agentUser);
        return send(res, 200, {
          pool: drawn.pool,
          total_eligible: drawn.total_eligible,
          cycle_reset: drawn.cycle_reset,
          cards: (drawn.cards || []).map(agentCardSummary),
        }, 'application/json', {}, isHead);
      }
      if (path === '/blog/api/agent/feed' && ['GET', 'HEAD'].includes(req.method)) {
        await maybePublishDue();
        const agentUser = await resolveAgentToken(req) || user;
        const args = Object.fromEntries(url.searchParams);
        const posts = await store.rpc('query', { op: 'feed', args }, agentUser);
        return send(res, 200, { items: posts.map(agentCardSummary) }, 'application/json', {}, isHead);
      }
      const agentPostMatch = /^\/blog\/api\/agent\/posts\/([^/]+)$/.exec(path);
      if (agentPostMatch && ['GET', 'HEAD'].includes(req.method)) {
        const refParam = decodeURIComponent(agentPostMatch[1]).trim();
        const agentUser = await resolveAgentToken(req) || user;
        const queryArgs = /^\d+$/.test(refParam) ? { id: Number(refParam) } : { source_id: refParam };
        const t = await store.rpc('query', { op: 'thread', args: queryArgs }, agentUser);
        const resolved = catalog.resolvePostRefs(t.post);
        const canon = canonicalPath(t.post);
        return send(res, 200, {
          post: t.post,
          ip_rights: ipRightsObject(t.post),
          resolved_refs: resolved,
          equip_commands: catalog.equipCommands(resolved) || null,
          url: c.origin + canon,
          md_url: c.origin + canon + '.md',
          answers: t.answers,
          comments: t.comments,
        }, 'application/json', { 'X-Hearth-License': ipRightsObject(t.post).license }, isHead);
      }
      if (path === '/blog/api/agent/drafts' && req.method === 'POST') {
        const agentUser = await resolveAgentToken(req);
        if (!agentUser) {
          throw Object.assign(Error('Valid Personal Agent Token (Authorization: Bearer bg_pat_...) required'), { status: 401 });
        }
        if (!Array.isArray(agentUser.scopes) || !agentUser.scopes.includes('draft:write')) {
          throw Object.assign(Error('Token does not permit draft:write'), { status: 403 });
        }
        const data = await body(req);
        const title = String(data.title || '').trim();
        const textBody = String(data.body || '');
        const scan = scanForSecretsAndLeaks(`${title}\n${textBody}`);
        if (!scan.ok) {
          throw Object.assign(
            Error(`Blocked potential secret or credential before storing draft (${scan.blockers.map(b => b.label).join('; ')}). Redact locally and retry.`),
            { status: 422 }
          );
        }
        const kind = String(data.kind || 'article');
        if (!['article', 'question', 'discussion'].includes(kind)) {
          throw Object.assign(Error('Agent drafts must use kind article, question, or discussion'), { status: 422 });
        }
        const license = data.license ? normalizeLicense(data.license, null) : DEFAULT_MEMBER_LICENSE;
        if (!license) {
          throw Object.assign(Error('License must be All-Rights-Reserved, CC-BY-4.0, or Apache-2.0'), { status: 422 });
        }
        const tags = Array.isArray(data.tags) ? data.tags : [];
        const refs = Array.isArray(data.refs) ? data.refs : [];
        const isUpdate = data.id !== undefined && data.id !== null;
        const op = isUpdate ? 'draft_save' : 'draft_create';
        const cmdArgs = isUpdate
          ? { id: Number(data.id), version: Number(data.version), title, body: textBody, tags, refs, license, ai_assisted: true }
          : { kind, title, body: textBody, tags, refs, license, ai_assisted: true };
        const key = String(req.headers['idempotency-key'] || random());
        const d = await store.rpc('command', { op, args: cmdArgs, key }, { id: agentUser.id });
        return send(res, 200, {
          id: d.id,
          version: d.version,
          kind: d.kind,
          state: d.state,
          license: d.license,
          ai_assisted: true,
          edit_url: `${c.origin}/blog/draft/${d.id}`,
          ip_warnings: scan.warnings,
          notice: 'Saved as a PRIVATE draft only. Open edit_url in your browser to review your personal IP and publish manually.',
        });
      }

      // Command API and logout.
      if (req.method === 'POST' && (path === '/blog/api/command' || path === '/blog/auth/logout')) {
        requireOrigin(req);
        if (!user) throw Object.assign(Error('Sign in required'), { status: 401 });
        if (!equal(req.headers['x-csrf-token'], user.csrf)) {
          throw Object.assign(Error('CSRF token required'), { status: 403 });
        }
        if (path === '/blog/auth/logout') {
          const old = getCookie(req, cookieName);
          if (old) await store.rpc('session', { op: 'delete', args: { token: tokenHash(old) } }, null, true);
          setCookie(res, cookieName, '', 0);
          return send(res, 200, { ok: true });
        }
        const data = await body(req);
        if (!COMMANDS.has(data.op) || !data.args || Array.isArray(data.args) || typeof data.args !== 'object') {
          throw Object.assign(Error('Invalid command'), { status: 422 });
        }
        const result = await store.rpc('command', { op: data.op, args: data.args, key: req.headers['idempotency-key'] }, user);
        if (data.op === 'delete_account' && result?.deleted) {
          setCookie(res, cookieName, '', 0);
        }
        return send(res, 200, result);
      }

      if (!['GET', 'HEAD'].includes(req.method)) throw Object.assign(Error('Method not allowed'), { status: 405 });

      if (path === '/') return redirect(res, '/blog');
      if (path === '/hearth' || path === '/hearth/') return redirect(res, '/blog' + (url.search || ''), 301);

      // Syndication feeds & XML sitemap (public, never personalized).
      if (path === '/blog/feed.xml' || path === '/blog/rss.xml' || path === '/blog/feed.json') {
        await maybePublishDue();
        const kind = url.searchParams.get('kind') || '';
        const tag = url.searchParams.get('tag') || '';
        const posts = await store.rpc('query', { op: 'feed', args: { kind, tag, limit: 30 } }, null);
        const feedOpts = { origin: c.origin, selfPath: path + (url.search || '') };
        const cacheHdr = { 'cache-control': 'public, max-age=300' };
        if (path === '/blog/feed.xml') return send(res, 200, atomFeed(posts, feedOpts), 'application/atom+xml', cacheHdr, isHead);
        if (path === '/blog/rss.xml') return send(res, 200, rssFeed(posts, feedOpts), 'application/rss+xml', cacheHdr, isHead);
        return send(res, 200, jsonFeed(posts, feedOpts), 'application/feed+json', cacheHdr, isHead);
      }

      if (path === '/blog/sitemap.xml') {
        await maybePublishDue();
        const entries = await store.rpc('query', { op: 'sitemap', args: { limit: 500 } }, null);
        return send(res, 200, sitemapXml(entries, { origin: c.origin }), 'application/xml', { 'cache-control': 'public, max-age=300' }, isHead);
      }

      if (path === '/blog/llms.txt') {
        await maybePublishDue();
        const posts = await store.rpc('query', { op: 'feed', args: { limit: 30 } }, null);
        return send(res, 200, llmsTxt(posts, { origin: c.origin, catalog }), 'text/plain', { 'cache-control': 'public, max-age=300' }, isHead);
      }

      // Clean tag URL alias.
      const tagMatch = /^\/blog\/tag\/([a-z0-9][a-z0-9-]{0,29})\/?$/.exec(path);
      if (tagMatch) {
        return redirect(res, `/blog?tag=${encodeURIComponent(tagMatch[1])}`, 301);
      }

      // Clean Agent-Friendly Markdown per entry (/blog/<id>.md and /blog/<id>/<slug>.md).
      if (/^\/blog\/\d+(?:\/[a-z0-9-]+)?\.md$/.test(path)) {
        const clean = path.slice(0, -3);
        const parts = clean.split('/').filter(Boolean);
        const id = Number(parts[1]);
        const reqSlug = parts[2] || '';
        const t = await store.rpc('query', { op: 'thread', args: { id } }, user);
        const canonicalMd = canonicalPath(t.post) + '.md';
        if (reqSlug !== t.post.slug) {
          return redirect(res, canonicalMd, 301);
        }
        const rights = ipRightsObject(t.post);
        return send(res, 200, postToAgentMarkdown(t, { origin: c.origin, catalog }), 'text/markdown', {
          'X-Hearth-License': rights.license,
          'X-Hearth-Copyright': rights.copyright_holder,
        }, isHead);
      }

      let content;
      let title = 'The Hearth';
      let meta = { origin: c.origin, path: '/blog', season: catalog.activeSeason };

      if (path === '/blog' || path === '/blog/') {
        await maybePublishDue();
        const args = Object.fromEntries(url.searchParams);
        if ((args.following === '1' || args.following === 'true') && !user) {
          return redirect(res, '/blog?signin=1');
        }
        const [posts, tags, stats] = await Promise.all([
          store.rpc('query', { op: 'feed', args }, user),
          store.rpc('query', { op: 'tags', args: { limit: 12 } }, user),
          store.rpc('query', { op: 'stats', args: {} }, null),
        ]);
        const filtered = Boolean(args.q || args.kind || args.source || args.tag || args.ref || args.cited || args.sort || args.following || args.offset);
        content = feedHTML(posts, args, true, { tags, stats, user, catalog });
        meta = {
          origin: c.origin,
          path: '/blog',
          season: catalog.activeSeason,
          noindex: filtered,
          jsonld: filtered ? [] : [{
            '@context': 'https://schema.org',
            '@type': 'Blog',
            name: 'BuildGuild · The Hearth',
            url: `${c.origin}/blog`,
            description: 'Measured knowledge notes (KNs), guild guides, field notes, season notes, questions, and build discussions grounded in BuildGuild records.',
          }],
        };
      } else if (/^\/blog\/\d+(?:\/[a-z0-9-]+)?\/?$/.test(path)) {
        const parts = path.split('/').filter(Boolean);
        const id = Number(parts[1]);
        const reqSlug = parts[2] || '';
        const t = await store.rpc('query', { op: 'thread', args: { id, offset: url.searchParams.get('offset') || 0 } }, user);
        const canonical = canonicalPath(t.post);
        if (reqSlug !== t.post.slug || path.endsWith('/')) {
          return redirect(res, canonical + (url.search || ''), 301);
        }
        const accept = String(req.headers.accept || '');
        if (accept.includes('text/markdown') && !accept.includes('text/html')) {
          const rights = ipRightsObject(t.post);
          return send(res, 200, postToAgentMarkdown(t, { origin: c.origin, catalog }), 'text/markdown', {
            'X-Hearth-License': rights.license,
            'X-Hearth-Copyright': rights.copyright_holder,
          }, isHead);
        }
        if (!isHead && shouldRecordView(req, user, id)) {
          try {
            const vr = await store.rpc('maintenance', { op: 'record_view', args: { id } }, null, true);
            if (vr?.ok) {
              t.post.views = (Number(t.post.views) || 0) + 1;
              const fp = computeForgePower({
                score: t.post.score,
                saves_count: t.post.saves_count,
                replies: t.post.replies,
                answers_count: t.post.answers_count,
                refs_count: (t.post.refs || []).length,
                source_kind: t.post.source_kind || 'community',
                accepted_id: t.post.accepted_id,
                views: t.post.views,
              });
              Object.assign(t.post, {
                forge_power: fp.forge_power,
                rarity: fp.rarity,
                rarity_label: fp.rarity_label,
                rarity_rank: fp.rarity_rank,
                next_rarity: fp.next_rarity,
                next_threshold: fp.next_threshold,
                rarity_progress_pct: fp.rarity_progress_pct,
              });
            }
          } catch {
            // Non-fatal on read path.
          }
        }
        title = t.post.title;
        content = threadHTML(t, user, { catalog, origin: c.origin });
        meta = {
          origin: c.origin,
          path: canonical,
          season: catalog.activeSeason,
          reading: true,
          description: excerpt(t.post.body, 160),
          ogType: 'article',
          publishedTime: t.post.created,
          modifiedTime: t.post.updated || t.post.created,
          tags: t.post.tags,
          jsonld: [threadJsonLd(t, c.origin)],
        };
      } else if (path === '/blog/new' || /^\/blog\/draft\/\d+$/.test(path)) {
        if (!user) return redirect(res, '/blog?signin=1');
        title = 'Write';
        content = '<section id="composer"><h1>Write something useful</h1><p>Loading your workspace…</p></section>';
        meta = { origin: c.origin, path, season: catalog.activeSeason, noindex: true };
      } else if (['/blog/collection', '/blog/writing', '/blog/saved', '/blog/notifications', '/blog/settings', '/blog/admin'].includes(path)) {
        if (!user) return redirect(res, '/blog?signin=1');
        if (path === '/blog/admin') {
          await maybePublishDue();
          await store.rpc('query', { op: 'admin', args: {} }, user);
        }
        const viewName = path.split('/').at(-1);
        title = viewName === 'collection' ? 'My Collection' : viewName[0].toUpperCase() + viewName.slice(1);
        content = `<section id="workspace"><h1>${e(title)}</h1><p>Loading…</p></section>`;
        meta = { origin: c.origin, path, season: catalog.activeSeason, noindex: true };
      } else if (/^\/blog\/member\/\d+$/.test(path)) {
        const memberId = path.split('/').at(-1);
        const m = await store.rpc('query', { op: 'profile', args: { id: memberId } }, user);
        title = m.name;
        content = profileHTML(m, user, catalog);
        meta = {
          origin: c.origin,
          path: `/blog/member/${m.id}`,
          season: catalog.activeSeason,
          description: m.bio ? excerpt(m.bio, 160) : `${m.name} on BuildGuild · The Chronicle.`,
          noindex: Boolean(m.deleted),
          jsonld: m.deleted ? [] : [{
            '@context': 'https://schema.org',
            '@type': 'ProfilePage',
            mainEntity: {
              '@type': 'Person',
              name: m.name,
              alternateName: m.login,
              url: `${c.origin}/blog/member/${m.id}`,
            },
          }],
        };
      } else {
        throw Object.assign(Error('Page not found'), { status: 404 });
      }

      send(res, 200, page(title, content, c.mode, meta), 'text/html', {}, isHead);
    } catch (err) {
      const status = err.status || 500;
      send(res, status, { error: status >= 500 ? 'Service unavailable; please retry.' : err.message }, 'application/json', {}, req.method === 'HEAD');
      if (status >= 500) console.error(new Date().toISOString(), err.name, err.message);
    }
  });

  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.maxHeadersCount = 40;

  return {
    server,
    store,
    config: c,
    async close() {
      await new Promise(ok => server.close(ok));
      store.close();
    },
  };
}

// Run standalone HTTP server only when invoked directly.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const demo = process.argv.includes('--demo');
  const rawConfig = demo
    ? { ...await loadLocalConfig(), nodeEnv: process.env.NODE_ENV, ...(process.env.STORAGE_BACKEND ? { storageBackend: process.env.STORAGE_BACKEND } : {}) }
    : {
        mode: 'production',
        nodeEnv: process.env.NODE_ENV,
        storageBackend: process.env.STORAGE_BACKEND || 'postgres',
        origin: process.env.PUBLIC_ORIGIN,
        api: process.env.POSTGREST_URL,
        jwtSecret: process.env.JWT_SECRET,
        sessionSecret: process.env.SESSION_SECRET,
        githubClientId: process.env.GITHUB_CLIENT_ID,
        githubClientSecret: process.env.GITHUB_CLIENT_SECRET,
      };
  const { server, config: c } = createApp({ config: rawConfig });
  const originUrl = new URL(c.origin);
  const port = Number(process.env.PORT || originUrl.port || 55840);
  const host = process.env.BIND_ADDRESS === '0.0.0.0' && !demo ? '0.0.0.0' : '127.0.0.1';
  server.listen(port, host, () => console.log(new Date().toISOString(), c.mode, c.storageBackend, c.origin));
}
