// Zero-Docker local development and CI store built on Node's native `node:sqlite`.
// Implements the exact RPC contract (`query`, `command`, `session`, `maintenance`) and policy
// invariants of the PostgreSQL + PostgREST migrations (`001`..`003`).
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { normalizeRef, slugify } from './core.mjs';
import { DEFAULT_MEMBER_LICENSE, normalizeLicense } from './ip-guard.mjs';
import { computeForgePower, rarityRank, weightedDraw } from './rarity.mjs';

const TAG_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
const WEBSITE_RE = /^https:\/\/[^\s]+$/;
const KINDS = new Set(['article', 'question', 'discussion', 'answer']);
const FORBIDDEN_ARGS = ['actor', 'author', 'member_id', 'role'];

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function toInt(v, fallback = null) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : NaN;
}

function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === '1' || v === 1) return true;
  if (v === 'false' || v === '0' || v === 0) return false;
  return null;
}

function toIsoUtc(v) {
  if (v === null || v === undefined || v === '') return null;
  const ms = Date.parse(String(v));
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function normalizeRefs(raw) {
  const arr = raw === undefined || raw === null ? [] : raw;
  if (!Array.isArray(arr)) throw httpError(422, 'Invalid BuildGuild record references');
  const seen = new Set();
  for (const item of arr) {
    if (typeof item !== 'string') throw httpError(422, 'Invalid BuildGuild record references');
    const clean = normalizeRef(item);
    if (!clean) throw httpError(422, 'Invalid BuildGuild record references');
    seen.add(clean);
  }
  const out = [...seen];
  if (out.length > 10) throw httpError(422, 'Invalid BuildGuild record references');
  return out;
}

function normalizeTags(raw) {
  const arr = raw === undefined || raw === null ? [] : raw;
  if (!Array.isArray(arr)) throw httpError(422, 'Invalid tags');
  const seen = new Set();
  for (const item of arr) {
    if (typeof item !== 'string') throw httpError(422, 'Invalid tags');
    const t = item.trim().toLowerCase();
    if (!TAG_RE.test(t)) throw httpError(422, 'Invalid tags');
    seen.add(t);
  }
  const out = [...seen];
  if (out.length > 10) throw httpError(422, 'Invalid tags');
  return out;
}

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  applied TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY CHECK (id > 0),
  login TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 1000),
  website TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'editor', 'moderator', 'admin')),
  suspended INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1)),
  activity INTEGER NOT NULL DEFAULT 1 CHECK (activity IN (0, 1)),
  notifications INTEGER NOT NULL DEFAULT 1 CHECK (notifications IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  joined TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY CHECK (length(token) = 64),
  member_id INTEGER NOT NULL REFERENCES members(id),
  csrf TEXT NOT NULL,
  expires TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('article', 'question', 'discussion', 'answer')),
  parent_id INTEGER REFERENCES posts(id),
  author INTEGER NOT NULL REFERENCES members(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  slug TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 80),
  body TEXT NOT NULL CHECK (length(CAST(body AS BLOB)) BETWEEN 1 AND 131072),
  tags TEXT NOT NULL DEFAULT '[]',
  refs TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'hidden')),
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
  source_id TEXT CHECK (source_id IS NULL OR length(source_id) BETWEEN 1 AND 64),
  source_kind TEXT NOT NULL DEFAULT 'community' CHECK (source_kind IN ('community', 'kn', 'guide')),
  source_stage TEXT NOT NULL DEFAULT '' CHECK (length(source_stage) <= 40),
  source_digest TEXT NOT NULL DEFAULT '' CHECK (length(source_digest) <= 1000),
  source_url TEXT NOT NULL DEFAULT '',
  source_version INTEGER NOT NULL DEFAULT 1 CHECK (source_version >= 1),
  source_hash TEXT NOT NULL DEFAULT '' CHECK (length(source_hash) <= 64),
  license TEXT NOT NULL DEFAULT 'All-Rights-Reserved' CHECK (license IN ('All-Rights-Reserved', 'CC-BY-4.0', 'Apache-2.0')),
  ai_assisted INTEGER NOT NULL DEFAULT 0 CHECK (ai_assisted IN (0, 1)),
  accepted_id INTEGER REFERENCES posts(id),
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  CHECK ((kind = 'answer') = (parent_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author INTEGER NOT NULL REFERENCES members(id),
  post_id INTEGER REFERENCES posts(id),
  parent_id INTEGER REFERENCES posts(id),
  kind TEXT NOT NULL CHECK (kind IN ('article', 'question', 'discussion', 'answer')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  body TEXT NOT NULL CHECK (length(CAST(body AS BLOB)) BETWEEN 1 AND 131072),
  tags TEXT NOT NULL DEFAULT '[]',
  refs TEXT NOT NULL DEFAULT '[]',
  license TEXT NOT NULL DEFAULT 'All-Rights-Reserved' CHECK (license IN ('All-Rights-Reserved', 'CC-BY-4.0', 'Apache-2.0')),
  ai_assisted INTEGER NOT NULL DEFAULT 0 CHECK (ai_assisted IN (0, 1)),
  base_version INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'private' CHECK (state IN ('private', 'submitted', 'scheduled', 'published', 'rejected')),
  scheduled_for TEXT,
  scheduled_by INTEGER REFERENCES members(id),
  review_note TEXT NOT NULL DEFAULT '' CHECK (length(review_note) <= 1000),
  updated TEXT NOT NULL,
  CHECK ((state = 'scheduled') = (scheduled_for IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id),
  parent_id INTEGER REFERENCES comments(id),
  author INTEGER NOT NULL REFERENCES members(id),
  body TEXT NOT NULL CHECK (length(CAST(body AS BLOB)) BETWEEN 1 AND 16384),
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'hidden')),
  version INTEGER NOT NULL DEFAULT 1,
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS votes (
  member_id INTEGER NOT NULL REFERENCES members(id),
  post_id INTEGER REFERENCES posts(id),
  comment_id INTEGER REFERENCES comments(id),
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  CHECK ((post_id IS NOT NULL) != (comment_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS vote_post ON votes(member_id, post_id) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS vote_comment ON votes(member_id, comment_id) WHERE comment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS pins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER REFERENCES posts(id),
  comment_id INTEGER REFERENCES comments(id),
  scope TEXT NOT NULL CHECK (scope IN ('home', 'thread', 'tag')),
  tag TEXT NOT NULL DEFAULT '',
  expires TEXT,
  actor INTEGER NOT NULL REFERENCES members(id),
  reason TEXT NOT NULL,
  CHECK ((post_id IS NOT NULL) != (comment_id IS NOT NULL)),
  CHECK ((comment_id IS NULL) OR scope = 'thread')
);
CREATE UNIQUE INDEX IF NOT EXISTS pin_post ON pins(post_id, scope, tag) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pin_comment ON pins(comment_id) WHERE comment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS saves (
  member_id INTEGER NOT NULL REFERENCES members(id),
  post_id INTEGER NOT NULL REFERENCES posts(id),
  PRIMARY KEY (member_id, post_id)
);

CREATE TABLE IF NOT EXISTS collections (
  member_id INTEGER NOT NULL REFERENCES members(id),
  post_id INTEGER NOT NULL REFERENCES posts(id),
  collected_fp INTEGER NOT NULL DEFAULT 0,
  collected_rarity TEXT NOT NULL DEFAULT 'common' CHECK (collected_rarity IN ('common', 'rare', 'epic', 'legendary', 'mythic')),
  collected_via TEXT NOT NULL DEFAULT '[]',
  collected_at TEXT NOT NULL,
  PRIMARY KEY (member_id, post_id)
);
CREATE INDEX IF NOT EXISTS collections_member ON collections(member_id, collected_at DESC);

CREATE TABLE IF NOT EXISTS watches (
  member_id INTEGER NOT NULL REFERENCES members(id),
  post_id INTEGER NOT NULL REFERENCES posts(id),
  PRIMARY KEY (member_id, post_id)
);

CREATE TABLE IF NOT EXISTS author_follows (
  follower_id INTEGER NOT NULL REFERENCES members(id),
  author_id INTEGER NOT NULL REFERENCES members(id),
  created TEXT NOT NULL,
  PRIMARY KEY (follower_id, author_id),
  CHECK (follower_id <> author_id)
);

CREATE TABLE IF NOT EXISTS tag_follows (
  member_id INTEGER NOT NULL REFERENCES members(id),
  tag TEXT NOT NULL,
  created TEXT NOT NULL,
  PRIMARY KEY (member_id, tag)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  post_id INTEGER REFERENCES posts(id),
  message TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1)),
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter INTEGER NOT NULL REFERENCES members(id),
  post_id INTEGER NOT NULL REFERENCES posts(id),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 1000),
  resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
  UNIQUE (reporter, post_id)
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor INTEGER NOT NULL REFERENCES members(id),
  action TEXT NOT NULL,
  target INTEGER,
  reason TEXT NOT NULL,
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id),
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  title TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  refs TEXT NOT NULL DEFAULT '[]',
  license TEXT NOT NULL DEFAULT 'All-Rights-Reserved',
  ai_assisted INTEGER NOT NULL DEFAULT 0,
  actor INTEGER NOT NULL REFERENCES members(id),
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  token_prefix TEXT NOT NULL CHECK (length(token_prefix) BETWEEN 4 AND 20),
  scopes TEXT NOT NULL DEFAULT '["read","draft:write"]',
  created TEXT NOT NULL,
  last_used TEXT,
  expires TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS agent_tokens_member ON agent_tokens(member_id, created DESC);

CREATE TABLE IF NOT EXISTS receipts (
  actor INTEGER NOT NULL REFERENCES members(id),
  key TEXT NOT NULL,
  request TEXT NOT NULL,
  result TEXT NOT NULL,
  created TEXT NOT NULL,
  PRIMARY KEY (actor, key)
);

CREATE TABLE IF NOT EXISTS rate (
  member_id INTEGER PRIMARY KEY REFERENCES members(id),
  minute TEXT NOT NULL,
  count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS post_feed ON posts(visibility, created DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS posts_source_id_uq ON posts(source_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_source_kind_idx ON posts(source_kind, created DESC) WHERE parent_id IS NULL AND visibility = 'public';
CREATE INDEX IF NOT EXISTS post_parent ON posts(parent_id, visibility, id);
CREATE INDEX IF NOT EXISTS post_author ON posts(author, created DESC);
CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id, id);
CREATE INDEX IF NOT EXISTS notify_owner ON notifications(member_id, id DESC);
CREATE INDEX IF NOT EXISTS drafts_owner ON drafts(author, updated DESC);
CREATE INDEX IF NOT EXISTS drafts_scheduled ON drafts(scheduled_for, id) WHERE state = 'scheduled';
CREATE INDEX IF NOT EXISTS author_follows_author ON author_follows(author_id, follower_id);
CREATE INDEX IF NOT EXISTS tag_follows_tag ON tag_follows(tag, member_id);
`;

export function createSqliteStore({ dbPath = ':memory:', seed = false, nowFn = () => new Date() } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  const nowIso = () => new Date(nowFn()).toISOString();
  const nowMs = () => new Date(nowFn()).getTime();
  const minuteBucket = () => {
    const d = new Date(nowMs());
    d.setUTCSeconds(0, 0);
    return d.toISOString();
  };

  // Apply schema migration with SHA-256 verification and safe additive column upgrade.
  const schemaSha = createHash('sha256').update(SQLITE_SCHEMA).digest('hex');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(SQLITE_SCHEMA);
    for (const tbl of ['posts', 'drafts', 'revisions']) {
      const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);
      if (!cols.includes('refs')) {
        db.exec(`ALTER TABLE ${tbl} ADD COLUMN refs TEXT NOT NULL DEFAULT '[]';`);
      }
      if (tbl === 'posts' && !cols.includes('views')) {
        db.exec('ALTER TABLE posts ADD COLUMN views INTEGER NOT NULL DEFAULT 0;');
      }
      if (tbl === 'posts' && !cols.includes('source_id')) {
        db.exec("ALTER TABLE posts ADD COLUMN source_id TEXT;");
        db.exec("ALTER TABLE posts ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'community';");
        db.exec("ALTER TABLE posts ADD COLUMN source_stage TEXT NOT NULL DEFAULT '';");
        db.exec("ALTER TABLE posts ADD COLUMN source_digest TEXT NOT NULL DEFAULT '';");
        db.exec("ALTER TABLE posts ADD COLUMN source_url TEXT NOT NULL DEFAULT '';");
        db.exec("ALTER TABLE posts ADD COLUMN source_version INTEGER NOT NULL DEFAULT 1;");
        db.exec("ALTER TABLE posts ADD COLUMN source_hash TEXT NOT NULL DEFAULT '';");
      }
      if (!cols.includes('license')) {
        db.exec("ALTER TABLE " + tbl + " ADD COLUMN license TEXT NOT NULL DEFAULT 'All-Rights-Reserved';");
        db.exec("ALTER TABLE " + tbl + " ADD COLUMN ai_assisted INTEGER NOT NULL DEFAULT 0;");
      }
    }
    const existingMig = db.prepare('SELECT sha256 FROM schema_migrations WHERE name = ?').get('sqlite_007_agent_ip_tokens');
    if (existingMig && existingMig.sha256 !== schemaSha) {
      throw new Error('Applied SQLite schema checksum mismatch');
    }
    if (!existingMig) {
      db.prepare('INSERT INTO schema_migrations(name, sha256, applied) VALUES (?, ?, ?)').run('sqlite_007_agent_ip_tokens', schemaSha, nowIso());
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  }

  function withTx(fn) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw err;
    }
  }

  function isVisible(pid) {
    if (!Number.isSafeInteger(pid)) return false;
    const row = db.prepare(`
      SELECT p.visibility AS v, p.parent_id AS parent_id, root.visibility AS rv
      FROM posts p LEFT JOIN posts root ON root.id = p.parent_id
      WHERE p.id = ?
    `).get(pid);
    if (!row || row.v !== 'public') return false;
    return row.parent_id === null || row.rv === 'public';
  }

  function formatMember(m) {
    return {
      id: m.id,
      login: m.login,
      name: m.name,
      bio: m.bio,
      website: m.website,
      role: m.role,
      suspended: Boolean(m.suspended),
      activity: Boolean(m.activity),
      notifications: Boolean(m.notifications),
      version: m.version,
      joined: m.joined,
      deleted_at: m.deleted_at || null,
    };
  }

  function formatDraft(d) {
    return {
      id: d.id,
      author: d.author,
      post_id: d.post_id ?? null,
      parent_id: d.parent_id ?? null,
      kind: d.kind,
      title: d.title,
      body: d.body,
      tags: JSON.parse(d.tags || '[]'),
      refs: JSON.parse(d.refs || '[]'),
      license: d.license || DEFAULT_MEMBER_LICENSE,
      ai_assisted: Boolean(d.ai_assisted),
      base_version: d.base_version ?? null,
      version: d.version,
      state: d.state,
      scheduled_for: d.scheduled_for ?? null,
      scheduled_by: d.scheduled_by ?? null,
      review_note: d.review_note || '',
      updated: d.updated,
    };
  }

  function postMetrics(pid) {
    const p = db.prepare('SELECT id, kind, parent_id, refs, views, source_kind, accepted_id FROM posts WHERE id = ?').get(pid);
    if (!p) return null;
    const score = db.prepare('SELECT COALESCE(SUM(value), 0) AS s FROM votes WHERE post_id = ?').get(pid).s;
    const savesCount = db.prepare('SELECT COUNT(*) AS c FROM saves WHERE post_id = ?').get(pid).c;
    const replies = db.prepare("SELECT COUNT(*) AS c FROM comments WHERE post_id = ? AND visibility = 'public'").get(pid).c;
    const answersCount = p.kind === 'question'
      ? db.prepare("SELECT COUNT(*) AS c FROM posts WHERE parent_id = ? AND visibility = 'public'").get(pid).c
      : 0;
    const refs = JSON.parse(p.refs || '[]');
    const acceptedId = p.accepted_id && isVisible(p.accepted_id) ? p.accepted_id : null;
    const rarity = computeForgePower({
      score,
      saves_count: savesCount,
      replies,
      answers_count: answersCount,
      refs_count: refs.length,
      source_kind: p.source_kind || 'community',
      accepted_id: acceptedId,
      views: p.views || 0,
    });
    return { score, savesCount, replies, answersCount, acceptedId, views: p.views || 0, ...rarity };
  }

  function syncCollection(uid, pid, via, addFlag) {
    const row = db.prepare('SELECT id, parent_id FROM posts WHERE id = ?').get(pid);
    if (!row) return;
    const rootPid = row.parent_id ?? row.id;
    const existing = db.prepare('SELECT * FROM collections WHERE member_id = ? AND post_id = ?').get(uid, rootPid);
    if (addFlag) {
      if (!existing) {
        const m = postMetrics(rootPid);
        db.prepare('INSERT INTO collections(member_id, post_id, collected_fp, collected_rarity, collected_via, collected_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(uid, rootPid, m?.forge_power ?? 0, m?.rarity ?? 'common', JSON.stringify([via]), nowIso());
      } else {
        const curVia = JSON.parse(existing.collected_via || '[]');
        if (!curVia.includes(via)) {
          curVia.push(via);
          db.prepare('UPDATE collections SET collected_via = ? WHERE member_id = ? AND post_id = ?')
            .run(JSON.stringify(curVia), uid, rootPid);
        }
      }
    } else if (existing) {
      const nextVia = JSON.parse(existing.collected_via || '[]').filter(v => v !== via);
      if (nextVia.length === 0) {
        db.prepare('DELETE FROM collections WHERE member_id = ? AND post_id = ?').run(uid, rootPid);
      } else {
        db.prepare('UPDATE collections SET collected_via = ? WHERE member_id = ? AND post_id = ?')
          .run(JSON.stringify(nextVia), uid, rootPid);
      }
    }
  }

  function formatPost(pid, uid) {
    if (!isVisible(pid)) return null;
    const p = db.prepare(`
      SELECT p.*, m.name AS author_name, m.login AS author_login
      FROM posts p JOIN members m ON m.id = p.author
      WHERE p.id = ?
    `).get(pid);
    if (!p) return null;
    const now = nowIso();
    const m = postMetrics(pid);
    const ownVote = uid ? (db.prepare('SELECT value FROM votes WHERE post_id = ? AND member_id = ?').get(pid, uid)?.value ?? 0) : 0;
    const pinned = Boolean(db.prepare('SELECT 1 FROM pins WHERE post_id = ? AND (expires IS NULL OR expires > ?) LIMIT 1').get(pid, now));
    const saved = uid ? Boolean(db.prepare('SELECT 1 FROM saves WHERE post_id = ? AND member_id = ? LIMIT 1').get(pid, uid)) : false;
    const watching = uid ? Boolean(db.prepare('SELECT 1 FROM watches WHERE post_id = ? AND member_id = ? LIMIT 1').get(pid, uid)) : false;
    const rootPid = p.parent_id ?? p.id;
    const colRow = uid ? db.prepare('SELECT collected_via FROM collections WHERE post_id = ? AND member_id = ?').get(rootPid, uid) : null;
    return {
      id: p.id,
      kind: p.kind,
      parent_id: p.parent_id ?? null,
      author: p.author,
      title: p.title,
      slug: p.slug,
      body: p.body,
      tags: JSON.parse(p.tags || '[]'),
      refs: JSON.parse(p.refs || '[]'),
      visibility: p.visibility,
      locked: Boolean(p.locked),
      version: p.version,
      views: m.views,
      source_id: p.source_id || null,
      source_kind: p.source_kind || 'community',
      source_stage: p.source_stage || '',
      source_digest: p.source_digest || '',
      source_url: p.source_url || '',
      source_version: p.source_version || 1,
      license: p.license || (p.source_kind === 'kn' || p.source_kind === 'guide' ? 'CC-BY-4.0' : DEFAULT_MEMBER_LICENSE),
      ai_assisted: Boolean(p.ai_assisted),
      accepted_id: m.acceptedId,
      created: p.created,
      updated: p.updated,
      name: p.author_name,
      login: p.author_login,
      score: m.score,
      own_vote: ownVote,
      replies: m.replies,
      answers_count: m.answersCount,
      saves_count: m.savesCount,
      pinned,
      saved,
      watching,
      collected: Boolean(colRow),
      collected_via: colRow ? JSON.parse(colRow.collected_via || '[]') : [],
      forge_power: m.forge_power,
      rarity: m.rarity,
      rarity_label: m.rarity_label,
      rarity_rank: m.rarity_rank,
      next_rarity: m.next_rarity,
      next_threshold: m.next_threshold,
      rarity_progress_pct: m.rarity_progress_pct,
    };
  }

  function publishDraftRow(d, actorId) {
    const now = nowIso();
    const authorRow = db.prepare('SELECT * FROM members WHERE id = ?').get(d.author);
    if (!authorRow || authorRow.suspended || authorRow.deleted_at !== null) {
      throw httpError(403, 'Author is suspended or deleted');
    }
    if (d.parent_id !== null) {
      const parent = db.prepare('SELECT * FROM posts WHERE id = ?').get(d.parent_id);
      if (!parent || parent.kind !== 'question' || parent.locked || !isVisible(parent.id)) {
        throw httpError(422, 'Answer parent unavailable');
      }
    }
    let post;
    let isNewRoot = false;
    const slug = slugify(d.title);
    if (d.post_id === null) {
      const info = db.prepare(`
        INSERT INTO posts(kind, parent_id, author, title, slug, body, tags, refs, license, ai_assisted, created, updated)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(d.kind, d.parent_id, d.author, d.title, slug, d.body, d.tags, d.refs || '[]', d.license || DEFAULT_MEMBER_LICENSE, d.ai_assisted ? 1 : 0, now, now);
      post = db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(info.lastInsertRowid));
      isNewRoot = post.parent_id === null;
      if (post.parent_id !== null) syncCollection(d.author, post.parent_id, 'replied', true);
    } else {
      const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(d.post_id);
      if (!existing || existing.version !== d.base_version || existing.locked || !isVisible(existing.id)) {
        throw httpError(409, 'Published version changed or locked');
      }
      db.prepare(`
        UPDATE posts SET title = ?, slug = ?, body = ?, tags = ?, refs = ?, license = ?, ai_assisted = ?, version = version + 1, updated = ?
        WHERE id = ?
      `).run(d.title, slug, d.body, d.tags, d.refs || '[]', d.license || DEFAULT_MEMBER_LICENSE, d.ai_assisted ? 1 : 0, now, existing.id);
      post = db.prepare('SELECT * FROM posts WHERE id = ?').get(existing.id);
    }

    db.prepare('INSERT INTO revisions(post_id, version, body, title, tags, refs, license, ai_assisted, actor, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(post.id, post.version, post.body, post.title, post.tags, post.refs || '[]', post.license || DEFAULT_MEMBER_LICENSE, post.ai_assisted ? 1 : 0, actorId, now);
    db.prepare(`
      UPDATE drafts SET state = 'published', post_id = ?, scheduled_for = NULL, scheduled_by = NULL,
        review_note = '', version = version + 1, updated = ?
      WHERE id = ?
    `).run(post.id, now, d.id);

    const watchRoot = post.parent_id ?? post.id;
    const watchers = db.prepare(`
      SELECT m.id FROM members m
      WHERE m.notifications = 1 AND m.suspended = 0 AND m.deleted_at IS NULL AND m.id <> ?
        AND m.id IN (SELECT member_id FROM watches WHERE post_id = ?)
    `).all(actorId, watchRoot);
    for (const w of watchers) {
      db.prepare('INSERT INTO notifications(member_id, post_id, message, created) VALUES (?, ?, ?, ?)')
        .run(w.id, post.id, 'A watched thread was updated', now);
    }
    if (authorRow.notifications && !authorRow.suspended && authorRow.deleted_at === null) {
      db.prepare('INSERT INTO notifications(member_id, post_id, message, created) VALUES (?, ?, ?, ?)')
        .run(d.author, post.id, 'Your post is published', now);
    }
    if (isNewRoot) {
      const tags = JSON.parse(post.tags || '[]');
      const followerIds = new Set();
      for (const r of db.prepare('SELECT follower_id FROM author_follows WHERE author_id = ?').all(d.author)) {
        followerIds.add(r.follower_id);
      }
      for (const t of tags) {
        for (const r of db.prepare('SELECT member_id FROM tag_follows WHERE tag = ?').all(t)) {
          followerIds.add(r.member_id);
        }
      }
      followerIds.delete(d.author);
      followerIds.delete(actorId);
      const msg = `New ${post.kind} from a followed author or tag: ${post.title.slice(0, 100)}`;
      for (const fid of followerIds) {
        const m = db.prepare('SELECT id FROM members WHERE id = ? AND notifications = 1 AND suspended = 0 AND deleted_at IS NULL').get(fid);
        if (m) {
          db.prepare('INSERT INTO notifications(member_id, post_id, message, created) VALUES (?, ?, ?, ?)')
            .run(fid, post.id, msg, now);
        }
      }
    }
    db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
      .run(actorId, 'publish', post.id, 'Published draft ' + d.id, now);
    return post;
  }

  function query(op, args = {}, user = null) {
    const u = user?.id ?? null;
    const me = u ? db.prepare('SELECT * FROM members WHERE id = ? AND deleted_at IS NULL').get(u) : null;
    const lim = Math.min(50, Math.max(1, Number.isSafeInteger(toInt(args.limit)) ? toInt(args.limit) : 20));
    const offst = Math.min(10000, Math.max(0, Number.isSafeInteger(toInt(args.offset)) ? toInt(args.offset) : 0));
    const now = nowIso();

    if (op === 'feed') {
      const onlyFollowing = args.following === '1' || args.following === 'true' || args.following === true;
      const onlyCited = args.cited === '1' || args.cited === 'true' || args.cited === true;
      const filterRef = String(args.ref || '').trim().toLowerCase();
      const filterSource = String(args.source || '').trim().toLowerCase();
      if (onlyFollowing && !me) throw httpError(401, 'Sign in required');
      const q = String(args.q || '').slice(0, 200).trim().toLowerCase();
      const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
      const kind = String(args.kind || '');
      const tag = String(args.tag || '').trim().toLowerCase();
      const sort = String(args.sort || 'latest');

      const followedAuthors = onlyFollowing
        ? new Set(db.prepare('SELECT author_id FROM author_follows WHERE follower_id = ?').all(u).map(r => r.author_id))
        : null;
      const followedTags = onlyFollowing
        ? new Set(db.prepare('SELECT tag FROM tag_follows WHERE member_id = ?').all(u).map(r => r.tag))
        : null;

      const rows = db.prepare("SELECT * FROM posts WHERE parent_id IS NULL AND visibility = 'public'").all();
      const matched = [];
      for (const row of rows) {
        if (kind && row.kind !== kind) continue;
        const srcKind = row.source_kind || 'community';
        if (filterSource && srcKind !== filterSource) continue;
        const rowTags = JSON.parse(row.tags || '[]');
        const rowRefs = JSON.parse(row.refs || '[]');
        if (tag && !rowTags.includes(tag)) continue;
        if (filterRef && !rowRefs.includes(filterRef)) continue;
        if (onlyCited && rowRefs.length === 0 && srcKind !== 'kn' && srcKind !== 'guide') continue;
        if (onlyFollowing) {
          const hit = followedAuthors.has(row.author) || rowTags.some(t => followedTags.has(t));
          if (!hit) continue;
        }
        if (tokens.length) {
          const hay = ((row.source_id || '') + ' ' + row.title + ' ' + (row.source_digest || '') + ' ' + row.body + ' ' + rowTags.join(' ') + ' ' + rowRefs.join(' ')).toLowerCase();
          if (!tokens.every(tok => hay.includes(tok))) continue;
        }
        const pinnedMatch = Boolean(db.prepare(`
          SELECT 1 FROM pins
          WHERE post_id = ? AND (expires IS NULL OR expires > ?)
            AND (scope = 'home' OR (scope = 'tag' AND tag = ?))
          LIMIT 1
        `).get(row.id, now, tag));
        const fp = postMetrics(row.id).forge_power;
        matched.push({ row, pinnedMatch, fp });
      }
      matched.sort((a, b) => {
        if (a.pinnedMatch !== b.pinnedMatch) return a.pinnedMatch ? -1 : 1;
        if (sort === 'top' && a.fp !== b.fp) return b.fp - a.fp;
        if (a.row.created !== b.row.created) return a.row.created < b.row.created ? 1 : -1;
        return b.row.id - a.row.id;
      });
      return matched.slice(offst, offst + lim).map(x => formatPost(x.row.id, u));
    }

    if (op === 'draw') {
      const count = toInt(args.count) >= 3 ? 3 : 1;
      const pool = String(args.pool || 'all').trim().toLowerCase();
      const excludeSet = new Set(
        String(args.exclude || '')
          .split(',')
          .map(s => Number(s.trim()))
          .filter(n => Number.isSafeInteger(n) && n > 0)
      );
      const allVisible = db.prepare("SELECT * FROM posts WHERE parent_id IS NULL AND visibility = 'public'").all();
      const eligible = allVisible.filter(row => {
        const tags = JSON.parse(row.tags || '[]');
        const refs = JSON.parse(row.refs || '[]');
        const srcKind = row.source_kind || 'community';
        if (pool === 'all') return true;
        if (pool === 'kn') return srcKind === 'kn';
        if (pool === 'guides') return srcKind === 'guide';
        if (pool === 'notes') return row.kind === 'article' && srcKind === 'community';
        if (pool === 'season') return row.kind === 'article' && tags.includes('season-notes');
        if (pool === 'field') return row.kind === 'article' && srcKind === 'community' && !tags.includes('season-notes');
        if (pool === 'assay') return row.kind === 'question';
        if (pool === 'hall') return row.kind === 'discussion';
        if (pool === 'grounded') return refs.length > 0 || srcKind === 'kn' || srcKind === 'guide';
        return true;
      });
      let candidates = eligible.filter(r => !excludeSet.has(r.id));
      let cycleReset = false;
      if (eligible.length > 0 && candidates.length === 0) {
        candidates = eligible;
        cycleReset = true;
      }
      const formatted = candidates.map(r => formatPost(r.id, u)).filter(Boolean);
      const cards = weightedDraw(formatted, count);
      return { cards, pool, total_eligible: eligible.length, cycle_reset: cycleReset };
    }

    if (op === 'thread') {
      let pid = toInt(args.id);
      if (!Number.isSafeInteger(pid) && args.source_id) {
        const bySrc = db.prepare('SELECT id FROM posts WHERE lower(source_id) = lower(?) LIMIT 1').get(String(args.source_id).trim());
        pid = bySrc ? bySrc.id : NaN;
      }
      if (!Number.isSafeInteger(pid) || !isVisible(pid)) throw httpError(404, 'Post not found');
      const post = formatPost(pid, u);
      const ansRows = db.prepare("SELECT id FROM posts WHERE parent_id = ? AND visibility = 'public'").all(pid);
      const answersWithOrder = ansRows.map(r => ({
        id: r.id,
        pinned: Boolean(db.prepare("SELECT 1 FROM pins WHERE post_id = ? AND scope = 'thread' AND (expires IS NULL OR expires > ?) LIMIT 1").get(r.id, now)),
        accepted: post.accepted_id === r.id,
      }));
      answersWithOrder.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (a.accepted !== b.accepted) return a.accepted ? -1 : 1;
        return a.id - b.id;
      });
      const answers = answersWithOrder.slice(offst, offst + lim).map(a => formatPost(a.id, u));

      const comRows = db.prepare(`
        SELECT c.*, m.name AS author_name
        FROM comments c JOIN members m ON m.id = c.author
        WHERE c.post_id = ? AND c.visibility = 'public'
      `).all(pid).map(c => ({
        id: c.id,
        post_id: c.post_id,
        parent_id: c.parent_id ?? null,
        author: c.author,
        body: c.body,
        visibility: c.visibility,
        version: c.version,
        created: c.created,
        name: c.author_name,
        score: db.prepare('SELECT COALESCE(SUM(value), 0) AS s FROM votes WHERE comment_id = ?').get(c.id).s,
        own_vote: u ? (db.prepare('SELECT value FROM votes WHERE comment_id = ? AND member_id = ?').get(c.id, u)?.value ?? 0) : 0,
        pinned: Boolean(db.prepare('SELECT 1 FROM pins WHERE comment_id = ? AND (expires IS NULL OR expires > ?) LIMIT 1').get(c.id, now)),
      }));
      comRows.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return a.id - b.id;
      });
      return { post, answers, comments: comRows.slice(offst, offst + lim) };
    }

    if (op === 'profile') {
      const mid = toInt(args.id);
      if (!Number.isSafeInteger(mid)) throw httpError(404, 'Member not found');
      const m = db.prepare('SELECT * FROM members WHERE id = ?').get(mid);
      if (!m) throw httpError(404, 'Member not found');
      const followerCount = db.prepare('SELECT COUNT(*) AS c FROM author_follows WHERE author_id = ?').get(m.id).c;
      const following = u ? Boolean(db.prepare('SELECT 1 FROM author_follows WHERE follower_id = ? AND author_id = ? LIMIT 1').get(u, m.id)) : false;
      const posts = (m.activity && m.deleted_at === null)
        ? db.prepare('SELECT id FROM posts WHERE author = ? ORDER BY id DESC').all(m.id).filter(r => isVisible(r.id)).slice(offst, offst + lim).map(r => formatPost(r.id, u))
        : [];
      return {
        id: m.id,
        login: m.login,
        name: m.name,
        bio: m.bio,
        website: m.website,
        role: m.role,
        joined: m.joined,
        deleted: m.deleted_at !== null,
        follower_count: followerCount,
        following,
        posts,
      };
    }

    if (op === 'tags') {
      const maxTags = Math.min(100, Math.max(1, Number.isSafeInteger(toInt(args.limit)) ? toInt(args.limit) : 50));
      const counts = new Map();
      for (const r of db.prepare("SELECT tags FROM posts WHERE parent_id IS NULL AND visibility = 'public'").all()) {
        for (const t of JSON.parse(r.tags || '[]')) counts.set(t, (counts.get(t) || 0) + 1);
      }
      const userTags = u ? new Set(db.prepare('SELECT tag FROM tag_follows WHERE member_id = ?').all(u).map(r => r.tag)) : new Set();
      return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, maxTags)
        .map(([tag, count]) => ({ tag, count, following: userTags.has(tag) }));
    }

    if (op === 'sitemap') {
      const maxUrls = Math.min(1000, Math.max(1, Number.isSafeInteger(toInt(args.limit)) ? toInt(args.limit) : 500));
      return db.prepare("SELECT id, slug, updated, created FROM posts WHERE parent_id IS NULL AND visibility = 'public' ORDER BY updated DESC, id DESC LIMIT ?").all(maxUrls);
    }

    if (op === 'stats') {
      const rows = db.prepare("SELECT id, kind, tags, refs, source_kind FROM posts WHERE parent_id IS NULL AND visibility = 'public'").all();
      let kn = 0, guides = 0, seasonNotes = 0, fieldNotes = 0, communityNotes = 0, articles = 0, questions = 0, discussions = 0, grounded = 0;
      const byRarity = { mythic: 0, legendary: 0, epic: 0, rare: 0, common: 0 };
      for (const r of rows) {
        const tags = JSON.parse(r.tags || '[]');
        const refs = JSON.parse(r.refs || '[]');
        const srcKind = r.source_kind || 'community';
        if (srcKind === 'kn') kn++;
        else if (srcKind === 'guide') guides++;
        if (r.kind === 'article') {
          articles++;
          if (srcKind === 'community') {
            communityNotes++;
            if (tags.includes('season-notes')) seasonNotes++;
            else fieldNotes++;
          }
        } else if (r.kind === 'question') questions++;
        else if (r.kind === 'discussion') discussions++;
        if (refs.length > 0 || srcKind === 'kn' || srcKind === 'guide') grounded++;
        const rk = postMetrics(r.id).rarity;
        byRarity[rk] = (byRarity[rk] || 0) + 1;
      }
      return {
        total: rows.length,
        kn,
        guides,
        season_notes: seasonNotes,
        field_notes: fieldNotes,
        community_notes: communityNotes,
        articles,
        questions,
        discussions,
        grounded,
        by_rarity: byRarity,
      };
    }

    if (!u || !me) throw httpError(401, 'Sign in required');

    if (op === 'me') {
      const unread = db.prepare('SELECT id, post_id FROM notifications WHERE member_id = ? AND read = 0').all(u)
        .filter(n => n.post_id === null || isVisible(n.post_id)).length;
      const collectionCount = db.prepare('SELECT post_id FROM collections WHERE member_id = ?').all(u)
        .filter(c => isVisible(c.post_id)).length;
      const followedAuthors = db.prepare(`
        SELECT m.id, m.login, m.name
        FROM author_follows af JOIN members m ON m.id = af.author_id
        WHERE af.follower_id = ? AND m.deleted_at IS NULL
        ORDER BY m.name ASC
      `).all(u);
      const followedTags = db.prepare('SELECT tag FROM tag_follows WHERE member_id = ? ORDER BY tag ASC').all(u).map(r => r.tag);
      return { ...formatMember(me), unread_notifications: unread, collection_count: collectionCount, followed_authors: followedAuthors, followed_tags: followedTags };
    }

    if (op === 'collection') {
      const filterRarity = String(args.rarity || '').trim().toLowerCase();
      const onlyUpgraded = args.upgraded === '1' || args.upgraded === 'true';
      const rows = db.prepare('SELECT * FROM collections WHERE member_id = ? ORDER BY collected_at DESC, post_id DESC').all(u)
        .filter(c => isVisible(c.post_id));
      const byRarity = { mythic: 0, legendary: 0, epic: 0, rare: 0, common: 0 };
      let upgradedCount = 0;
      const enriched = rows.map(c => {
        const post = formatPost(c.post_id, u);
        const curRank = rarityRank(post.rarity);
        const oldRank = rarityRank(c.collected_rarity);
        const upgraded = curRank > oldRank;
        byRarity[post.rarity] = (byRarity[post.rarity] || 0) + 1;
        if (upgraded) upgradedCount++;
        return {
          ...post,
          collected_fp: c.collected_fp,
          collected_rarity: c.collected_rarity,
          collected_at: c.collected_at,
          collected_via: JSON.parse(c.collected_via || '[]'),
          upgraded,
          tiers_gained: Math.max(0, curRank - oldRank),
        };
      });
      const filtered = enriched.filter(item =>
        (!filterRarity || item.rarity === filterRarity) &&
        (!onlyUpgraded || item.upgraded)
      );
      return {
        summary: { total: enriched.length, upgraded: upgradedCount, by_rarity: byRarity },
        items: filtered.slice(offst, offst + lim),
      };
    }

    if (op === 'history') {
      const pid = toInt(args.id);
      const p = Number.isSafeInteger(pid) ? db.prepare('SELECT id, author FROM posts WHERE id = ?').get(pid) : null;
      if (!p || p.author !== u || !isVisible(p.id)) throw httpError(404, 'Publication history not available');
      return db.prepare('SELECT version, title, body, tags, refs, created FROM revisions WHERE post_id = ? ORDER BY version DESC LIMIT ? OFFSET ?')
        .all(pid, lim, offst).map(r => ({ ...r, tags: JSON.parse(r.tags || '[]'), refs: JSON.parse(r.refs || '[]') }));
    }

    if (op === 'writing') {
      return db.prepare('SELECT * FROM drafts WHERE author = ? ORDER BY updated DESC, id DESC LIMIT ? OFFSET ?').all(u, lim, offst).map(formatDraft);
    }

    if (op === 'draft') {
      const did = toInt(args.id);
      if (!Number.isSafeInteger(did)) throw httpError(404, 'Draft not found');
      const d = db.prepare('SELECT * FROM drafts WHERE id = ?').get(did);
      if (!d) throw httpError(404, 'Draft not found');
      const allowed = d.author === u || ((d.state === 'submitted' || d.state === 'scheduled') && ['editor', 'admin'].includes(me.role));
      if (!allowed) throw httpError(404, 'Draft not found');
      return formatDraft(d);
    }

    if (op === 'saved') {
      return db.prepare('SELECT post_id FROM saves WHERE member_id = ? ORDER BY post_id DESC').all(u)
        .filter(s => isVisible(s.post_id)).slice(offst, offst + lim).map(s => formatPost(s.post_id, u));
    }

    if (op === 'notifications') {
      return db.prepare(`
        SELECT n.*, p.slug AS post_slug
        FROM notifications n LEFT JOIN posts p ON p.id = n.post_id
        WHERE n.member_id = ?
        ORDER BY n.id DESC
      `).all(u)
        .filter(n => n.post_id === null || isVisible(n.post_id))
        .slice(offst, offst + lim)
        .map(n => ({ id: n.id, member_id: n.member_id, post_id: n.post_id ?? null, post_slug: n.post_slug ?? null, message: n.message, read: Boolean(n.read), created: n.created }));
    }

    if (op === 'subscriptions') {
      return {
        authors: db.prepare(`
          SELECT m.id, m.login, m.name, m.bio
          FROM author_follows af JOIN members m ON m.id = af.author_id
          WHERE af.follower_id = ? AND m.deleted_at IS NULL
          ORDER BY m.name ASC
        `).all(u),
        tags: db.prepare('SELECT tag FROM tag_follows WHERE member_id = ? ORDER BY tag ASC').all(u).map(r => r.tag),
      };
    }

    if (op === 'export') {
      return {
        exported_at: now,
        member: formatMember(me),
        drafts: db.prepare('SELECT * FROM drafts WHERE author = ? ORDER BY id ASC').all(u).map(formatDraft),
        posts: db.prepare('SELECT * FROM posts WHERE author = ? ORDER BY id ASC').all(u).map(p => ({ ...p, tags: JSON.parse(p.tags || '[]'), refs: JSON.parse(p.refs || '[]'), locked: Boolean(p.locked) })),
        comments: db.prepare('SELECT * FROM comments WHERE author = ? ORDER BY id ASC').all(u),
        saves: db.prepare('SELECT post_id FROM saves WHERE member_id = ? ORDER BY post_id ASC').all(u).map(r => r.post_id),
        collections: db.prepare('SELECT * FROM collections WHERE member_id = ? ORDER BY collected_at DESC').all(u).map(c => ({ ...c, collected_via: JSON.parse(c.collected_via || '[]') })),
        watches: db.prepare('SELECT post_id FROM watches WHERE member_id = ? ORDER BY post_id ASC').all(u).map(r => r.post_id),
        subscriptions: {
          authors: db.prepare('SELECT author_id FROM author_follows WHERE follower_id = ? ORDER BY author_id ASC').all(u).map(r => r.author_id),
          tags: db.prepare('SELECT tag FROM tag_follows WHERE member_id = ? ORDER BY tag ASC').all(u).map(r => r.tag),
        },
        notifications: db.prepare('SELECT * FROM notifications WHERE member_id = ? ORDER BY id ASC').all(u).map(n => ({ ...n, read: Boolean(n.read) })),
      };
    }

    if (op === 'admin' && ['editor', 'moderator', 'admin'].includes(me.role) && !me.suspended) {
      const isEd = ['editor', 'admin'].includes(me.role);
      const isMod = ['moderator', 'admin'].includes(me.role);
      return {
        review: isEd ? db.prepare("SELECT * FROM drafts WHERE state = 'submitted' ORDER BY id ASC LIMIT 50").all().map(formatDraft) : [],
        scheduled: isEd ? db.prepare("SELECT * FROM drafts WHERE state = 'scheduled' ORDER BY scheduled_for ASC, id ASC LIMIT 50").all().map(formatDraft) : [],
        reports: isMod ? db.prepare('SELECT * FROM reports ORDER BY id DESC LIMIT 50').all().map(r => ({ ...r, resolved: Boolean(r.resolved) })) : [],
        members: isMod ? db.prepare('SELECT id, login, name, role, suspended, deleted_at FROM members ORDER BY id ASC LIMIT 50').all().map(m => ({ id: m.id, login: m.login, name: m.name, role: m.role, suspended: Boolean(m.suspended), deleted: m.deleted_at !== null })) : [],
        audit: isMod ? db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 50').all() : [],
      };
    }

    throw httpError(403, 'Operation not permitted');
  }

  function command(op, args, key, user) {
    const u = user?.id ?? null;
    if (!u) throw httpError(401, 'Sign in required');
    if (typeof key !== 'string' || key.length < 16 || key.length > 100) {
      throw httpError(422, 'Idempotency key required');
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw httpError(422, 'Identity/grants are server owned');
    }
    for (const bad of FORBIDDEN_ARGS) {
      if (Object.hasOwn(args, bad)) throw httpError(422, 'Identity/grants are server owned');
    }

    return withTx(() => {
      const now = nowIso();
      const me = db.prepare('SELECT * FROM members WHERE id = ?').get(u);
      if (!me || me.suspended || me.deleted_at !== null) throw httpError(403, 'Participation restricted');

      if (['draft_save', 'submit', 'schedule', 'unschedule', 'publish', 'reject', 'comment_edit', 'comment_withdraw', 'profile'].includes(op)) {
        const ver = toInt(args.version);
        if (!Number.isSafeInteger(ver) || ver < 1) throw httpError(422, 'Expected version required');
      }
      if (op === 'vote' && (args.value === undefined || args.value === null || !['post', 'comment'].includes(args.target))) {
        throw httpError(422, 'Vote value and target required');
      }
      if (['save', 'watch', 'follow_author', 'follow_tag'].includes(op) && (args.enabled === undefined || args.enabled === null)) {
        throw httpError(422, 'Desired state required');
      }

      const reqCanonical = canonicalJson({ op, args });
      const existingReceipt = db.prepare('SELECT request, result FROM receipts WHERE actor = ? AND key = ?').get(u, key);
      if (existingReceipt) {
        if (existingReceipt.request === reqCanonical) return JSON.parse(existingReceipt.result);
        throw httpError(409, 'Idempotency key reused with different input');
      }

      const bucket = minuteBucket();
      const rateRow = db.prepare('SELECT minute, count FROM rate WHERE member_id = ?').get(u);
      const nextCount = rateRow && rateRow.minute === bucket ? rateRow.count + 1 : 1;
      db.prepare('INSERT INTO rate(member_id, minute, count) VALUES (?, ?, ?) ON CONFLICT(member_id) DO UPDATE SET minute = excluded.minute, count = excluded.count')
        .run(u, bucket, nextCount);
      if (nextCount > 120) throw httpError(429, 'Please slow down');

      const target = toInt(args.id);
      let result;

      if (op === 'draft_create' || op === 'draft_save') {
        const tags = normalizeTags(args.tags);
        const hasRefs = Object.hasOwn(args, 'refs');
        const refs = hasRefs ? normalizeRefs(args.refs) : [];
        const title = String(args.title ?? '').trim();
        const body = String(args.body ?? '');
        const bodyBytes = Buffer.byteLength(body, 'utf8');
        const hasLicense = Object.hasOwn(args, 'license') && args.license !== undefined && args.license !== null && args.license !== '';
        const license = hasLicense ? normalizeLicense(args.license, null) : DEFAULT_MEMBER_LICENSE;
        if (!license) throw httpError(422, 'License must be All-Rights-Reserved, CC-BY-4.0, or Apache-2.0');
        const hasAi = Object.hasOwn(args, 'ai_assisted');
        const aiAssisted = hasAi ? Boolean(toBool(args.ai_assisted)) : false;
        if (title.length < 1 || title.length > 180) throw httpError(422, 'Title must be 1 to 180 characters');
        if (bodyBytes < 1 || bodyBytes > 131072) throw httpError(422, 'Body must be 1 to 131072 bytes');

        if (op === 'draft_create') {
          if (!KINDS.has(args.kind)) throw httpError(422, 'Invalid post kind');
          const parentId = toInt(args.parent_id);
          const postId = toInt(args.post_id);
          if (args.kind === 'answer') {
            if (!Number.isSafeInteger(parentId)) throw httpError(422, 'Answer requires an open question');
            const parent = db.prepare('SELECT * FROM posts WHERE id = ?').get(parentId);
            if (!parent || parent.kind !== 'question' || parent.locked || !isVisible(parent.id)) {
              throw httpError(422, 'Answer requires an open question');
            }
          } else if (parentId !== null) {
            throw httpError(422, 'Only answers have parents');
          }
          let baseVersion = null;
          let initLicense = license;
          let initAi = aiAssisted;
          if (postId !== null) {
            const p = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
            if (!p || p.author !== u || p.locked || !isVisible(p.id)) throw httpError(403, 'Cannot edit this post');
            if (p.source_id) throw httpError(403, 'Git-synced knowledge entries must be edited in their source repository');
            if (p.kind !== args.kind || (p.parent_id ?? null) !== (parentId ?? null)) {
              throw httpError(422, 'Post kind and parent are immutable');
            }
            baseVersion = p.version;
            if (!hasLicense) initLicense = p.license || DEFAULT_MEMBER_LICENSE;
            if (!hasAi) initAi = Boolean(p.ai_assisted);
          }
          const info = db.prepare(`
            INSERT INTO drafts(author, post_id, parent_id, kind, title, body, tags, refs, license, ai_assisted, base_version, updated)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(u, postId, parentId, args.kind, title, body, JSON.stringify(tags), JSON.stringify(refs), initLicense, initAi ? 1 : 0, baseVersion, now);
          result = formatDraft(db.prepare('SELECT * FROM drafts WHERE id = ?').get(Number(info.lastInsertRowid)));
        } else {
          if (!Number.isSafeInteger(target)) throw httpError(404, 'Draft not found');
          const d = db.prepare('SELECT * FROM drafts WHERE id = ? AND author = ?').get(target, u);
          if (!d) throw httpError(404, 'Draft not found');
          if (d.version !== toInt(args.version) || d.state === 'published') {
            throw httpError(409, 'Draft changed; reload before saving');
          }
          const nextRefs = hasRefs ? JSON.stringify(refs) : (d.refs || '[]');
          const nextLicense = hasLicense ? license : (d.license || DEFAULT_MEMBER_LICENSE);
          const nextAi = hasAi ? (aiAssisted ? 1 : 0) : (d.ai_assisted ? 1 : 0);
          db.prepare(`
            UPDATE drafts SET title = ?, body = ?, tags = ?, refs = ?, license = ?, ai_assisted = ?, state = 'private', scheduled_for = NULL,
              scheduled_by = NULL, review_note = '', version = version + 1, updated = ?
            WHERE id = ?
          `).run(title, body, JSON.stringify(tags), nextRefs, nextLicense, nextAi, now, d.id);
          result = formatDraft(db.prepare('SELECT * FROM drafts WHERE id = ?').get(d.id));
        }
      } else if (['submit', 'schedule', 'unschedule', 'publish', 'reject'].includes(op)) {
        if (!Number.isSafeInteger(target)) throw httpError(404, 'Draft not found');
        const d = db.prepare('SELECT * FROM drafts WHERE id = ?').get(target);
        const visibleToActor = d && (d.author === u || ((d.state === 'submitted' || d.state === 'scheduled') && ['editor', 'admin'].includes(me.role)));
        if (!visibleToActor) throw httpError(404, 'Draft not found');
        if (d.version !== toInt(args.version) || d.state === 'published') throw httpError(409, 'Draft version changed');

        if (op === 'publish') {
          if (!['editor', 'admin'].includes(me.role) && (d.kind === 'article' || d.author !== u)) {
            throw httpError(403, 'Article requires editor review');
          }
          const p = publishDraftRow(d, u);
          result = { id: p.id, slug: p.slug, version: p.version };
        } else if (op === 'schedule') {
          if (!['editor', 'admin'].includes(me.role) && (d.kind === 'article' || d.author !== u)) {
            throw httpError(403, 'Article scheduling requires editor review');
          }
          const authorRow = db.prepare('SELECT * FROM members WHERE id = ?').get(d.author);
          if (!authorRow || authorRow.suspended || authorRow.deleted_at !== null) {
            throw httpError(403, 'Author is suspended or deleted');
          }
          const schedIso = toIsoUtc(args.scheduled_for);
          if (!schedIso) throw httpError(422, 'Valid scheduled timestamp required');
          const schedMs = Date.parse(schedIso);
          if (schedMs <= nowMs() || schedMs > nowMs() + 365 * 86400 * 1000) {
            throw httpError(422, 'Scheduled time must be in the future (within 365 days)');
          }
          if (d.parent_id !== null) {
            const parent = db.prepare('SELECT * FROM posts WHERE id = ?').get(d.parent_id);
            if (!parent || parent.kind !== 'question' || parent.locked || !isVisible(parent.id)) {
              throw httpError(422, 'Answer parent unavailable');
            }
          }
          if (d.post_id !== null) {
            const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(d.post_id);
            if (!existing || existing.version !== d.base_version || existing.locked || !isVisible(existing.id)) {
              throw httpError(409, 'Published version changed or locked');
            }
          }
          db.prepare(`
            UPDATE drafts SET state = 'scheduled', scheduled_for = ?, scheduled_by = ?, review_note = '', version = version + 1, updated = ?
            WHERE id = ?
          `).run(schedIso, u, now, d.id);
          db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
            .run(u, 'schedule', d.id, `Scheduled draft ${d.id} for ${schedIso}`, now);
          result = formatDraft(db.prepare('SELECT * FROM drafts WHERE id = ?').get(d.id));
        } else if (op === 'unschedule') {
          if (d.state !== 'scheduled') throw httpError(422, 'Draft is not scheduled');
          db.prepare(`
            UPDATE drafts SET state = 'private', scheduled_for = NULL, scheduled_by = NULL, version = version + 1, updated = ?
            WHERE id = ?
          `).run(now, d.id);
          db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
            .run(u, 'unschedule', d.id, `Cancelled scheduled publication for draft ${d.id}`, now);
          result = formatDraft(db.prepare('SELECT * FROM drafts WHERE id = ?').get(d.id));
        } else if (op === 'submit') {
          if (d.author !== u) throw httpError(403, 'Only the author can submit a draft');
          db.prepare(`
            UPDATE drafts SET state = 'submitted', scheduled_for = NULL, scheduled_by = NULL, review_note = '', version = version + 1, updated = ?
            WHERE id = ?
          `).run(now, d.id);
          db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
            .run(u, 'submit', d.id, String(args.reason || 'Submitted for review').slice(0, 1000), now);
          result = formatDraft(db.prepare('SELECT * FROM drafts WHERE id = ?').get(d.id));
        } else {
          // reject
          if (!['editor', 'admin'].includes(me.role)) throw httpError(403, 'Editor required');
          const why = String(args.reason || '').trim();
          if (why.length < 3 || why.length > 1000) throw httpError(422, 'Review feedback (3 to 1000 chars) is required');
          db.prepare(`
            UPDATE drafts SET state = 'rejected', scheduled_for = NULL, scheduled_by = NULL, review_note = ?, version = version + 1, updated = ?
            WHERE id = ?
          `).run(why, now, d.id);
          const authorRow = db.prepare('SELECT * FROM members WHERE id = ?').get(d.author);
          if (authorRow && authorRow.notifications && !authorRow.suspended && authorRow.deleted_at === null) {
            db.prepare('INSERT INTO notifications(member_id, post_id, message, created) VALUES (?, NULL, ?, ?)')
              .run(d.author, 'Draft returned for changes: ' + why.slice(0, 180), now);
          }
          db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
            .run(u, 'reject', d.id, why, now);
          result = formatDraft(db.prepare('SELECT * FROM drafts WHERE id = ?').get(d.id));
        }
      } else if (['comment', 'comment_edit', 'comment_withdraw', 'vote', 'save', 'watch', 'accept', 'withdraw', 'report'].includes(op)) {
        let c = null;
        let postTarget = target;
        if (op === 'comment_edit' || op === 'comment_withdraw' || (op === 'vote' && args.target === 'comment')) {
          if (!Number.isSafeInteger(target)) throw httpError(404, 'Post not found');
          c = db.prepare('SELECT * FROM comments WHERE id = ?').get(target);
          postTarget = c ? c.post_id : null;
        }
        const p = Number.isSafeInteger(postTarget) ? db.prepare('SELECT * FROM posts WHERE id = ?').get(postTarget) : null;
        if (!p || !isVisible(p.id)) throw httpError(404, 'Post not found');
        const rootId = p.parent_id ?? p.id;
        const rootPost = rootId === p.id ? p : db.prepare('SELECT locked FROM posts WHERE id = ?').get(rootId);
        if (p.locked || rootPost?.locked) throw httpError(403, 'Thread is locked');

        if (op === 'comment') {
          const body = String(args.body ?? '');
          const bytes = Buffer.byteLength(body, 'utf8');
          if (bytes < 1 || bytes > 16384) throw httpError(422, 'Reply body must be 1 to 16384 bytes');
          const parentCommentId = toInt(args.parent_id);
          if (parentCommentId !== null) {
            const pc = db.prepare("SELECT id FROM comments WHERE id = ? AND post_id = ? AND visibility = 'public'").get(parentCommentId, p.id);
            if (!pc) throw httpError(422, 'Reply parent belongs to another thread');
          }
          syncCollection(u, p.id, 'replied', true);
          const info = db.prepare('INSERT INTO comments(post_id, parent_id, author, body, created) VALUES (?, ?, ?, ?, ?)')
            .run(p.id, parentCommentId, u, body, now);
          const created = db.prepare('SELECT * FROM comments WHERE id = ?').get(Number(info.lastInsertRowid));
          const recipients = db.prepare(`
            SELECT id FROM members
            WHERE id <> ? AND notifications = 1 AND suspended = 0 AND deleted_at IS NULL
              AND (id = ? OR id IN (SELECT member_id FROM watches WHERE post_id = ?))
          `).all(u, p.author, p.id);
          for (const rec of recipients) {
            db.prepare('INSERT INTO notifications(member_id, post_id, message, created) VALUES (?, ?, ?, ?)')
              .run(rec.id, p.id, 'New reply in your thread', now);
          }
          result = { ...created, post: formatPost(rootId, u) };
        } else if (op === 'comment_edit' || op === 'comment_withdraw') {
          if (!c || c.author !== u || c.version !== toInt(args.version)) throw httpError(409, 'Reply owner/version mismatch');
          if (op === 'comment_edit') {
            const body = String(args.body ?? '');
            const bytes = Buffer.byteLength(body, 'utf8');
            if (bytes < 1 || bytes > 16384) throw httpError(422, 'Reply body must be 1 to 16384 bytes');
            db.prepare('UPDATE comments SET body = ?, version = version + 1 WHERE id = ?').run(body, c.id);
          } else {
            db.prepare("UPDATE comments SET visibility = 'hidden', version = version + 1 WHERE id = ?").run(c.id);
          }
          result = db.prepare('SELECT * FROM comments WHERE id = ?').get(c.id);
        } else if (op === 'vote') {
          const ownerId = args.target === 'comment' ? c.author : p.author;
          if (ownerId === u || (c && c.visibility !== 'public')) throw httpError(403, 'Cannot vote on this target');
          const val = toInt(args.value);
          if (![-1, 0, 1].includes(val)) throw httpError(422, 'Invalid vote');
          if (args.target === 'comment') {
            db.prepare('DELETE FROM votes WHERE member_id = ? AND comment_id = ?').run(u, c.id);
            if (val !== 0) db.prepare('INSERT INTO votes(member_id, post_id, comment_id, value) VALUES (?, NULL, ?, ?)').run(u, c.id, val);
            result = { value: val };
          } else {
            if (val === 1) syncCollection(u, p.id, 'upvoted', true);
            db.prepare('DELETE FROM votes WHERE member_id = ? AND post_id = ?').run(u, p.id);
            if (val !== 0) db.prepare('INSERT INTO votes(member_id, post_id, comment_id, value) VALUES (?, ?, NULL, ?)').run(u, p.id, val);
            if (val !== 1) syncCollection(u, p.id, 'upvoted', false);
            result = { value: val, post: formatPost(p.id, u) };
          }
        } else if (op === 'save') {
          const enabled = toBool(args.enabled);
          if (enabled === null) throw httpError(422, 'Desired state required');
          if (enabled) syncCollection(u, p.id, 'saved', true);
          db.prepare('DELETE FROM saves WHERE member_id = ? AND post_id = ?').run(u, p.id);
          if (enabled) db.prepare('INSERT INTO saves(member_id, post_id) VALUES (?, ?)').run(u, p.id);
          if (!enabled) syncCollection(u, p.id, 'saved', false);
          result = { ok: true, post: formatPost(p.id, u) };
        } else if (op === 'watch') {
          const enabled = toBool(args.enabled);
          if (enabled === null) throw httpError(422, 'Desired state required');
          db.prepare('DELETE FROM watches WHERE member_id = ? AND post_id = ?').run(u, p.id);
          if (enabled) db.prepare('INSERT INTO watches(member_id, post_id) VALUES (?, ?)').run(u, p.id);
          result = { ok: true };
        } else if (op === 'accept') {
          if (p.author !== u || p.kind !== 'question') throw httpError(403, 'Question author required');
          const answerId = toInt(args.answer_id);
          if (answerId !== null) {
            const ans = db.prepare('SELECT id, parent_id FROM posts WHERE id = ?').get(answerId);
            if (!ans || ans.parent_id !== p.id || !isVisible(ans.id)) {
              throw httpError(422, 'Answer belongs to another question');
            }
          }
          db.prepare('UPDATE posts SET accepted_id = ?, version = version + 1 WHERE id = ?').run(answerId, p.id);
          result = { ok: true };
        } else if (op === 'withdraw') {
          if (p.author !== u) throw httpError(403, 'Author required');
          db.prepare("UPDATE posts SET visibility = 'hidden', version = version + 1 WHERE id = ?").run(p.id);
          result = { ok: true };
        } else {
          // report
          const reason = String(args.reason ?? '').trim();
          if (reason.length < 3 || reason.length > 1000) throw httpError(422, 'Report reason must be 3 to 1000 characters');
          db.prepare('INSERT OR IGNORE INTO reports(reporter, post_id, reason) VALUES (?, ?, ?)').run(u, p.id, reason);
          result = { ok: true };
        }
      } else if (op === 'profile') {
        if (me.version !== toInt(args.version)) throw httpError(409, 'Profile changed');
        const name = String(args.name ?? '').trim();
        const bio = String(args.bio ?? '');
        const website = String(args.website ?? '').trim();
        if (name.length < 1 || name.length > 80) throw httpError(422, 'Display name must be 1 to 80 characters');
        if (bio.length > 1000) throw httpError(422, 'Bio must be at most 1000 characters');
        if (website && !WEBSITE_RE.test(website)) throw httpError(422, 'Website must start with https://');
        const activity = args.activity === undefined ? 1 : (toBool(args.activity) ? 1 : 0);
        const notifications = args.notifications === undefined ? 1 : (toBool(args.notifications) ? 1 : 0);
        db.prepare('UPDATE members SET name = ?, bio = ?, website = ?, activity = ?, notifications = ?, version = version + 1 WHERE id = ?')
          .run(name, bio, website, activity, notifications, u);
        result = formatMember(db.prepare('SELECT * FROM members WHERE id = ?').get(u));
      } else if (op === 'read_notification') {
        if (Number.isSafeInteger(target)) {
          db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND member_id = ?').run(target, u);
        }
        result = { ok: true };
      } else if (op === 'read_all_notifications') {
        const info = db.prepare('UPDATE notifications SET read = 1 WHERE member_id = ? AND read = 0').run(u);
        result = { ok: true, count: Number(info.changes) };
      } else if (op === 'follow_author') {
        if (!Number.isSafeInteger(target) || target === u) throw httpError(422, 'Valid other author required');
        const other = db.prepare('SELECT id FROM members WHERE id = ? AND deleted_at IS NULL').get(target);
        if (!other) throw httpError(404, 'Member not found');
        const enabled = toBool(args.enabled);
        if (enabled === null) throw httpError(422, 'Desired state required');
        db.prepare('DELETE FROM author_follows WHERE follower_id = ? AND author_id = ?').run(u, target);
        if (enabled) db.prepare('INSERT INTO author_follows(follower_id, author_id, created) VALUES (?, ?, ?)').run(u, target, now);
        result = { ok: true, following: enabled };
      } else if (op === 'follow_tag') {
        const cleanTag = String(args.tag ?? '').trim().toLowerCase();
        if (!TAG_RE.test(cleanTag)) throw httpError(422, 'Invalid tag');
        const enabled = toBool(args.enabled);
        if (enabled === null) throw httpError(422, 'Desired state required');
        db.prepare('DELETE FROM tag_follows WHERE member_id = ? AND tag = ?').run(u, cleanTag);
        if (enabled) db.prepare('INSERT INTO tag_follows(member_id, tag, created) VALUES (?, ?, ?)').run(u, cleanTag, now);
        result = { ok: true, tag: cleanTag, following: enabled };
      } else if (op === 'delete_account') {
        if (me.role !== 'member') throw httpError(403, 'Staff accounts require operator demotion before deletion');
        if (String(args.confirm_login ?? '') !== me.login) throw httpError(422, 'Typed login confirmation does not match');
        db.prepare(`
          UPDATE members SET name = 'Former member', bio = '', website = '',
            activity = 0, notifications = 0, deleted_at = ?, version = version + 1
          WHERE id = ?
        `).run(now, u);
        db.prepare('DELETE FROM sessions WHERE member_id = ?').run(u);
        db.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL').run(now, u);
        db.prepare('DELETE FROM drafts WHERE author = ?').run(u);
        db.prepare('DELETE FROM saves WHERE member_id = ?').run(u);
        db.prepare('DELETE FROM collections WHERE member_id = ?').run(u);
        db.prepare('DELETE FROM watches WHERE member_id = ?').run(u);
        db.prepare('DELETE FROM author_follows WHERE follower_id = ? OR author_id = ?').run(u, u);
        db.prepare('DELETE FROM tag_follows WHERE member_id = ?').run(u);
        db.prepare('DELETE FROM notifications WHERE member_id = ?').run(u);
        db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
          .run(u, 'delete_account', u, 'Self-service member account deletion', now);
        result = { ok: true, deleted: true };
      } else if (op === 'moderate') {
        const act = String(args.action || '');
        const why = String(args.reason || '').trim();
        if (!['moderator', 'admin'].includes(me.role) || why.length < 3 || why.length > 1000) {
          throw httpError(403, 'Staff role and reason required');
        }
        if (act === 'suspend' || act === 'unsuspend') {
          const m = Number.isSafeInteger(target) ? db.prepare('SELECT id, role, deleted_at FROM members WHERE id = ?').get(target) : null;
          if (!m || target === u || m.role !== 'member' || m.deleted_at !== null) {
            throw httpError(403, 'Cannot restrict this member');
          }
          db.prepare('UPDATE members SET suspended = ?, version = version + 1 WHERE id = ?').run(act === 'suspend' ? 1 : 0, target);
          db.prepare('DELETE FROM sessions WHERE member_id = ?').run(target);
          if (act === 'suspend') {
            db.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL').run(now, target);
          }
        } else if (act === 'resolve') {
          const info = db.prepare('UPDATE reports SET resolved = 1 WHERE id = ?').run(target);
          if (!info.changes) throw httpError(404, 'Report not found');
        } else if (args.target === 'comment') {
          const c = Number.isSafeInteger(target) ? db.prepare('SELECT * FROM comments WHERE id = ?').get(target) : null;
          if (!c) throw httpError(404, 'Reply not found');
          if (act === 'hide' || act === 'restore') {
            db.prepare('UPDATE comments SET visibility = ?, version = version + 1 WHERE id = ?').run(act === 'hide' ? 'hidden' : 'public', target);
          } else if (act === 'pin' || act === 'unpin') {
            db.prepare('DELETE FROM pins WHERE comment_id = ?').run(target);
            if (act === 'pin') {
              if (c.visibility !== 'public' || !isVisible(c.post_id)) throw httpError(422, 'Hidden target');
              const exp = toIsoUtc(args.expires);
              if (exp === undefined) throw httpError(422, 'Invalid expiry timestamp');
              db.prepare("INSERT INTO pins(comment_id, scope, tag, expires, actor, reason) VALUES (?, 'thread', '', ?, ?, ?)").run(target, exp, u, why);
            }
          } else {
            throw httpError(422, 'Unsupported reply action');
          }
        } else {
          const p = Number.isSafeInteger(target) ? db.prepare('SELECT * FROM posts WHERE id = ?').get(target) : null;
          if (!p) throw httpError(404, 'Post not found');
          if (act === 'hide' || act === 'restore') {
            db.prepare('UPDATE posts SET visibility = ?, version = version + 1 WHERE id = ?').run(act === 'hide' ? 'hidden' : 'public', target);
          } else if (act === 'lock' || act === 'unlock') {
            db.prepare('UPDATE posts SET locked = ?, version = version + 1 WHERE id = ?').run(act === 'lock' ? 1 : 0, target);
          } else if (act === 'pin' || act === 'unpin') {
            db.prepare('DELETE FROM pins WHERE post_id = ?').run(target);
            if (act === 'pin') {
              if (!isVisible(target)) throw httpError(422, 'Hidden target');
              const scope = String(args.scope || 'home');
              const tag = String(args.tag || '').trim().toLowerCase();
              const postTags = JSON.parse(p.tags || '[]');
              if (
                !['home', 'thread', 'tag'].includes(scope) ||
                (p.kind === 'answer' && scope !== 'thread') ||
                (p.kind !== 'answer' && scope === 'thread') ||
                (scope === 'tag' && !postTags.includes(tag))
              ) {
                throw httpError(422, 'Pin scope does not match target');
              }
              const exp = toIsoUtc(args.expires);
              if (exp === undefined) throw httpError(422, 'Invalid expiry timestamp');
              db.prepare('INSERT INTO pins(post_id, scope, tag, expires, actor, reason) VALUES (?, ?, ?, ?, ?, ?)').run(target, scope, tag, exp, u, why);
            }
          } else {
            throw httpError(422, 'Unsupported moderation action');
          }
        }
        db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)').run(u, act, target, why, now);
        result = { ok: true };
      } else {
        throw httpError(422, 'Unknown command');
      }

      db.prepare('INSERT INTO receipts(actor, key, request, result, created) VALUES (?, ?, ?, ?, ?)')
        .run(u, key, reqCanonical, JSON.stringify(result), now);
      return result;
    });
  }

  function session(op, args = {}) {
    return withTx(() => {
      const now = nowIso();
      if (op === 'create') {
        const id = toInt(args.id);
        const login = String(args.login || '');
        const token = String(args.token || '');
        const csrf = String(args.csrf || '');
        const m = db.prepare('SELECT * FROM members WHERE id = ?').get(id);
        if (m) {
          if (m.suspended) throw httpError(403, 'Participation restricted');
          if (m.deleted_at !== null) {
            db.prepare('UPDATE members SET login = ?, name = ?, deleted_at = NULL, activity = 1, notifications = 1, version = version + 1 WHERE id = ?')
              .run(login, login.slice(0, 80), m.id);
          } else {
            db.prepare('UPDATE members SET login = ? WHERE id = ?').run(login, m.id);
          }
        } else {
          db.prepare('INSERT INTO members(id, login, name, joined) VALUES (?, ?, ?, ?)').run(id, login, login.slice(0, 80), now);
        }
        db.prepare('DELETE FROM sessions WHERE expires < ?').run(now);
        const expires = new Date(nowMs() + 8 * 3600 * 1000).toISOString();
        db.prepare('INSERT INTO sessions(token, member_id, csrf, expires) VALUES (?, ?, ?, ?)').run(token, id, csrf, expires);
        return { ok: true };
      }
      if (op === 'lookup') {
        const s = db.prepare('SELECT * FROM sessions WHERE token = ? AND expires > ?').get(String(args.token || ''), now);
        if (!s) return null;
        const m = db.prepare('SELECT id FROM members WHERE id = ? AND suspended = 0 AND deleted_at IS NULL').get(s.member_id);
        return m ? { id: s.member_id, csrf: s.csrf } : null;
      }
      if (op === 'delete') {
        db.prepare('DELETE FROM sessions WHERE token = ?').run(String(args.token || ''));
        return { ok: true };
      }
      if (op === 'token_create') {
        const uid = toInt(args.member_id);
        const name = String(args.name || '').trim();
        const tokenHashVal = String(args.token_hash || '');
        const tokenPrefix = String(args.token_prefix || '');
        const expires = toIsoUtc(args.expires);
        if (!Number.isSafeInteger(uid) || name.length < 1 || name.length > 60 || tokenHashVal.length !== 64 || tokenPrefix.length < 4 || tokenPrefix.length > 20 || expires === undefined) {
          throw httpError(422, 'Invalid agent token parameters');
        }
        const m = db.prepare('SELECT id FROM members WHERE id = ? AND suspended = 0 AND deleted_at IS NULL').get(uid);
        if (!m) throw httpError(403, 'Member cannot create agent tokens');
        const activeCount = db.prepare('SELECT COUNT(*) AS c FROM agent_tokens WHERE member_id = ? AND revoked_at IS NULL AND (expires IS NULL OR expires > ?)').get(uid, now).c;
        if (activeCount >= 10) throw httpError(422, 'Maximum of 10 active agent tokens reached; revoke an old token first');
        const scopes = ['read', 'draft:write'];
        const info = db.prepare('INSERT INTO agent_tokens(member_id, name, token_hash, token_prefix, scopes, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(uid, name, tokenHashVal, tokenPrefix, JSON.stringify(scopes), now, expires);
        const row = db.prepare('SELECT id, name, token_prefix, scopes, created, last_used, expires, revoked_at FROM agent_tokens WHERE id = ?').get(Number(info.lastInsertRowid));
        return { ...row, scopes: JSON.parse(row.scopes) };
      }
      if (op === 'token_list') {
        const uid = toInt(args.member_id);
        return db.prepare('SELECT id, name, token_prefix, scopes, created, last_used, expires, revoked_at FROM agent_tokens WHERE member_id = ? ORDER BY created DESC, id DESC')
          .all(uid).map(r => ({ ...r, scopes: JSON.parse(r.scopes || '["read","draft:write"]') }));
      }
      if (op === 'token_revoke') {
        const uid = toInt(args.member_id);
        const tid = toInt(args.id);
        const info = db.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE id = ? AND member_id = ? AND revoked_at IS NULL').run(now, tid, uid);
        if (!info.changes) throw httpError(404, 'Token not found');
        return { ok: true };
      }
      if (op === 'token_lookup') {
        const row = db.prepare(`
          SELECT t.id AS token_id, t.member_id, t.scopes
          FROM agent_tokens t JOIN members m ON m.id = t.member_id
          WHERE t.token_hash = ? AND t.revoked_at IS NULL AND (t.expires IS NULL OR t.expires > ?)
            AND m.suspended = 0 AND m.deleted_at IS NULL
        `).get(String(args.token_hash || ''), now);
        if (!row) return null;
        db.prepare('UPDATE agent_tokens SET last_used = ? WHERE id = ?').run(now, row.token_id);
        return { id: row.member_id, token_id: row.token_id, scopes: JSON.parse(row.scopes || '["read","draft:write"]') };
      }
      throw httpError(422, 'Unknown session action');
    });
  }

  function maintenance(op, args = {}) {
    return withTx(() => {
      const now = nowIso();
      if (op === 'record_view') {
        const pid = toInt(args.id);
        if (Number.isSafeInteger(pid) && isVisible(pid)) {
          db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').run(pid);
          return { ok: true };
        }
        return { ok: false };
      }
      if (op === 'sync_knowledge') {
        const srcId = String(args.source_id || '').trim();
        const srcKind = String(args.source_kind || 'kn').trim().toLowerCase();
        const srcStage = String(args.source_stage || '').trim().slice(0, 40);
        const srcDigest = String(args.source_digest || '').trim().slice(0, 1000);
        const srcUrl = String(args.source_url || '').trim();
        const srcVer = Math.max(1, toInt(args.source_version, 1) || 1);
        const srcHash = String(args.source_hash || '').trim().slice(0, 64);
        const title = String(args.title || '').trim().slice(0, 180);
        const body = String(args.body || '');
        const bodyBytes = Buffer.byteLength(body, 'utf8');
        const authorId = toInt(args.author_id, 900000);
        const authorLogin = String(args.author_login || 'buildguild-hearth').trim().slice(0, 80);
        const authorName = String(args.author_name || 'GuildBuild · The Hearth').trim().slice(0, 80);
        const publishedAt = toIsoUtc(args.published_at) || now;

        if (!srcId || srcId.length > 64 || !['kn', 'guide'].includes(srcKind)) {
          throw httpError(422, 'Invalid knowledge source metadata');
        }
        if (title.length < 1 || title.length > 180 || bodyBytes < 1 || bodyBytes > 131072) {
          throw httpError(422, 'Invalid knowledge title or body');
        }
        if (srcUrl && !WEBSITE_RE.test(srcUrl)) {
          throw httpError(422, 'Invalid knowledge source URL');
        }
        const tags = normalizeTags((args.tags || []).filter(t => typeof t === 'string' && TAG_RE.test(t.trim().toLowerCase())).slice(0, 10));
        const refs = normalizeRefs((args.refs || []).filter(r => typeof r === 'string' && normalizeRef(r)).slice(0, 10));

        db.prepare(`
          INSERT INTO members(id, login, name, bio, role, joined)
          VALUES (?, ?, ?, 'Measured knowledge notes (KNs) and guides from the BuildGuild Hearth.', 'editor', ?)
          ON CONFLICT(id) DO NOTHING
        `).run(authorId, authorLogin, authorName, now);

        const existing = db.prepare('SELECT * FROM posts WHERE source_id = ?').get(srcId);
        const syncLicense = normalizeLicense(args.license, 'CC-BY-4.0') || 'CC-BY-4.0';
        if (!existing) {
          const slug = slugify(title);
          const info = db.prepare(`
            INSERT INTO posts(
              kind, parent_id, author, title, slug, body, tags, refs,
              source_id, source_kind, source_stage, source_digest, source_url, source_version, source_hash,
              license, ai_assisted, created, updated
            ) VALUES ('article', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
          `).run(
            authorId, title, slug, body, JSON.stringify(tags), JSON.stringify(refs),
            srcId, srcKind, srcStage, srcDigest, srcUrl, srcVer, srcHash,
            syncLicense, publishedAt, now
          );
          const pid = Number(info.lastInsertRowid);
          db.prepare('INSERT INTO revisions(post_id, version, body, title, tags, refs, actor, created) VALUES (?, 1, ?, ?, ?, ?, ?, ?)')
            .run(pid, body, title, JSON.stringify(tags), JSON.stringify(refs), authorId, now);
          db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
            .run(authorId, 'sync_knowledge', pid, 'Created ' + srcId, now);
          return { action: 'created', id: pid, slug, version: 1, source_id: srcId };
        }

        if (existing.source_hash && srcHash && existing.source_hash === srcHash) {
          return { action: 'unchanged', id: existing.id, slug: existing.slug, version: existing.version, source_id: srcId };
        }

        const nextSlug = slugify(title);
        const nextVer = existing.version + 1;
        db.prepare(`
          UPDATE posts
          SET title = ?, slug = ?, body = ?, tags = ?, refs = ?,
              source_kind = ?, source_stage = ?, source_digest = ?, source_url = ?, source_version = ?, source_hash = ?,
              version = ?, updated = ?
          WHERE id = ?
        `).run(
          title, nextSlug, body, JSON.stringify(tags), JSON.stringify(refs),
          srcKind, srcStage, srcDigest, srcUrl, srcVer, srcHash,
          nextVer, now, existing.id
        );
        db.prepare('INSERT INTO revisions(post_id, version, body, title, tags, refs, actor, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(existing.id, nextVer, body, title, JSON.stringify(tags), JSON.stringify(refs), authorId, now);
        db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
          .run(authorId, 'sync_knowledge', existing.id, `Updated ${srcId} (src v${srcVer})`, now);
        return { action: 'updated', id: existing.id, slug: nextSlug, version: nextVer, source_id: srcId };
      }
      if (op === 'publish_due') {
        const due = db.prepare("SELECT * FROM drafts WHERE state = 'scheduled' AND scheduled_for <= ? ORDER BY scheduled_for ASC, id ASC").all(now);
        const published = [];
        const failed = [];
        for (const d of due) {
          const actorId = d.scheduled_by ?? d.author;
          try {
            const p = publishDraftRow(d, actorId);
            published.push(p.id);
          } catch (err) {
            const msg = String(err.message || 'Scheduled publication failed').slice(0, 950);
            db.prepare(`
              UPDATE drafts SET state = 'rejected', scheduled_for = NULL, scheduled_by = NULL,
                review_note = ?, version = version + 1, updated = ?
              WHERE id = ?
            `).run('Scheduled publication skipped: ' + msg, now, d.id);
            db.prepare('INSERT INTO audit(actor, action, target, reason, created) VALUES (?, ?, ?, ?, ?)')
              .run(actorId, 'schedule_failed', d.id, msg, now);
            failed.push(d.id);
          }
        }
        return { published, failed };
      }
      if (op === 'cleanup') {
        const days = Math.min(3650, Math.max(1, Number.isSafeInteger(toInt(args.receipt_retention_days)) ? toInt(args.receipt_retention_days) : 30));
        const receiptCutoff = new Date(nowMs() - days * 86400 * 1000).toISOString();
        const rateCutoff = new Date(nowMs() - 3600 * 1000).toISOString();
        const pinCutoff = new Date(nowMs() - 7 * 86400 * 1000).toISOString();
        return {
          sessions_deleted: Number(db.prepare('DELETE FROM sessions WHERE expires < ?').run(now).changes),
          receipts_deleted: Number(db.prepare('DELETE FROM receipts WHERE created < ?').run(receiptCutoff).changes),
          rate_rows_deleted: Number(db.prepare('DELETE FROM rate WHERE minute < ?').run(rateCutoff).changes),
          expired_pins_deleted: Number(db.prepare('DELETE FROM pins WHERE expires IS NOT NULL AND expires < ?').run(pinCutoff).changes),
        };
      }
      throw httpError(422, 'Unknown maintenance action');
    });
  }

  function seedDemo() {
    const count = db.prepare('SELECT COUNT(*) AS c FROM members').get().c;
    if (count > 0) return false;
    return withTx(() => {
      const base = nowMs();
      const ts = offsetSec => new Date(base + offsetSec * 1000).toISOString();
      const members = [
        [900000, 'buildguild-hearth', 'GuildBuild · The Hearth', 'Measured knowledge notes (KNs) and guides from the BuildGuild Hearth.', 'editor'],
        [900001, 'demo-river', 'River Chen', 'I build small agent harnesses and write down what broke.', 'member'],
        [900002, 'demo-moss', 'Moss Patel', 'Learning in public. Testing hooks and handoff trials.', 'member'],
        [900003, 'demo-editor', 'Ellis · Editor', 'Helping measured field notes reach the next builder.', 'editor'],
        [900004, 'demo-moderator', 'Morgan · Moderator', 'Keep the workshop welcoming and the discussion useful.', 'moderator'],
        [900005, 'demo-admin', 'Alex · Admin', 'Local demonstration administrator.', 'admin'],
      ];
      for (const [id, login, name, bio, role] of members) {
        db.prepare('INSERT INTO members(id, login, name, bio, role, joined) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, login, name, bio, role, ts(-3600));
      }
      const posts = [
        ['article', null, 900003, 'Season 0 field note: what Runbook First actually moves on Client Deployment',
          'A measured slice beats a convincing diagram.\n\n## Hypothesis\nCan a single SessionStart hook ([[module:hook/operating-docs-notice]]) move real deployment reliability without adding heavy prompts?\n\n## What changed in Season 0\nOn [[trial:client-deployment-v1]], [[build:runbook-first]] led the bare runtime primarily on `preflight-then-change`, while matching bare on cases that did not require discovering a runbook.\n\n- Keep hooks small and inspectable.\n- Compare every run against bare runtime before claiming a gain.\n- Leave failed and neutral runs in the denominator.\n\n> Small reproducible increments compound faster than sprawling agent configs.\n\n**This is synthetic demo content.** Bring your own measured field notes when you are ready.',
          ['season-notes', 'field-notes', 'runbook'],
          ['build:runbook-first', 'trial:client-deployment-v1', 'module:hook/operating-docs-notice', 'season:season-0'], -300, null],
        ['question', null, 900001, 'How do you keep a pre-tool hook fast under large monorepos?',
          'My pre-tool safety hook works cleanly on small repositories, but slows down when git status scans tens of thousands of files.\n\nWhat would you change first: pathspec scoping, caching inside the turn, or moving checks to a post-edit hook like [[build:measured-delivery]]?\n\n```text\nPreToolUse -> hook script -> git check -> allow/deny\n```',
          ['hooks', 'questions'],
          ['build:measured-delivery'], -200, null],
        ['discussion', null, 900002, 'What did you remove from your last agent build?',
          'I removed three overlapping review prompts and replaced them with one checklist skill plus a deterministic merge guard.\n\nWhat simplification made your build easier to hand to another teammate?',
          ['building', 'discussion'],
          ['build:evidence-first-review'], -100, null],
        ['answer', 2, 900002, 'Scope the check to the staged or target path first',
          'Pass the exact file path from the tool payload and run `git diff --cached -- <path>` instead of scanning the full working tree.\n\nThat keeps latency under 20 ms even in large repositories.',
          ['hooks'],
          ['build:measured-delivery'], -50, null],
        ['article', null, 900001, 'Measured Delivery on Guild Smoke: why scout-first saved 18% tokens',
          'Running a read-only scout before touching source files cut wasted edits across multi-file tasks.\n\n## Build & Modules\nTested [[build:measured-delivery]] with [[module:agent/scout]] and [[module:skill/test-first]] on [[trial:guild-smoke-v1]].\n\n## Observed Delta vs. Bare Runtime\nPass rate stayed steady while unnecessary file rewrites dropped noticeably on scoped changes.\n\n```sh\nnode cli/buildguild.mjs test measured-delivery --trial guild-smoke-v1 --model claude-sonnet-5-5\n```',
          ['field-notes', 'delivery', 'cost'],
          ['build:measured-delivery', 'trial:guild-smoke-v1', 'module:agent/scout'], -40, null],
        ['discussion', null, 900002, 'Should Season 1 weight handoff clarity higher than raw pass rate?',
          'On frontier models, bare runtimes pass simple edits easily — the real divergence shows up in honest handoffs, rollback steps, and knowing when to stop.\n\nCurious where builders think Season 1 weights should land.',
          ['seasons', 'discussion'],
          [], -30, null],
        ['article', null, 900000, 'Prose rules vs. deterministic hooks: why runtime guards catch habit',
          'A sentence in an instruction file is a request; a pre-tool hook is a guard.\n\n## What to measure\nRun the same task suite with prose-only rules against a minimal pre-tool hook on [[build:runbook-first]] and log refusal counts alongside completion rate.\n\n## What to do with it\n1. Keep always-on rules tiny and resident.\n2. Put deterministic hooks behind boundaries that cannot fail silently.\n3. Inspect hook refusals to surface recurring habits.\n\n*Synthetic Apache-2.0 demo KN placeholder — sync your live Knowledge Catalogue via `scripts/sync-knowledge.mjs`.*',
          ['kn', 'measured', 'hooks'],
          ['build:runbook-first'], -25,
          { id: 'KN-DEMO-01', kind: 'kn', stage: 'Measured', digest: 'A sentence in an instruction file is a request; a hook is a guard. Sync your live Knowledge Catalogue via scripts/sync-knowledge.mjs.', url: 'https://buildguild.gg/guides/', version: 1 }],
        ['article', null, 900000, 'How BuildGuild tiers are earned from accepted trial evidence',
          'BuildGuild tiers (`D`, `C`, `B`, `A`, `S`) are computed strictly from accepted evidence records — never voted in and never sold.\n\n## The ladder\n- **D**: listed build with no accepted trial evidence yet.\n- **C**: author reference run published and validated.\n- **B**: independent Assayer reproduction within tolerance.\n- **A**: B plus passing hidden-slice guild check and cost profile.\n- **S**: top A build per category when the season closes.\n\n## What community votes do\nHearth votes, bookmarks, and replies power Hearth card rarity and surface helpful notes — they never move a Build tier.',
          ['guide', 'tiers', 'trials'],
          ['season:season-0'], -20,
          { id: 'GUIDE:how-tiers-are-earned', kind: 'guide', stage: 'Canon', digest: 'BuildGuild tiers (D through S) are computed strictly from accepted trial evidence records — never voted in and never sold.', url: 'https://buildguild.gg/guides/how-tiers-are-earned/', version: 1 }],
      ];
      for (const [kind, parentId, author, title, body, tags, refs, off, src] of posts) {
        const t = ts(off);
        const info = db.prepare(`
          INSERT INTO posts(
            kind, parent_id, author, title, slug, body, tags, refs,
            source_id, source_kind, source_stage, source_digest, source_url, source_version,
            license, created, updated
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          kind, parentId, author, title, slugify(title), body, JSON.stringify(tags), JSON.stringify(refs),
          src?.id ?? null, src?.kind ?? 'community', src?.stage ?? '', src?.digest ?? '', src?.url ?? '', src?.version ?? 1,
          src ? 'CC-BY-4.0' : DEFAULT_MEMBER_LICENSE, t, t
        );
        const pid = Number(info.lastInsertRowid);
        db.prepare('INSERT INTO revisions(post_id, version, body, title, tags, refs, actor, created) VALUES (?, 1, ?, ?, ?, ?, ?, ?)')
          .run(pid, body, title, JSON.stringify(tags), JSON.stringify(refs), author, t);
      }
      db.prepare('INSERT INTO comments(post_id, author, body, created) VALUES (?, ?, ?, ?)')
        .run(2, 900003, 'How large is the working tree and are untracked files ignored in the check?', ts(-40));
      db.prepare('INSERT INTO comments(post_id, author, body, created) VALUES (?, ?, ?, ?)')
        .run(3, 900001, 'I replaced a multi-step prompt template with one readable handoff note skill.', ts(-30));
      db.prepare('INSERT INTO comments(post_id, parent_id, author, body, created) VALUES (?, ?, ?, ?, ?)')
        .run(2, 1, 900001, 'Roughly 45k files, and `-uno` helped cut the scan time in half.', ts(-20));
      db.prepare("INSERT INTO pins(post_id, scope, tag, actor, reason) VALUES (1, 'home', '', 900004, 'Season 0 orientation')").run();
      // Realistic demo views, useful votes, saves, and Early Spotter collection snapshots across all rarity tiers.
      db.prepare('UPDATE posts SET views = 35 WHERE id = 1').run();
      db.prepare('UPDATE posts SET views = 18 WHERE id = 2').run();
      db.prepare('UPDATE posts SET views = 7 WHERE id = 3').run();
      db.prepare('UPDATE posts SET views = 12 WHERE id = 5').run();
      db.prepare('UPDATE posts SET views = 3 WHERE id = 6').run();
      db.prepare('UPDATE posts SET views = 8 WHERE id = 8').run();
      for (const mid of [900001, 900002, 900004, 900005]) {
        db.prepare('INSERT INTO votes(member_id, post_id, comment_id, value) VALUES (?, 1, NULL, 1)').run(mid);
      }
      for (const mid of [900001, 900002, 900004]) {
        db.prepare('INSERT INTO saves(member_id, post_id) VALUES (?, 1)').run(mid);
      }
      db.prepare('INSERT INTO votes(member_id, post_id, comment_id, value) VALUES (900002, 2, NULL, 1)').run();
      db.prepare('INSERT INTO saves(member_id, post_id) VALUES (900002, 2)').run();
      db.prepare('INSERT INTO votes(member_id, post_id, comment_id, value) VALUES (900002, 5, NULL, 1)').run();
      db.prepare('INSERT INTO votes(member_id, post_id, comment_id, value) VALUES (900003, 5, NULL, 1)').run();
      db.prepare('INSERT INTO saves(member_id, post_id) VALUES (900003, 5)').run();
      // River spotted Post 1 when it was still Common (4 FP) -> now Legendary (33 FP): demonstrates Early Spotter ascension!
      db.prepare("INSERT INTO collections(member_id, post_id, collected_fp, collected_rarity, collected_via, collected_at) VALUES (900001, 1, 4, 'common', ?, ?)").run(JSON.stringify(['saved', 'upvoted']), ts(-250));
      db.prepare("INSERT INTO collections(member_id, post_id, collected_fp, collected_rarity, collected_via, collected_at) VALUES (900001, 3, 6, 'rare', ?, ?)").run(JSON.stringify(['replied']), ts(-30));
      db.prepare("INSERT INTO collections(member_id, post_id, collected_fp, collected_rarity, collected_via, collected_at) VALUES (900002, 1, 15, 'epic', ?, ?)").run(JSON.stringify(['saved', 'upvoted']), ts(-200));
      db.prepare("INSERT INTO collections(member_id, post_id, collected_fp, collected_rarity, collected_via, collected_at) VALUES (900002, 2, 10, 'rare', ?, ?)").run(JSON.stringify(['saved', 'upvoted', 'replied']), ts(-50));
      db.prepare("INSERT INTO collections(member_id, post_id, collected_fp, collected_rarity, collected_via, collected_at) VALUES (900002, 5, 11, 'rare', ?, ?)").run(JSON.stringify(['upvoted']), ts(-25));
      db.prepare("INSERT INTO drafts(author, kind, title, body, tags, refs, updated) VALUES (900001, 'article', 'Notes from our first calibration run', 'Private working notes. This text is not in the public feed.', ?, ?, ?)")
        .run(JSON.stringify(['trials']), JSON.stringify(['trial:calibration-shell-v1']), ts(-10));
      return true;
    });
  }

  if (seed) seedDemo();

  async function rpc(name, payload, user = null, auth = false) {
    if (name === 'query') return query(payload.op, payload.args || {}, user);
    if (name === 'command') return command(payload.op, payload.args, payload.key, user);
    if (name === 'session') {
      if (!auth) throw httpError(401, 'Auth role required');
      return session(payload.op, payload.args || {});
    }
    if (name === 'maintenance') {
      if (!auth) throw httpError(401, 'Auth role required');
      return maintenance(payload.op, payload.args || {});
    }
    throw httpError(404, 'Unknown RPC');
  }

  function snapshot() {
    return JSON.stringify({
      members: db.prepare('SELECT * FROM members ORDER BY id').all(),
      posts: db.prepare('SELECT * FROM posts ORDER BY id').all(),
      drafts: db.prepare('SELECT * FROM drafts ORDER BY id').all(),
      comments: db.prepare('SELECT * FROM comments ORDER BY id').all(),
      audit: db.prepare('SELECT * FROM audit ORDER BY id').all(),
    });
  }

  return {
    backend: 'sqlite',
    db,
    rpc,
    seedDemo,
    snapshot,
    close: () => db.close(),
  };
}
