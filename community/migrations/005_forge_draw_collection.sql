-- Forge Draw, Living Card Rarity (Common -> Mythic), automatic member Collections,
-- Early Spotter ascension snapshots, and view tracking.
BEGIN;

ALTER TABLE private.posts
  ADD COLUMN IF NOT EXISTS views int NOT NULL DEFAULT 0 CHECK (views >= 0);

CREATE TABLE IF NOT EXISTS private.collections (
  member_id bigint NOT NULL REFERENCES private.members,
  post_id bigint NOT NULL REFERENCES private.posts,
  collected_fp int NOT NULL DEFAULT 0,
  collected_rarity text NOT NULL DEFAULT 'common' CHECK (collected_rarity IN ('common', 'rare', 'epic', 'legendary', 'mythic')),
  collected_via text[] NOT NULL DEFAULT '{}',
  collected_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, post_id)
);

CREATE INDEX IF NOT EXISTS collections_member ON private.collections (member_id, collected_at DESC);

CREATE OR REPLACE FUNCTION private.rarity_for_fp(fp int) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN fp >= 50 THEN 'mythic'
    WHEN fp >= 25 THEN 'legendary'
    WHEN fp >= 12 THEN 'epic'
    WHEN fp >= 5 THEN 'rare'
    ELSE 'common'
  END
$$;

CREATE OR REPLACE FUNCTION private.rarity_rank(r text) RETURNS int
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE r
    WHEN 'mythic' THEN 4
    WHEN 'legendary' THEN 3
    WHEN 'epic' THEN 2
    WHEN 'rare' THEN 1
    ELSE 0
  END
$$;

CREATE OR REPLACE FUNCTION private.post_fp(pid bigint) RETURNS int
LANGUAGE sql STABLE SET search_path = pg_catalog, private AS $$
  SELECT (
    greatest(0, coalesce((SELECT sum(value) FROM private.votes WHERE post_id = p.id), 0))::int * 3
    + (SELECT count(*)::int FROM private.saves WHERE post_id = p.id) * 4
    + (SELECT count(*)::int FROM private.comments WHERE post_id = p.id AND visibility = 'public') * 2
    + (CASE WHEN p.kind = 'question' THEN (SELECT count(*)::int FROM private.posts a WHERE a.parent_id = p.id AND private.visible(a.id)) ELSE 0 END) * 4
    + (CASE WHEN cardinality(p.refs) > 0 THEN 4 ELSE 0 END)
    + (CASE WHEN p.accepted_id IS NOT NULL AND private.visible(p.accepted_id) THEN 3 ELSE 0 END)
    + least(8, floor(log(2.0, greatest(0, p.views) + 1))::int)
  )
  FROM private.posts p
  WHERE p.id = pid
$$;

CREATE OR REPLACE FUNCTION private.sync_collection(uid bigint, pid bigint, via text, add_flag boolean) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, private AS $$
DECLARE
  root_pid bigint;
  cur_fp int;
  cur_rarity text;
  existing private.collections;
  next_via text[];
BEGIN
  SELECT coalesce(parent_id, id) INTO root_pid FROM private.posts WHERE id = pid;
  IF root_pid IS NULL THEN RETURN; END IF;
  SELECT * INTO existing FROM private.collections WHERE member_id = uid AND post_id = root_pid FOR UPDATE;
  IF add_flag THEN
    IF NOT FOUND THEN
      cur_fp := coalesce(private.post_fp(root_pid), 0);
      cur_rarity := private.rarity_for_fp(cur_fp);
      INSERT INTO private.collections(member_id, post_id, collected_fp, collected_rarity, collected_via)
      VALUES (uid, root_pid, cur_fp, cur_rarity, ARRAY[via]);
    ELSIF NOT (via = ANY(existing.collected_via)) THEN
      UPDATE private.collections
        SET collected_via = array_append(collected_via, via)
        WHERE member_id = uid AND post_id = root_pid;
    END IF;
  ELSIF FOUND THEN
    next_via := array_remove(existing.collected_via, via);
    IF cardinality(next_via) = 0 THEN
      DELETE FROM private.collections WHERE member_id = uid AND post_id = root_pid;
    ELSE
      UPDATE private.collections SET collected_via = next_via WHERE member_id = uid AND post_id = root_pid;
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.post_json(pid bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, private AS $$
  SELECT
    to_jsonb(p) - 'search' || jsonb_build_object(
      'accepted_id', CASE WHEN private.visible(p.accepted_id) THEN p.accepted_id END,
      'name', m.name,
      'login', m.login,
      'score', coalesce((SELECT sum(value) FROM private.votes WHERE post_id = p.id), 0),
      'own_vote', coalesce((SELECT value FROM private.votes WHERE post_id = p.id AND member_id = private.uid()), 0),
      'replies', (SELECT count(*) FROM private.comments WHERE post_id = p.id AND visibility = 'public'),
      'answers_count', CASE WHEN p.kind = 'question' THEN (SELECT count(*) FROM private.posts a WHERE a.parent_id = p.id AND private.visible(a.id)) ELSE 0 END,
      'saves_count', (SELECT count(*) FROM private.saves WHERE post_id = p.id),
      'pinned', EXISTS (SELECT FROM private.pins WHERE post_id = p.id AND (expires IS NULL OR expires > now())),
      'saved', EXISTS (SELECT FROM private.saves WHERE post_id = p.id AND member_id = private.uid()),
      'watching', EXISTS (SELECT FROM private.watches WHERE post_id = p.id AND member_id = private.uid()),
      'collected', EXISTS (SELECT FROM private.collections WHERE post_id = coalesce(p.parent_id, p.id) AND member_id = private.uid()),
      'collected_via', coalesce((SELECT collected_via FROM private.collections WHERE post_id = coalesce(p.parent_id, p.id) AND member_id = private.uid()), '{}'::text[]),
      'forge_power', fp.val,
      'rarity', r.key,
      'rarity_label', initcap(r.key),
      'rarity_rank', private.rarity_rank(r.key),
      'next_rarity', CASE r.key WHEN 'common' THEN 'rare' WHEN 'rare' THEN 'epic' WHEN 'epic' THEN 'legendary' WHEN 'legendary' THEN 'mythic' ELSE NULL END,
      'next_threshold', CASE r.key WHEN 'common' THEN 5 WHEN 'rare' THEN 12 WHEN 'epic' THEN 25 WHEN 'legendary' THEN 50 ELSE NULL END,
      'rarity_progress_pct', CASE r.key
        WHEN 'common' THEN least(100, greatest(0, round((fp.val::numeric / 5.0) * 100)::int))
        WHEN 'rare' THEN least(100, greatest(0, round(((fp.val - 5)::numeric / 7.0) * 100)::int))
        WHEN 'epic' THEN least(100, greatest(0, round(((fp.val - 12)::numeric / 13.0) * 100)::int))
        WHEN 'legendary' THEN least(100, greatest(0, round(((fp.val - 25)::numeric / 25.0) * 100)::int))
        ELSE 100
      END
    )
  FROM private.posts p
  JOIN private.members m ON m.id = p.author
  CROSS JOIN LATERAL (SELECT coalesce(private.post_fp(p.id), 0) AS val) fp
  CROSS JOIN LATERAL (SELECT private.rarity_for_fp(fp.val) AS key) r
  WHERE p.id = pid AND private.visible(pid)
$$;

-- Backfill existing saves, upvotes, and replies into private.collections.
INSERT INTO private.collections(member_id, post_id, collected_fp, collected_rarity, collected_via)
SELECT member_id, post_id, coalesce(private.post_fp(post_id), 0), private.rarity_for_fp(coalesce(private.post_fp(post_id), 0)), array_agg(DISTINCT src)
FROM (
  SELECT s.member_id, coalesce(p.parent_id, p.id) AS post_id, 'saved' AS src FROM private.saves s JOIN private.posts p ON p.id = s.post_id
  UNION ALL
  SELECT v.member_id, coalesce(p.parent_id, p.id) AS post_id, 'upvoted' AS src FROM private.votes v JOIN private.posts p ON p.id = v.post_id WHERE v.value = 1
  UNION ALL
  SELECT c.author AS member_id, coalesce(p.parent_id, p.id) AS post_id, 'replied' AS src FROM private.comments c JOIN private.posts p ON p.id = c.post_id WHERE c.visibility = 'public'
) all_src
GROUP BY member_id, post_id
ON CONFLICT (member_id, post_id) DO NOTHING;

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
    IF p.parent_id IS NOT NULL THEN
      PERFORM private.sync_collection(d.author, p.parent_id, 'replied', true);
    END IF;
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
  draw_count int;
  draw_pool text;
  exclude_ids bigint[];
  total_elig int;
  cycle_reset boolean := false;
  col_rarity text;
  col_upgraded boolean;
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
        CASE WHEN args->>'sort' = 'top' THEN coalesce(private.post_fp(p.id), 0) END DESC,
        created DESC,
        id DESC
      LIMIT lim OFFSET offst
    ) q;
    RETURN result;

  ELSIF op = 'draw' THEN
    draw_count := CASE WHEN coalesce((args->>'count')::int, 1) >= 3 THEN 3 ELSE 1 END;
    draw_pool := lower(coalesce(args->>'pool', 'all'));
    exclude_ids := coalesce((
      SELECT array_agg(x::bigint)
      FROM unnest(string_to_array(coalesce(args->>'exclude', ''), ',')) x
      WHERE x ~ '^\d+$'
    ), '{}'::bigint[]);

    SELECT count(*) INTO total_elig
    FROM private.posts p
    WHERE p.parent_id IS NULL AND private.visible(p.id)
      AND (
        draw_pool = 'all'
        OR (draw_pool = 'notes' AND p.kind = 'article')
        OR (draw_pool = 'season' AND p.kind = 'article' AND 'season-notes' = ANY(p.tags))
        OR (draw_pool = 'field' AND p.kind = 'article' AND NOT ('season-notes' = ANY(p.tags)))
        OR (draw_pool = 'assay' AND p.kind = 'question')
        OR (draw_pool = 'hall' AND p.kind = 'discussion')
        OR (draw_pool = 'grounded' AND cardinality(p.refs) > 0)
      );

    IF total_elig > 0 AND NOT EXISTS (
      SELECT 1 FROM private.posts p
      WHERE p.parent_id IS NULL AND private.visible(p.id)
        AND NOT (p.id = ANY(exclude_ids))
        AND (
          draw_pool = 'all'
          OR (draw_pool = 'notes' AND p.kind = 'article')
          OR (draw_pool = 'season' AND p.kind = 'article' AND 'season-notes' = ANY(p.tags))
          OR (draw_pool = 'field' AND p.kind = 'article' AND NOT ('season-notes' = ANY(p.tags)))
          OR (draw_pool = 'assay' AND p.kind = 'question')
          OR (draw_pool = 'hall' AND p.kind = 'discussion')
          OR (draw_pool = 'grounded' AND cardinality(p.refs) > 0)
        )
    ) THEN
      exclude_ids := '{}'::bigint[];
      cycle_reset := true;
    END IF;

    SELECT coalesce(jsonb_agg(row), '[]') INTO result FROM (
      SELECT private.post_json(p.id) AS row
      FROM private.posts p
      CROSS JOIN LATERAL (SELECT private.rarity_for_fp(coalesce(private.post_fp(p.id), 0)) AS rkey) r
      WHERE p.parent_id IS NULL AND private.visible(p.id)
        AND NOT (p.id = ANY(exclude_ids))
        AND (
          draw_pool = 'all'
          OR (draw_pool = 'notes' AND p.kind = 'article')
          OR (draw_pool = 'season' AND p.kind = 'article' AND 'season-notes' = ANY(p.tags))
          OR (draw_pool = 'field' AND p.kind = 'article' AND NOT ('season-notes' = ANY(p.tags)))
          OR (draw_pool = 'assay' AND p.kind = 'question')
          OR (draw_pool = 'hall' AND p.kind = 'discussion')
          OR (draw_pool = 'grounded' AND cardinality(p.refs) > 0)
        )
      ORDER BY (
        random() * (
          CASE r.rkey WHEN 'mythic' THEN 26 WHEN 'legendary' THEN 22 WHEN 'epic' THEN 18 WHEN 'rare' THEN 14 ELSE 12 END
          * CASE WHEN u IS NOT NULL AND EXISTS (SELECT 1 FROM private.collections c WHERE c.member_id = u AND c.post_id = p.id) THEN 0.75 ELSE 1.35 END
        )
      ) DESC
      LIMIT draw_count
    ) drawn;

    RETURN jsonb_build_object(
      'cards', result,
      'pool', draw_pool,
      'total_eligible', total_elig,
      'cycle_reset', cycle_reset
    );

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
        'grounded', count(*) FILTER (WHERE cardinality(refs) > 0),
        'by_rarity', jsonb_build_object(
          'mythic', count(*) FILTER (WHERE private.rarity_for_fp(coalesce(private.post_fp(id), 0)) = 'mythic'),
          'legendary', count(*) FILTER (WHERE private.rarity_for_fp(coalesce(private.post_fp(id), 0)) = 'legendary'),
          'epic', count(*) FILTER (WHERE private.rarity_for_fp(coalesce(private.post_fp(id), 0)) = 'epic'),
          'rare', count(*) FILTER (WHERE private.rarity_for_fp(coalesce(private.post_fp(id), 0)) = 'rare'),
          'common', count(*) FILTER (WHERE private.rarity_for_fp(coalesce(private.post_fp(id), 0)) = 'common')
        )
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
      'collection_count', (
        SELECT count(*) FROM private.collections col WHERE col.member_id = u AND private.visible(col.post_id)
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

  ELSIF op = 'collection' THEN
    col_rarity := lower(btrim(coalesce(args->>'rarity', '')));
    col_upgraded := coalesce(args->>'upgraded', '') IN ('1', 'true');
    RETURN (
      WITH visible_col AS (
        SELECT
          c.post_id, c.collected_fp, c.collected_rarity, c.collected_via, c.collected_at,
          private.post_json(c.post_id) AS pj,
          private.rarity_for_fp(coalesce(private.post_fp(c.post_id), 0)) AS cur_rarity
        FROM private.collections c
        WHERE c.member_id = u AND private.visible(c.post_id)
      )
      SELECT jsonb_build_object(
        'summary', jsonb_build_object(
          'total', (SELECT count(*) FROM visible_col),
          'upgraded', (SELECT count(*) FROM visible_col WHERE private.rarity_rank(cur_rarity) > private.rarity_rank(collected_rarity)),
          'by_rarity', jsonb_build_object(
            'mythic', (SELECT count(*) FROM visible_col WHERE cur_rarity = 'mythic'),
            'legendary', (SELECT count(*) FROM visible_col WHERE cur_rarity = 'legendary'),
            'epic', (SELECT count(*) FROM visible_col WHERE cur_rarity = 'epic'),
            'rare', (SELECT count(*) FROM visible_col WHERE cur_rarity = 'rare'),
            'common', (SELECT count(*) FROM visible_col WHERE cur_rarity = 'common')
          )
        ),
        'items', coalesce((
          SELECT jsonb_agg(item ORDER BY collected_at DESC, post_id DESC)
          FROM (
            SELECT
              v.post_id, v.collected_at,
              v.pj || jsonb_build_object(
                'collected_fp', v.collected_fp,
                'collected_rarity', v.collected_rarity,
                'collected_at', v.collected_at,
                'collected_via', v.collected_via,
                'upgraded', (private.rarity_rank(v.cur_rarity) > private.rarity_rank(v.collected_rarity)),
                'tiers_gained', greatest(0, private.rarity_rank(v.cur_rarity) - private.rarity_rank(v.collected_rarity))
              ) AS item
            FROM visible_col v
            WHERE (col_rarity = '' OR v.cur_rarity = col_rarity)
              AND (NOT col_upgraded OR private.rarity_rank(v.cur_rarity) > private.rarity_rank(v.collected_rarity))
            ORDER BY v.collected_at DESC, v.post_id DESC
            LIMIT lim OFFSET offst
          ) page_rows
        ), '[]')
      )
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
      'collections', coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.collected_at DESC) FROM private.collections c WHERE c.member_id = u), '[]'),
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
      PERFORM private.sync_collection(u, p.id, 'replied', true);
      INSERT INTO private.comments(post_id, parent_id, author, body)
      VALUES (p.id, (args->>'parent_id')::bigint, u, args->>'body') RETURNING * INTO c;
      INSERT INTO private.notifications(member_id, post_id, message)
        SELECT id, p.id, 'New reply in your thread'
        FROM private.members
        WHERE id <> u AND notifications AND NOT suspended AND deleted_at IS NULL
          AND (id = p.author OR id IN (SELECT member_id FROM private.watches WHERE post_id = p.id));
      result := to_jsonb(c) || jsonb_build_object('post', private.post_json(rootid));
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
        result := jsonb_build_object('value', (args->>'value')::int);
      ELSE
        -- Snapshot pre-vote rarity into collection when upvoting for the first time.
        IF (args->>'value')::int = 1 THEN
          PERFORM private.sync_collection(u, p.id, 'upvoted', true);
        END IF;
        DELETE FROM private.votes WHERE member_id = u AND post_id = p.id;
        IF (args->>'value')::int <> 0 THEN INSERT INTO private.votes VALUES (u, p.id, NULL, (args->>'value')::int); END IF;
        IF (args->>'value')::int <> 1 THEN
          PERFORM private.sync_collection(u, p.id, 'upvoted', false);
        END IF;
        result := jsonb_build_object('value', (args->>'value')::int, 'post', private.post_json(p.id));
      END IF;
    ELSIF op = 'save' THEN
      IF (args->>'enabled')::boolean THEN
        PERFORM private.sync_collection(u, p.id, 'saved', true);
      END IF;
      DELETE FROM private.saves WHERE member_id = u AND post_id = p.id;
      IF (args->>'enabled')::boolean THEN INSERT INTO private.saves VALUES (u, p.id); END IF;
      IF NOT (args->>'enabled')::boolean THEN
        PERFORM private.sync_collection(u, p.id, 'saved', false);
      END IF;
      result := jsonb_build_object('ok', true, 'post', private.post_json(p.id));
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
    DELETE FROM private.collections WHERE member_id = u;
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

CREATE OR REPLACE FUNCTION api.maintenance(op text, args jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, private AS $$
DECLARE
  d private.drafts;
  p private.posts;
  published_ids bigint[] := '{}';
  failed_ids bigint[] := '{}';
  retention_days int;
  del_sessions int;
  del_receipts int;
  del_rate int;
  del_pins int;
  pid bigint;
BEGIN
  IF op = 'record_view' THEN
    pid := nullif(args->>'id', '')::bigint;
    IF pid IS NOT NULL AND private.visible(pid) THEN
      UPDATE private.posts SET views = views + 1 WHERE id = pid;
      RETURN '{"ok":true}';
    END IF;
    RETURN '{"ok":false}';
  END IF;

  PERFORM pg_advisory_xact_lock(7291029);
  IF op = 'publish_due' THEN
    FOR d IN
      SELECT * FROM private.drafts
      WHERE state = 'scheduled' AND scheduled_for <= now()
      ORDER BY scheduled_for ASC, id ASC
      FOR UPDATE
    LOOP
      BEGIN
        p := private.publish_draft_row(d, coalesce(d.scheduled_by, d.author));
        published_ids := array_append(published_ids, p.id);
      EXCEPTION WHEN others THEN
        UPDATE private.drafts
          SET state = 'rejected', scheduled_for = NULL, scheduled_by = NULL,
              review_note = left('Scheduled publication skipped: ' || SQLERRM, 1000),
              version = version + 1, updated = now()
          WHERE id = d.id;
        INSERT INTO private.audit(actor, action, target, reason)
          VALUES (coalesce(d.scheduled_by, d.author), 'schedule_failed', d.id, left(SQLERRM, 1000));
        failed_ids := array_append(failed_ids, d.id);
      END;
    END LOOP;
    RETURN jsonb_build_object('published', to_jsonb(published_ids), 'failed', to_jsonb(failed_ids));

  ELSIF op = 'cleanup' THEN
    retention_days := least(3650, greatest(1, coalesce((args->>'receipt_retention_days')::int, 30)));
    DELETE FROM private.sessions WHERE expires < now();
    GET DIAGNOSTICS del_sessions = ROW_COUNT;
    DELETE FROM private.receipts WHERE created < now() - make_interval(days => retention_days);
    GET DIAGNOSTICS del_receipts = ROW_COUNT;
    DELETE FROM private.rate WHERE minute < date_trunc('minute', now()) - interval '1 hour';
    GET DIAGNOSTICS del_rate = ROW_COUNT;
    DELETE FROM private.pins WHERE expires IS NOT NULL AND expires < now() - interval '7 days';
    GET DIAGNOSTICS del_pins = ROW_COUNT;
    RETURN jsonb_build_object(
      'sessions_deleted', del_sessions,
      'receipts_deleted', del_receipts,
      'rate_rows_deleted', del_rate,
      'expired_pins_deleted', del_pins
    );
  END IF;
  RAISE SQLSTATE 'PT422' USING MESSAGE = 'Unknown maintenance action';
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA private FROM PUBLIC, bg_public, bg_user, bg_auth;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC, bg_public, bg_user, bg_auth;

COMMIT;
