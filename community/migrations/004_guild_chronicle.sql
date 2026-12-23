-- The Chronicle: first-class BuildGuild record citations (`refs`) on posts, drafts, and revisions,
-- plus feed filtering by cited record (`ref`) and grounded-only (`cited=1`).
BEGIN;

ALTER TABLE private.posts
  ADD COLUMN IF NOT EXISTS refs text[] NOT NULL DEFAULT '{}';

ALTER TABLE private.drafts
  ADD COLUMN IF NOT EXISTS refs text[] NOT NULL DEFAULT '{}';

ALTER TABLE private.revisions
  ADD COLUMN IF NOT EXISTS refs text[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'posts_refs_limit') THEN
    ALTER TABLE private.posts ADD CONSTRAINT posts_refs_limit CHECK (cardinality(refs) <= 10);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'drafts_refs_limit') THEN
    ALTER TABLE private.drafts ADD CONSTRAINT drafts_refs_limit CHECK (cardinality(refs) <= 10);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS posts_refs_gin ON private.posts USING gin (refs);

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
    INSERT INTO private.posts(kind, parent_id, author, title, slug, body, tags, refs)
    VALUES (d.kind, d.parent_id, d.author, d.title, private.slugify(d.title), d.body, d.tags, d.refs)
    RETURNING * INTO p;
    is_new_root := (p.parent_id IS NULL);
  ELSE
    SELECT * INTO p FROM private.posts WHERE id = d.post_id FOR UPDATE;
    IF NOT FOUND OR p.version <> d.base_version OR p.locked OR NOT private.visible(p.id) THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'Published version changed or locked';
    END IF;
    UPDATE private.posts
      SET title = d.title, slug = private.slugify(d.title), body = d.body, tags = d.tags, refs = d.refs, version = version + 1, updated = now()
      WHERE id = p.id
      RETURNING * INTO p;
  END IF;
  INSERT INTO private.revisions(post_id, version, body, title, tags, refs, actor)
  VALUES (p.id, p.version, p.body, p.title, p.tags, p.refs, actor_id);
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

CREATE OR REPLACE FUNCTION api.query(op text, args jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, private AS $$
DECLARE
  u bigint := private.uid();
  me private.members;
  target_member private.members;
  result jsonb;
  pid bigint;
  lim int := least(50, greatest(1, coalesce((args->>'limit')::int, 20)));
  offst int := least(10000, greatest(0, coalesce((args->>'offset')::int, 0)));
  only_following boolean := coalesce(args->>'following', '') IN ('1', 'true');
  only_cited boolean := coalesce(args->>'cited', '') IN ('1', 'true');
  filter_ref text := lower(btrim(coalesce(args->>'ref', '')));
BEGIN
  SELECT * INTO me FROM private.members WHERE id = u AND deleted_at IS NULL;

  IF op = 'feed' THEN
    IF only_following AND (u IS NULL OR me.id IS NULL) THEN
      RAISE SQLSTATE 'PT401' USING MESSAGE = 'Sign in required';
    END IF;
    SELECT coalesce(jsonb_agg(row), '[]') INTO result FROM (
      SELECT private.post_json(p.id) row
      FROM private.posts p
      WHERE parent_id IS NULL
        AND private.visible(p.id)
        AND (coalesce(args->>'q', '') = '' OR search @@ websearch_to_tsquery('english', left(args->>'q', 200)))
        AND (coalesce(args->>'kind', '') = '' OR kind = args->>'kind')
        AND (coalesce(args->>'tag', '') = '' OR lower(args->>'tag') = ANY(tags))
        AND (filter_ref = '' OR filter_ref = ANY(refs))
        AND (NOT only_cited OR cardinality(refs) > 0)
        AND (NOT only_following OR (
          EXISTS (SELECT FROM private.author_follows af WHERE af.follower_id = u AND af.author_id = p.author)
          OR EXISTS (SELECT FROM private.tag_follows tf WHERE tf.member_id = u AND tf.tag = ANY(p.tags))
        ))
      ORDER BY
        EXISTS (
          SELECT FROM private.pins x
          WHERE x.post_id = p.id
            AND (x.expires IS NULL OR x.expires > now())
            AND (x.scope = 'home' OR (x.scope = 'tag' AND x.tag = lower(coalesce(args->>'tag', ''))))
        ) DESC,
        CASE WHEN args->>'sort' = 'top' THEN (SELECT coalesce(sum(value), 0) FROM private.votes WHERE post_id = p.id) END DESC,
        created DESC,
        id DESC
      LIMIT lim OFFSET offst
    ) q;
    RETURN result;

  ELSIF op = 'thread' THEN
    pid := (args->>'id')::bigint;
    IF NOT private.visible(pid) THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Post not found';
    END IF;
    RETURN jsonb_build_object(
      'post', private.post_json(pid),
      'answers', coalesce((
        SELECT jsonb_agg(private.post_json(id) ORDER BY pinned DESC, accepted DESC, id)
        FROM (
          SELECT id,
            EXISTS (SELECT FROM private.pins x WHERE x.post_id = p.id AND x.scope = 'thread' AND (x.expires IS NULL OR x.expires > now())) pinned,
            EXISTS (SELECT FROM private.posts q WHERE q.id = pid AND q.accepted_id = p.id) accepted
          FROM private.posts p
          WHERE parent_id = pid AND private.visible(id)
          ORDER BY pinned DESC, accepted DESC, id
          LIMIT lim OFFSET offst
        ) s
      ), '[]'),
      'comments', coalesce((
        SELECT jsonb_agg(row ORDER BY (row->>'pinned')::boolean DESC, id)
        FROM (
          SELECT c.id, to_jsonb(c) || jsonb_build_object(
            'name', m.name,
            'score', coalesce((SELECT sum(value) FROM private.votes WHERE comment_id = c.id), 0),
            'own_vote', coalesce((SELECT value FROM private.votes WHERE comment_id = c.id AND member_id = u), 0),
            'pinned', EXISTS (SELECT FROM private.pins WHERE comment_id = c.id AND (expires IS NULL OR expires > now()))
          ) row
          FROM private.comments c
          JOIN private.members m ON m.id = c.author
          WHERE c.post_id = pid AND c.visibility = 'public'
          ORDER BY EXISTS (SELECT FROM private.pins x WHERE x.comment_id = c.id AND (x.expires IS NULL OR x.expires > now())) DESC, c.id
          LIMIT lim OFFSET offst
        ) s
      ), '[]')
    );

  ELSIF op = 'profile' THEN
    SELECT * INTO target_member FROM private.members WHERE id = (args->>'id')::bigint;
    IF NOT FOUND THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Member not found';
    END IF;
    RETURN jsonb_build_object(
      'id', target_member.id,
      'login', target_member.login,
      'name', target_member.name,
      'bio', target_member.bio,
      'website', target_member.website,
      'role', target_member.role,
      'joined', target_member.joined,
      'deleted', (target_member.deleted_at IS NOT NULL),
      'follower_count', (SELECT count(*) FROM private.author_follows WHERE author_id = target_member.id),
      'following', (u IS NOT NULL AND EXISTS (SELECT FROM private.author_follows WHERE follower_id = u AND author_id = target_member.id)),
      'posts', CASE WHEN target_member.activity AND target_member.deleted_at IS NULL THEN coalesce((
        SELECT jsonb_agg(private.post_json(id))
        FROM (
          SELECT id FROM private.posts
          WHERE author = target_member.id AND private.visible(id)
          ORDER BY id DESC LIMIT lim OFFSET offst
        ) p
      ), '[]') ELSE '[]'::jsonb END
    );

  ELSIF op = 'tags' THEN
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'tag', t.tag,
        'count', t.cnt,
        'following', (u IS NOT NULL AND EXISTS (SELECT FROM private.tag_follows tf WHERE tf.member_id = u AND tf.tag = t.tag))
      ) ORDER BY t.cnt DESC, t.tag ASC)
      FROM (
        SELECT tag, count(*) AS cnt
        FROM private.posts p, LATERAL unnest(p.tags) AS tag
        WHERE p.parent_id IS NULL AND private.visible(p.id)
        GROUP BY tag
        ORDER BY cnt DESC, tag ASC
        LIMIT least(100, greatest(1, coalesce((args->>'limit')::int, 50)))
      ) t
    ), '[]');

  ELSIF op = 'sitemap' THEN
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', p.id, 'slug', p.slug, 'updated', p.updated, 'created', p.created) ORDER BY p.updated DESC, p.id DESC)
      FROM (
        SELECT id, slug, updated, created
        FROM private.posts
        WHERE parent_id IS NULL AND private.visible(id)
        ORDER BY updated DESC, id DESC
        LIMIT least(1000, greatest(1, coalesce((args->>'limit')::int, 500)))
      ) p
    ), '[]');

  ELSIF op = 'stats' THEN
    RETURN (
      SELECT jsonb_build_object(
        'total', count(*),
        'season_notes', count(*) FILTER (WHERE kind = 'article' AND 'season-notes' = ANY(tags)),
        'field_notes', count(*) FILTER (WHERE kind = 'article' AND NOT ('season-notes' = ANY(tags))),
        'articles', count(*) FILTER (WHERE kind = 'article'),
        'questions', count(*) FILTER (WHERE kind = 'question'),
        'discussions', count(*) FILTER (WHERE kind = 'discussion'),
        'grounded', count(*) FILTER (WHERE cardinality(refs) > 0)
      )
      FROM private.posts
      WHERE parent_id IS NULL AND private.visible(id)
    );
  END IF;

  IF u IS NULL OR me.id IS NULL THEN
    RAISE SQLSTATE 'PT401' USING MESSAGE = 'Sign in required';
  END IF;

  IF op = 'me' THEN
    RETURN to_jsonb(me) || jsonb_build_object(
      'unread_notifications', (
        SELECT count(*) FROM private.notifications n
        WHERE n.member_id = u AND NOT n.read AND (n.post_id IS NULL OR private.visible(n.post_id))
      ),
      'followed_authors', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', m.id, 'login', m.login, 'name', m.name) ORDER BY m.name, m.id)
        FROM private.author_follows af JOIN private.members m ON m.id = af.author_id
        WHERE af.follower_id = u AND m.deleted_at IS NULL
      ), '[]'),
      'followed_tags', coalesce((
        SELECT jsonb_agg(tf.tag ORDER BY tf.tag)
        FROM private.tag_follows tf WHERE tf.member_id = u
      ), '[]')
    );

  ELSIF op = 'history' THEN
    pid := (args->>'id')::bigint;
    IF NOT EXISTS (SELECT FROM private.posts WHERE id = pid AND author = u AND private.visible(id)) THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Publication history not available';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(to_jsonb(r) ORDER BY version DESC)
      FROM (
        SELECT version, title, body, tags, refs, created
        FROM private.revisions
        WHERE post_id = pid
        ORDER BY version DESC LIMIT lim OFFSET offst
      ) r
    ), '[]');

  ELSIF op = 'writing' THEN
    RETURN coalesce((
      SELECT jsonb_agg(to_jsonb(d) ORDER BY updated DESC)
      FROM (SELECT * FROM private.drafts WHERE author = u ORDER BY updated DESC LIMIT lim OFFSET offst) d
    ), '[]');

  ELSIF op = 'draft' THEN
    SELECT to_jsonb(d) INTO result
    FROM private.drafts d
    WHERE id = (args->>'id')::bigint
      AND (author = u OR (state IN ('submitted', 'scheduled') AND me.role IN ('editor', 'admin')));
    IF result IS NULL THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Draft not found';
    END IF;
    RETURN result;

  ELSIF op = 'saved' THEN
    RETURN coalesce((
      SELECT jsonb_agg(private.post_json(post_id))
      FROM (SELECT post_id FROM private.saves WHERE member_id = u AND private.visible(post_id) ORDER BY post_id DESC LIMIT lim OFFSET offst) s
    ), '[]');

  ELSIF op = 'notifications' THEN
    RETURN coalesce((
      SELECT jsonb_agg(row ORDER BY id DESC)
      FROM (
        SELECT n.id, to_jsonb(n) || jsonb_build_object('post_slug', p.slug) AS row
        FROM private.notifications n
        LEFT JOIN private.posts p ON p.id = n.post_id
        WHERE n.member_id = u AND (n.post_id IS NULL OR private.visible(n.post_id))
        ORDER BY n.id DESC LIMIT lim OFFSET offst
      ) x
    ), '[]');

  ELSIF op = 'subscriptions' THEN
    RETURN jsonb_build_object(
      'authors', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', m.id, 'login', m.login, 'name', m.name, 'bio', m.bio) ORDER BY m.name, m.id)
        FROM private.author_follows af JOIN private.members m ON m.id = af.author_id
        WHERE af.follower_id = u AND m.deleted_at IS NULL
      ), '[]'),
      'tags', coalesce((
        SELECT jsonb_agg(tf.tag ORDER BY tf.tag)
        FROM private.tag_follows tf WHERE tf.member_id = u
      ), '[]')
    );

  ELSIF op = 'export' THEN
    RETURN jsonb_build_object(
      'exported_at', now(),
      'member', to_jsonb(me),
      'drafts', coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM private.drafts d WHERE d.author = u), '[]'),
      'posts', coalesce((SELECT jsonb_agg(to_jsonb(p) - 'search' ORDER BY id) FROM private.posts p WHERE p.author = u), '[]'),
      'comments', coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM private.comments c WHERE c.author = u), '[]'),
      'saves', coalesce((SELECT jsonb_agg(s.post_id ORDER BY s.post_id) FROM private.saves s WHERE s.member_id = u), '[]'),
      'watches', coalesce((SELECT jsonb_agg(w.post_id ORDER BY w.post_id) FROM private.watches w WHERE w.member_id = u), '[]'),
      'subscriptions', jsonb_build_object(
        'authors', coalesce((SELECT jsonb_agg(af.author_id ORDER BY af.author_id) FROM private.author_follows af WHERE af.follower_id = u), '[]'),
        'tags', coalesce((SELECT jsonb_agg(tf.tag ORDER BY tf.tag) FROM private.tag_follows tf WHERE tf.member_id = u), '[]')
      ),
      'notifications', coalesce((SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM private.notifications n WHERE n.member_id = u), '[]')
    );

  ELSIF op = 'admin' AND me.role IN ('editor', 'moderator', 'admin') AND NOT me.suspended THEN
    RETURN jsonb_build_object(
      'review', CASE WHEN me.role IN ('editor', 'admin') THEN coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM (SELECT * FROM private.drafts WHERE state = 'submitted' ORDER BY id LIMIT 50) d), '[]') ELSE '[]'::jsonb END,
      'scheduled', CASE WHEN me.role IN ('editor', 'admin') THEN coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY scheduled_for ASC, id ASC) FROM (SELECT * FROM private.drafts WHERE state = 'scheduled' ORDER BY scheduled_for ASC, id ASC LIMIT 50) d), '[]') ELSE '[]'::jsonb END,
      'reports', CASE WHEN me.role IN ('moderator', 'admin') THEN coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY id DESC) FROM (SELECT * FROM private.reports ORDER BY id DESC LIMIT 50) r), '[]') ELSE '[]'::jsonb END,
      'members', CASE WHEN me.role IN ('moderator', 'admin') THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'login', login, 'name', name, 'role', role, 'suspended', suspended, 'deleted', (deleted_at IS NOT NULL)) ORDER BY id) FROM (SELECT * FROM private.members ORDER BY id LIMIT 50) m), '[]') ELSE '[]'::jsonb END,
      'audit', CASE WHEN me.role IN ('moderator', 'admin') THEN coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY id DESC) FROM (SELECT * FROM private.audit ORDER BY id DESC LIMIT 50) a), '[]') ELSE '[]'::jsonb END
    );
  END IF;

  RAISE SQLSTATE 'PT403' USING MESSAGE = 'Operation not permitted';
END $$;

CREATE OR REPLACE FUNCTION api.command(op text, args jsonb, key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, private AS $$
DECLARE
  u bigint := private.uid();
  me private.members;
  d private.drafts;
  p private.posts;
  c private.comments;
  existing private.receipts;
  result jsonb;
  target bigint;
  ownerid bigint;
  taglist text[];
  reflist text[];
  rootid bigint;
  cnt int;
  act text;
  why text;
  sched timestamptz;
  clean_tag text;
  affected int;
BEGIN
  IF u IS NULL THEN RAISE SQLSTATE 'PT401' USING MESSAGE = 'Sign in required'; END IF;
  IF key IS NULL OR length(key) NOT BETWEEN 16 AND 100 THEN RAISE SQLSTATE 'PT422' USING MESSAGE = 'Idempotency key required'; END IF;
  PERFORM pg_advisory_xact_lock(7291029);
  SELECT * INTO me FROM private.members WHERE id = u FOR UPDATE;
  IF NOT FOUND OR me.suspended OR me.deleted_at IS NOT NULL THEN
    RAISE SQLSTATE 'PT403' USING MESSAGE = 'Participation restricted';
  END IF;
  IF args IS NULL OR jsonb_typeof(args) <> 'object' OR args ?| ARRAY['actor', 'author', 'member_id', 'role'] THEN
    RAISE SQLSTATE 'PT422' USING MESSAGE = 'Identity/grants are server owned';
  END IF;
  IF op IN ('draft_save', 'submit', 'schedule', 'unschedule', 'publish', 'reject', 'comment_edit', 'comment_withdraw', 'profile')
     AND (args->>'version' IS NULL OR (args->>'version')::int < 1) THEN
    RAISE SQLSTATE 'PT422' USING MESSAGE = 'Expected version required';
  END IF;
  IF op = 'vote' AND (args->>'value' IS NULL OR args->>'target' IS NULL OR args->>'target' NOT IN ('post', 'comment')) THEN
    RAISE SQLSTATE 'PT422' USING MESSAGE = 'Vote value and target required';
  END IF;
  IF op IN ('save', 'watch', 'follow_author', 'follow_tag') AND args->>'enabled' IS NULL THEN
    RAISE SQLSTATE 'PT422' USING MESSAGE = 'Desired state required';
  END IF;

  SELECT * INTO existing FROM private.receipts r WHERE r.actor = u AND r.key = command.key;
  IF FOUND THEN
    IF existing.request = jsonb_build_object('op', op, 'args', args) THEN
      RETURN existing.result;
    ELSE
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'Idempotency key reused with different input';
    END IF;
  END IF;

  INSERT INTO private.rate VALUES (u, date_trunc('minute', now()), 1)
    ON CONFLICT (member_id) DO UPDATE
    SET count = CASE WHEN private.rate.minute = excluded.minute THEN private.rate.count + 1 ELSE 1 END,
        minute = excluded.minute
    RETURNING count INTO cnt;
  IF cnt > 120 THEN RAISE SQLSTATE 'PT429' USING MESSAGE = 'Please slow down'; END IF;

  target := nullif(args->>'id', '')::bigint;

  IF op IN ('draft_create', 'draft_save') THEN
    SELECT coalesce(array_agg(DISTINCT lower(t)), '{}') INTO taglist
    FROM jsonb_array_elements_text(coalesce(args->'tags', '[]')) t;
    IF cardinality(taglist) > 10 OR EXISTS (SELECT FROM unnest(taglist) t WHERE t !~ '^[a-z0-9][a-z0-9-]{0,29}$') THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid tags';
    END IF;
    SELECT coalesce(array_agg(DISTINCT lower(btrim(r))), '{}') INTO reflist
    FROM jsonb_array_elements_text(coalesce(args->'refs', '[]')) r;
    IF cardinality(reflist) > 10 OR EXISTS (
      SELECT FROM unnest(reflist) r
      WHERE r !~ '^(?:build:[a-z0-9][a-z0-9-]{0,63}|trial:[a-z0-9][a-z0-9-]{0,63}|module:(?:skill|agent|hook|mcp|playbook|tool)/[a-z0-9][a-z0-9-]{0,63}|season:[a-z0-9][a-z0-9-]{0,63})$'
    ) THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid BuildGuild record references';
    END IF;

    IF op = 'draft_create' THEN
      IF args->>'kind' = 'answer' THEN
        SELECT * INTO p FROM private.posts WHERE id = (args->>'parent_id')::bigint;
        IF NOT FOUND OR p.kind <> 'question' OR p.locked OR NOT private.visible(p.id) THEN
          RAISE SQLSTATE 'PT422' USING MESSAGE = 'Answer requires an open question';
        END IF;
      ELSIF args->>'parent_id' IS NOT NULL THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Only answers have parents';
      END IF;
      IF args->>'post_id' IS NOT NULL THEN
        SELECT * INTO p FROM private.posts WHERE id = (args->>'post_id')::bigint;
        IF NOT FOUND OR p.author <> u OR p.locked OR NOT private.visible(p.id) THEN
          RAISE SQLSTATE 'PT403' USING MESSAGE = 'Cannot edit this post';
        END IF;
        IF p.kind IS DISTINCT FROM args->>'kind' OR p.parent_id IS DISTINCT FROM (args->>'parent_id')::bigint THEN
          RAISE SQLSTATE 'PT422' USING MESSAGE = 'Post kind and parent are immutable';
        END IF;
      END IF;
      INSERT INTO private.drafts(author, post_id, parent_id, kind, title, body, tags, refs, base_version)
      VALUES (u, (args->>'post_id')::bigint, (args->>'parent_id')::bigint, args->>'kind', btrim(args->>'title'), args->>'body', taglist, reflist, CASE WHEN args->>'post_id' IS NOT NULL THEN p.version END)
      RETURNING * INTO d;
    ELSE
      SELECT * INTO d FROM private.drafts WHERE id = target AND author = u FOR UPDATE;
      IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE = 'Draft not found'; END IF;
      IF d.version <> (args->>'version')::int OR d.state = 'published' THEN
        RAISE SQLSTATE 'PT409' USING MESSAGE = 'Draft changed; reload before saving';
      END IF;
      UPDATE private.drafts
        SET title = btrim(args->>'title'), body = args->>'body', tags = taglist,
            refs = CASE WHEN args ? 'refs' THEN reflist ELSE d.refs END,
            state = 'private', scheduled_for = NULL, scheduled_by = NULL, review_note = '', version = version + 1, updated = now()
        WHERE id = d.id RETURNING * INTO d;
    END IF;
    result := to_jsonb(d);

  ELSIF op IN ('submit', 'schedule', 'unschedule', 'publish', 'reject') THEN
    SELECT * INTO d FROM private.drafts WHERE id = target FOR UPDATE;
    IF NOT FOUND OR NOT (d.author = u OR (d.state IN ('submitted', 'scheduled') AND me.role IN ('editor', 'admin'))) THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Draft not found';
    END IF;
    IF d.version <> (args->>'version')::int OR d.state = 'published' THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'Draft version changed';
    END IF;

    IF op = 'publish' THEN
      IF me.role NOT IN ('editor', 'admin') AND (d.kind = 'article' OR d.author <> u) THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Article requires editor review';
      END IF;
      p := private.publish_draft_row(d, u);
      result := jsonb_build_object('id', p.id, 'slug', p.slug, 'version', p.version);

    ELSIF op = 'schedule' THEN
      IF me.role NOT IN ('editor', 'admin') AND (d.kind = 'article' OR d.author <> u) THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Article scheduling requires editor review';
      END IF;
      IF EXISTS (SELECT FROM private.members WHERE id = d.author AND (suspended OR deleted_at IS NOT NULL)) THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Author is suspended or deleted';
      END IF;
      IF nullif(args->>'scheduled_for', '') IS NULL THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Scheduled time required';
      END IF;
      BEGIN
        sched := (args->>'scheduled_for')::timestamptz;
      EXCEPTION WHEN others THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid scheduled timestamp';
      END;
      IF sched <= now() OR sched > now() + interval '365 days' THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Scheduled time must be in the future (within 365 days)';
      END IF;
      IF d.parent_id IS NOT NULL THEN
        SELECT * INTO p FROM private.posts WHERE id = d.parent_id;
        IF NOT FOUND OR p.kind <> 'question' OR p.locked OR NOT private.visible(p.id) THEN
          RAISE SQLSTATE 'PT422' USING MESSAGE = 'Answer parent unavailable';
        END IF;
      END IF;
      IF d.post_id IS NOT NULL THEN
        SELECT * INTO p FROM private.posts WHERE id = d.post_id;
        IF NOT FOUND OR p.version <> d.base_version OR p.locked OR NOT private.visible(p.id) THEN
          RAISE SQLSTATE 'PT409' USING MESSAGE = 'Published version changed or locked';
        END IF;
      END IF;
      UPDATE private.drafts
        SET state = 'scheduled', scheduled_for = sched, scheduled_by = u, review_note = '', version = version + 1, updated = now()
        WHERE id = d.id RETURNING * INTO d;
      INSERT INTO private.audit(actor, action, target, reason)
        VALUES (u, 'schedule', d.id, 'Scheduled draft ' || d.id || ' for ' || to_char(sched AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
      result := to_jsonb(d);

    ELSIF op = 'unschedule' THEN
      IF d.state <> 'scheduled' THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Draft is not scheduled';
      END IF;
      UPDATE private.drafts
        SET state = 'private', scheduled_for = NULL, scheduled_by = NULL, version = version + 1, updated = now()
        WHERE id = d.id RETURNING * INTO d;
      INSERT INTO private.audit(actor, action, target, reason)
        VALUES (u, 'unschedule', d.id, 'Cancelled scheduled publication for draft ' || d.id);
      result := to_jsonb(d);

    ELSIF op = 'submit' THEN
      IF d.author <> u THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Only the author can submit a draft';
      END IF;
      UPDATE private.drafts
        SET state = 'submitted', scheduled_for = NULL, scheduled_by = NULL, review_note = '', version = version + 1, updated = now()
        WHERE id = d.id RETURNING * INTO d;
      INSERT INTO private.audit(actor, action, target, reason)
        VALUES (u, 'submit', d.id, left(coalesce(args->>'reason', 'Submitted for review'), 1000));
      result := to_jsonb(d);

    ELSE
      IF me.role NOT IN ('editor', 'admin') THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Editor required';
      END IF;
      why := btrim(coalesce(args->>'reason', ''));
      IF length(why) NOT BETWEEN 3 AND 1000 THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Review feedback (3 to 1000 chars) is required';
      END IF;
      UPDATE private.drafts
        SET state = 'rejected', scheduled_for = NULL, scheduled_by = NULL, review_note = why, version = version + 1, updated = now()
        WHERE id = d.id RETURNING * INTO d;
      INSERT INTO private.notifications(member_id, post_id, message)
        SELECT id, NULL, 'Draft returned for changes: ' || left(why, 180)
        FROM private.members WHERE id = d.author AND notifications AND NOT suspended AND deleted_at IS NULL;
      INSERT INTO private.audit(actor, action, target, reason)
        VALUES (u, 'reject', d.id, why);
      result := to_jsonb(d);
    END IF;

  ELSIF op IN ('comment', 'comment_edit', 'comment_withdraw', 'vote', 'save', 'watch', 'accept', 'withdraw', 'report') THEN
    IF op IN ('comment_edit', 'comment_withdraw') OR (op = 'vote' AND args->>'target' = 'comment') THEN
      SELECT * INTO c FROM private.comments WHERE id = target;
      target := c.post_id;
    END IF;
    SELECT * INTO p FROM private.posts WHERE id = target FOR UPDATE;
    IF NOT FOUND OR NOT private.visible(p.id) THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Post not found';
    END IF;
    rootid := coalesce(p.parent_id, p.id);
    IF p.locked OR EXISTS (SELECT FROM private.posts WHERE id = rootid AND locked) THEN
      RAISE SQLSTATE 'PT403' USING MESSAGE = 'Thread is locked';
    END IF;
    IF op = 'comment' THEN
      IF args->>'parent_id' IS NOT NULL AND NOT EXISTS (SELECT FROM private.comments WHERE id = (args->>'parent_id')::bigint AND post_id = p.id AND visibility = 'public') THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Reply parent belongs to another thread';
      END IF;
      INSERT INTO private.comments(post_id, parent_id, author, body)
      VALUES (p.id, (args->>'parent_id')::bigint, u, args->>'body') RETURNING * INTO c;
      INSERT INTO private.notifications(member_id, post_id, message)
        SELECT id, p.id, 'New reply in your thread'
        FROM private.members
        WHERE id <> u AND notifications AND NOT suspended AND deleted_at IS NULL
          AND (id = p.author OR id IN (SELECT member_id FROM private.watches WHERE post_id = p.id));
      result := to_jsonb(c);
    ELSIF op IN ('comment_edit', 'comment_withdraw') THEN
      IF c.author <> u OR c.version <> (args->>'version')::int THEN
        RAISE SQLSTATE 'PT409' USING MESSAGE = 'Reply owner/version mismatch';
      END IF;
      UPDATE private.comments
        SET body = CASE WHEN op = 'comment_edit' THEN args->>'body' ELSE body END,
            visibility = CASE WHEN op = 'comment_withdraw' THEN 'hidden' ELSE visibility END,
            version = version + 1
        WHERE id = c.id RETURNING * INTO c;
      result := to_jsonb(c);
    ELSIF op = 'vote' THEN
      ownerid := CASE WHEN args->>'target' = 'comment' THEN c.author ELSE p.author END;
      IF ownerid = u OR (c.id IS NOT NULL AND c.visibility <> 'public') THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Cannot vote on this target';
      END IF;
      IF (args->>'value')::int NOT IN (-1, 0, 1) THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid vote';
      END IF;
      IF args->>'target' = 'comment' THEN
        DELETE FROM private.votes WHERE member_id = u AND comment_id = c.id;
        IF (args->>'value')::int <> 0 THEN INSERT INTO private.votes VALUES (u, NULL, c.id, (args->>'value')::int); END IF;
      ELSE
        DELETE FROM private.votes WHERE member_id = u AND post_id = p.id;
        IF (args->>'value')::int <> 0 THEN INSERT INTO private.votes VALUES (u, p.id, NULL, (args->>'value')::int); END IF;
      END IF;
      result := jsonb_build_object('value', (args->>'value')::int);
    ELSIF op = 'save' THEN
      DELETE FROM private.saves WHERE member_id = u AND post_id = p.id;
      IF (args->>'enabled')::boolean THEN INSERT INTO private.saves VALUES (u, p.id); END IF;
      result := '{"ok":true}';
    ELSIF op = 'watch' THEN
      DELETE FROM private.watches WHERE member_id = u AND post_id = p.id;
      IF (args->>'enabled')::boolean THEN INSERT INTO private.watches VALUES (u, p.id); END IF;
      result := '{"ok":true}';
    ELSIF op = 'accept' THEN
      IF p.author <> u OR p.kind <> 'question' THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Question author required';
      END IF;
      IF args->>'answer_id' IS NOT NULL AND NOT EXISTS (SELECT FROM private.posts WHERE id = (args->>'answer_id')::bigint AND parent_id = p.id AND private.visible(id)) THEN
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Answer belongs to another question';
      END IF;
      UPDATE private.posts SET accepted_id = (args->>'answer_id')::bigint, version = version + 1 WHERE id = p.id;
      result := '{"ok":true}';
    ELSIF op = 'withdraw' THEN
      IF p.author <> u THEN RAISE SQLSTATE 'PT403' USING MESSAGE = 'Author required'; END IF;
      UPDATE private.posts SET visibility = 'hidden', version = version + 1 WHERE id = p.id;
      result := '{"ok":true}';
    ELSE
      INSERT INTO private.reports(reporter, post_id, reason)
      VALUES (u, p.id, args->>'reason') ON CONFLICT (reporter, post_id) DO NOTHING;
      result := '{"ok":true}';
    END IF;

  ELSIF op = 'profile' THEN
    IF me.version <> (args->>'version')::int THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'Profile changed';
    END IF;
    UPDATE private.members m
      SET name = btrim(args->>'name'),
          bio = coalesce(args->>'bio', ''),
          website = coalesce(args->>'website', ''),
          activity = coalesce((args->>'activity')::boolean, true),
          notifications = coalesce((args->>'notifications')::boolean, true),
          version = version + 1
      WHERE id = u RETURNING to_jsonb(m) INTO result;

  ELSIF op = 'read_notification' THEN
    UPDATE private.notifications SET read = true WHERE id = target AND member_id = u;
    result := '{"ok":true}';

  ELSIF op = 'read_all_notifications' THEN
    UPDATE private.notifications SET read = true WHERE member_id = u AND NOT read;
    GET DIAGNOSTICS affected = ROW_COUNT;
    result := jsonb_build_object('ok', true, 'count', affected);

  ELSIF op = 'follow_author' THEN
    IF target IS NULL OR target = u THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Valid other author required';
    END IF;
    IF NOT EXISTS (SELECT FROM private.members WHERE id = target AND deleted_at IS NULL) THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Member not found';
    END IF;
    DELETE FROM private.author_follows WHERE follower_id = u AND author_id = target;
    IF (args->>'enabled')::boolean THEN
      INSERT INTO private.author_follows(follower_id, author_id) VALUES (u, target);
    END IF;
    result := jsonb_build_object('ok', true, 'following', (args->>'enabled')::boolean);

  ELSIF op = 'follow_tag' THEN
    clean_tag := lower(btrim(coalesce(args->>'tag', '')));
    IF clean_tag !~ '^[a-z0-9][a-z0-9-]{0,29}$' THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid tag';
    END IF;
    DELETE FROM private.tag_follows WHERE member_id = u AND tag = clean_tag;
    IF (args->>'enabled')::boolean THEN
      INSERT INTO private.tag_follows(member_id, tag) VALUES (u, clean_tag);
    END IF;
    result := jsonb_build_object('ok', true, 'tag', clean_tag, 'following', (args->>'enabled')::boolean);

  ELSIF op = 'delete_account' THEN
    IF me.role <> 'member' THEN
      RAISE SQLSTATE 'PT403' USING MESSAGE = 'Staff accounts require operator demotion before deletion';
    END IF;
    IF coalesce(args->>'confirm_login', '') <> me.login THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Typed login confirmation does not match';
    END IF;
    UPDATE private.members
      SET name = 'Former member', bio = '', website = '',
          activity = false, notifications = false, deleted_at = now(), version = version + 1
      WHERE id = u;
    DELETE FROM private.sessions WHERE member_id = u;
    DELETE FROM private.drafts WHERE author = u;
    DELETE FROM private.saves WHERE member_id = u;
    DELETE FROM private.watches WHERE member_id = u;
    DELETE FROM private.author_follows WHERE follower_id = u OR author_id = u;
    DELETE FROM private.tag_follows WHERE member_id = u;
    DELETE FROM private.notifications WHERE member_id = u;
    INSERT INTO private.audit(actor, action, target, reason)
      VALUES (u, 'delete_account', u, 'Self-service member account deletion');
    result := '{"ok":true,"deleted":true}';

  ELSIF op = 'moderate' THEN
    act := args->>'action';
    why := btrim(args->>'reason');
    IF me.role NOT IN ('moderator', 'admin') OR length(coalesce(why, '')) NOT BETWEEN 3 AND 1000 THEN
      RAISE SQLSTATE 'PT403' USING MESSAGE = 'Staff role and reason required';
    END IF;
    IF act IN ('suspend', 'unsuspend') THEN
      IF target = u OR NOT EXISTS (SELECT FROM private.members WHERE id = target AND role = 'member' AND deleted_at IS NULL) THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'Cannot restrict this member';
      END IF;
      UPDATE private.members SET suspended = (act = 'suspend'), version = version + 1 WHERE id = target;
      DELETE FROM private.sessions WHERE member_id = target;
    ELSIF act = 'resolve' THEN
      UPDATE private.reports SET resolved = true WHERE id = target;
      IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE = 'Report not found'; END IF;
    ELSIF args->>'target' = 'comment' THEN
      SELECT * INTO c FROM private.comments WHERE id = target;
      IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE = 'Reply not found'; END IF;
      IF act IN ('hide', 'restore') THEN
        UPDATE private.comments SET visibility = CASE WHEN act = 'hide' THEN 'hidden' ELSE 'public' END, version = version + 1 WHERE id = target;
      ELSIF act IN ('pin', 'unpin') THEN
        DELETE FROM private.pins WHERE comment_id = target;
        IF act = 'pin' THEN
          IF c.visibility <> 'public' OR NOT private.visible(c.post_id) THEN RAISE SQLSTATE 'PT422' USING MESSAGE = 'Hidden target'; END IF;
          INSERT INTO private.pins(comment_id, scope, expires, actor, reason) VALUES (target, 'thread', (args->>'expires')::timestamptz, u, why);
        END IF;
      ELSE
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Unsupported reply action';
      END IF;
    ELSE
      SELECT * INTO p FROM private.posts WHERE id = target;
      IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE = 'Post not found'; END IF;
      IF act IN ('hide', 'restore') THEN
        UPDATE private.posts SET visibility = CASE WHEN act = 'hide' THEN 'hidden' ELSE 'public' END, version = version + 1 WHERE id = target;
      ELSIF act IN ('lock', 'unlock') THEN
        UPDATE private.posts SET locked = (act = 'lock'), version = version + 1 WHERE id = target;
      ELSIF act IN ('pin', 'unpin') THEN
        DELETE FROM private.pins WHERE post_id = target;
        IF act = 'pin' THEN
          IF NOT private.visible(target) THEN RAISE SQLSTATE 'PT422' USING MESSAGE = 'Hidden target'; END IF;
          IF (p.kind = 'answer' AND coalesce(args->>'scope', 'home') <> 'thread')
             OR (p.kind <> 'answer' AND args->>'scope' = 'thread')
             OR (args->>'scope' = 'tag' AND NOT coalesce(lower(args->>'tag') = ANY(p.tags), false)) THEN
            RAISE SQLSTATE 'PT422' USING MESSAGE = 'Pin scope does not match target';
          END IF;
          INSERT INTO private.pins(post_id, scope, tag, expires, actor, reason)
          VALUES (target, coalesce(args->>'scope', 'home'), lower(coalesce(args->>'tag', '')), (args->>'expires')::timestamptz, u, why);
        END IF;
      ELSE
        RAISE SQLSTATE 'PT422' USING MESSAGE = 'Unsupported moderation action';
      END IF;
    END IF;
    INSERT INTO private.audit(actor, action, target, reason) VALUES (u, act, target, why);
    result := '{"ok":true}';
  ELSE
    RAISE SQLSTATE 'PT422' USING MESSAGE = 'Unknown command';
  END IF;

  INSERT INTO private.receipts VALUES (u, key, jsonb_build_object('op', op, 'args', args), result, now());
  RETURN result;
END $$;

COMMIT;
