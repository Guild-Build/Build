-- Personal Intellectual Property (IP) ownership/licenses and private-draft-only Personal Agent Tokens.
-- Default member draft license is 'All-Rights-Reserved' so authors keep full personal IP until they
-- explicitly choose to share under CC-BY-4.0 or Apache-2.0.
-- Personal Agent Tokens are strictly scoped to ('read', 'draft:write') — agents can NEVER auto-publish.
BEGIN;

ALTER TABLE private.posts
  ADD COLUMN IF NOT EXISTS license text NOT NULL DEFAULT 'All-Rights-Reserved'
    CHECK (license IN ('All-Rights-Reserved', 'CC-BY-4.0', 'Apache-2.0')),
  ADD COLUMN IF NOT EXISTS ai_assisted boolean NOT NULL DEFAULT false;

ALTER TABLE private.drafts
  ADD COLUMN IF NOT EXISTS license text NOT NULL DEFAULT 'All-Rights-Reserved'
    CHECK (license IN ('All-Rights-Reserved', 'CC-BY-4.0', 'Apache-2.0')),
  ADD COLUMN IF NOT EXISTS ai_assisted boolean NOT NULL DEFAULT false;

ALTER TABLE private.revisions
  ADD COLUMN IF NOT EXISTS license text NOT NULL DEFAULT 'All-Rights-Reserved'
    CHECK (license IN ('All-Rights-Reserved', 'CC-BY-4.0', 'Apache-2.0')),
  ADD COLUMN IF NOT EXISTS ai_assisted boolean NOT NULL DEFAULT false;

-- Synced KNs and Guild Guides carry CC-BY-4.0 by default unless specified otherwise.
UPDATE private.posts SET license = 'CC-BY-4.0' WHERE source_kind IN ('kn', 'guide') AND license = 'All-Rights-Reserved';

CREATE TABLE IF NOT EXISTS private.agent_tokens (
  id bigserial PRIMARY KEY,
  member_id bigint NOT NULL REFERENCES private.members,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  token_prefix text NOT NULL CHECK (length(token_prefix) BETWEEN 4 AND 20),
  scopes text[] NOT NULL DEFAULT ARRAY['read', 'draft:write']
    CHECK (scopes <@ ARRAY['read', 'draft:write']::text[] AND cardinality(scopes) >= 1),
  created timestamptz NOT NULL DEFAULT now(),
  last_used timestamptz,
  expires timestamptz,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS agent_tokens_member ON private.agent_tokens (member_id, created DESC);

-- Carry license and ai_assisted through draft publication and revisions.
CREATE OR REPLACE FUNCTION private.publish_draft_row(d private.drafts, actor_id bigint) RETURNS private.posts
LANGUAGE plpgsql SET search_path = pg_catalog, private AS $$
DECLARE
  p private.posts;
  is_new_root boolean := false;
BEGIN
  IF EXISTS (SELECT FROM private.members WHERE id = d.author AND (suspended OR deleted_at IS NOT NULL)) THEN
    RAISE SQLSTATE 'PT403' USING MESSAGE = 'Author is suspended or deleted';
  END IF;
  IF d.parent_id IS NOT NULL THEN
    SELECT * INTO p FROM private.posts WHERE id = d.parent_id;
    IF NOT FOUND OR p.kind <> 'question' OR p.locked OR NOT private.visible(p.id) THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Answer parent unavailable';
    END IF;
  END IF;
  IF d.post_id IS NULL THEN
    INSERT INTO private.posts(kind, parent_id, author, title, slug, body, tags, refs, license, ai_assisted)
    VALUES (d.kind, d.parent_id, d.author, d.title, private.slugify(d.title), d.body, d.tags, d.refs, d.license, d.ai_assisted)
    RETURNING * INTO p;
    is_new_root := (p.parent_id IS NULL);
    IF p.parent_id IS NOT NULL THEN
      PERFORM private.sync_collection(d.author, p.parent_id, 'replied', true);
    END IF;
  ELSE
    SELECT * INTO p FROM private.posts WHERE id = d.post_id FOR UPDATE;
    IF NOT FOUND OR p.version <> d.base_version OR p.locked OR NOT private.visible(p.id) THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'Published version changed or locked';
    END IF;
    UPDATE private.posts
      SET title = d.title, slug = private.slugify(d.title), body = d.body, tags = d.tags, refs = d.refs,
          license = d.license, ai_assisted = d.ai_assisted, version = version + 1, updated = now()
      WHERE id = p.id
      RETURNING * INTO p;
  END IF;
  INSERT INTO private.revisions(post_id, version, body, title, tags, refs, license, ai_assisted, actor)
  VALUES (p.id, p.version, p.body, p.title, p.tags, p.refs, p.license, p.ai_assisted, actor_id);
  UPDATE private.drafts
    SET state = 'published', post_id = p.id, scheduled_for = NULL, scheduled_by = NULL, review_note = '', version = version + 1, updated = now()
    WHERE id = d.id;
  INSERT INTO private.notifications(member_id, post_id, message)
    SELECT id, p.id, 'A watched thread was updated'
    FROM private.members
    WHERE notifications AND NOT suspended AND deleted_at IS NULL AND id <> actor_id
      AND id IN (SELECT member_id FROM private.watches WHERE post_id = coalesce(p.parent_id, p.id));
  INSERT INTO private.notifications(member_id, post_id, message)
    SELECT id, p.id, 'Your post is published'
    FROM private.members
    WHERE id = d.author AND notifications AND NOT suspended AND deleted_at IS NULL;
  IF is_new_root THEN
    INSERT INTO private.notifications(member_id, post_id, message)
      SELECT DISTINCT m.id, p.id, 'New ' || p.kind || ' from a followed author or tag: ' || left(p.title, 100)
      FROM private.members m
      WHERE m.notifications AND NOT m.suspended AND m.deleted_at IS NULL
        AND m.id <> d.author AND m.id <> actor_id
        AND (
          EXISTS (SELECT FROM private.author_follows af WHERE af.follower_id = m.id AND af.author_id = d.author)
          OR EXISTS (SELECT FROM private.tag_follows tf WHERE tf.member_id = m.id AND tf.tag = ANY(p.tags))
        );
  END IF;
  INSERT INTO private.audit(actor, action, target, reason)
  VALUES (actor_id, 'publish', p.id, 'Published draft ' || d.id);
  RETURN p;
END $$;

-- Extend api.session (bg_auth only) with scoped Personal Agent Token lifecycle.
CREATE OR REPLACE FUNCTION api.session(op text, args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, private AS $$
DECLARE
  m private.members;
  s private.sessions;
  t private.agent_tokens;
  tid bigint;
  uid bigint;
  tname text;
  thash text;
  tpref text;
  texp timestamptz;
BEGIN
  IF op = 'create' THEN
    SELECT * INTO m FROM private.members WHERE id = (args->>'id')::bigint;
    IF FOUND THEN
      IF m.suspended THEN RAISE SQLSTATE 'PT403' USING MESSAGE = 'Participation restricted'; END IF;
      IF m.deleted_at IS NOT NULL THEN
        UPDATE private.members
          SET login = args->>'login', name = left(args->>'login', 80), deleted_at = NULL,
              activity = true, notifications = true, version = version + 1
          WHERE id = m.id;
      ELSE
        UPDATE private.members SET login = args->>'login' WHERE id = m.id;
      END IF;
    ELSE
      INSERT INTO private.members(id, login, name) VALUES ((args->>'id')::bigint, args->>'login', left(args->>'login', 80));
    END IF;
    DELETE FROM private.sessions WHERE expires < now();
    INSERT INTO private.sessions VALUES (args->>'token', (args->>'id')::bigint, args->>'csrf', now() + interval '8 hours');
    RETURN '{"ok":true}';

  ELSIF op = 'lookup' THEN
    SELECT s.* INTO s
    FROM private.sessions s
    JOIN private.members m ON m.id = s.member_id
    WHERE s.token = args->>'token' AND s.expires > now() AND NOT m.suspended AND m.deleted_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id', s.member_id, 'csrf', s.csrf);

  ELSIF op = 'delete' THEN
    DELETE FROM private.sessions WHERE token = args->>'token';
    RETURN '{"ok":true}';

  ELSIF op = 'token_create' THEN
    uid := (args->>'member_id')::bigint;
    tname := btrim(coalesce(args->>'name', ''));
    thash := coalesce(args->>'token_hash', '');
    tpref := coalesce(args->>'token_prefix', '');
    texp := nullif(args->>'expires', '')::timestamptz;
    IF length(tname) NOT BETWEEN 1 AND 60 OR length(thash) <> 64 OR length(tpref) NOT BETWEEN 4 AND 20 THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid agent token parameters';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM private.members WHERE id = uid AND NOT suspended AND deleted_at IS NULL) THEN
      RAISE SQLSTATE 'PT403' USING MESSAGE = 'Member cannot create agent tokens';
    END IF;
    IF (SELECT count(*) FROM private.agent_tokens WHERE member_id = uid AND revoked_at IS NULL AND (expires IS NULL OR expires > now())) >= 10 THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Maximum of 10 active agent tokens reached; revoke an old token first';
    END IF;
    INSERT INTO private.agent_tokens(member_id, name, token_hash, token_prefix, scopes, expires)
    VALUES (uid, tname, thash, tpref, ARRAY['read', 'draft:write'], texp)
    RETURNING * INTO t;
    RETURN jsonb_build_object(
      'id', t.id, 'name', t.name, 'token_prefix', t.token_prefix,
      'scopes', t.scopes, 'created', t.created, 'expires', t.expires, 'revoked_at', t.revoked_at
    );

  ELSIF op = 'token_list' THEN
    uid := (args->>'member_id')::bigint;
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'token_prefix', token_prefix,
        'scopes', scopes, 'created', created, 'last_used', last_used,
        'expires', expires, 'revoked_at', revoked_at
      ) ORDER BY created DESC, id DESC)
      FROM private.agent_tokens
      WHERE member_id = uid
    ), '[]');

  ELSIF op = 'token_revoke' THEN
    uid := (args->>'member_id')::bigint;
    tid := (args->>'id')::bigint;
    UPDATE private.agent_tokens SET revoked_at = now()
    WHERE id = tid AND member_id = uid AND revoked_at IS NULL;
    IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE = 'Token not found'; END IF;
    RETURN '{"ok":true}';

  ELSIF op = 'token_lookup' THEN
    SELECT t.* INTO t
    FROM private.agent_tokens t
    JOIN private.members m ON m.id = t.member_id
    WHERE t.token_hash = args->>'token_hash'
      AND t.revoked_at IS NULL
      AND (t.expires IS NULL OR t.expires > now())
      AND NOT m.suspended
      AND m.deleted_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE private.agent_tokens SET last_used = now() WHERE id = t.id;
    RETURN jsonb_build_object('id', t.member_id, 'token_id', t.id, 'scopes', t.scopes);
  END IF;
  RAISE SQLSTATE 'PT422' USING MESSAGE = 'Unknown session action';
END $$;

-- Automatically revoke all agent tokens when a member is suspended or deleted.
CREATE OR REPLACE FUNCTION private.revoke_tokens_on_member_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, private AS $$
BEGIN
  IF (NEW.suspended AND NOT OLD.suspended) OR (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL) THEN
    UPDATE private.agent_tokens SET revoked_at = now() WHERE member_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS members_revoke_agent_tokens ON private.members;
CREATE TRIGGER members_revoke_agent_tokens
  AFTER UPDATE ON private.members
  FOR EACH ROW EXECUTE FUNCTION private.revoke_tokens_on_member_change();

REVOKE ALL ON ALL TABLES IN SCHEMA private FROM PUBLIC, bg_public, bg_user, bg_auth;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC, bg_public, bg_user, bg_auth;

COMMIT;
