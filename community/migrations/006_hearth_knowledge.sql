-- Unified The Hearth: Knowledge Notes (Guild-Build/bunker KNs) and Guild Guides
-- synced idempotently as first-class Hearth posts while preserving Git authorship,
-- Forge Power (+4 grounded/measured bonus), Living Collection, and community discussion.
BEGIN;

ALTER TABLE private.posts
  ADD COLUMN IF NOT EXISTS source_id text CHECK (source_id IS NULL OR length(source_id) BETWEEN 1 AND 64),
  ADD COLUMN IF NOT EXISTS source_kind text NOT NULL DEFAULT 'community' CHECK (source_kind IN ('community', 'kn', 'guide')),
  ADD COLUMN IF NOT EXISTS source_stage text NOT NULL DEFAULT '' CHECK (length(source_stage) <= 40),
  ADD COLUMN IF NOT EXISTS source_digest text NOT NULL DEFAULT '' CHECK (length(source_digest) <= 1000),
  ADD COLUMN IF NOT EXISTS source_url text NOT NULL DEFAULT '' CHECK (source_url = '' OR source_url ~ '^https://\S+$'),
  ADD COLUMN IF NOT EXISTS source_version int NOT NULL DEFAULT 1 CHECK (source_version >= 1),
  ADD COLUMN IF NOT EXISTS source_hash text NOT NULL DEFAULT '' CHECK (length(source_hash) <= 64);

CREATE UNIQUE INDEX IF NOT EXISTS posts_source_id_uq
  ON private.posts (source_id)
  WHERE source_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS posts_source_kind_idx
  ON private.posts (source_kind, created DESC)
  WHERE parent_id IS NULL AND visibility = 'public';

-- Grounded / Measured bonus (+4 FP) applies once if a post cites BuildGuild records OR is a synced KN/Guide.
CREATE OR REPLACE FUNCTION private.post_fp(pid bigint) RETURNS int
LANGUAGE sql STABLE SET search_path = pg_catalog, private AS $$
  SELECT (
    greatest(0, coalesce((SELECT sum(value) FROM private.votes WHERE post_id = p.id), 0))::int * 3
    + (SELECT count(*)::int FROM private.saves WHERE post_id = p.id) * 4
    + (SELECT count(*)::int FROM private.comments WHERE post_id = p.id AND visibility = 'public') * 2
    + (CASE WHEN p.kind = 'question' THEN (SELECT count(*)::int FROM private.posts a WHERE a.parent_id = p.id AND private.visible(a.id)) ELSE 0 END) * 4
    + (CASE WHEN cardinality(p.refs) > 0 OR p.source_kind IN ('kn', 'guide') THEN 4 ELSE 0 END)
    + (CASE WHEN p.accepted_id IS NOT NULL AND private.visible(p.accepted_id) THEN 3 ELSE 0 END)
    + least(8, floor(log(2.0, greatest(0, p.views) + 1))::int)
  )
  FROM private.posts p
  WHERE p.id = pid
$$;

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
  filter_source text := lower(btrim(coalesce(args->>'source', '')));
  qtext text := btrim(coalesce(args->>'q', ''));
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
        AND (
          qtext = ''
          OR search @@ websearch_to_tsquery('english', left(qtext, 200))
          OR lower(coalesce(p.source_id, '')) = lower(qtext)
        )
        AND (coalesce(args->>'kind', '') = '' OR kind = args->>'kind')
        AND (filter_source = '' OR p.source_kind = filter_source)
        AND (coalesce(args->>'tag', '') = '' OR lower(args->>'tag') = ANY(tags))
        AND (filter_ref = '' OR filter_ref = ANY(refs))
        AND (NOT only_cited OR cardinality(refs) > 0 OR p.source_kind IN ('kn', 'guide'))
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
        OR (draw_pool = 'kn' AND p.source_kind = 'kn')
        OR (draw_pool = 'guides' AND p.source_kind = 'guide')
        OR (draw_pool = 'notes' AND p.kind = 'article' AND p.source_kind = 'community')
        OR (draw_pool = 'season' AND p.kind = 'article' AND 'season-notes' = ANY(p.tags))
        OR (draw_pool = 'field' AND p.kind = 'article' AND p.source_kind = 'community' AND NOT ('season-notes' = ANY(p.tags)))
        OR (draw_pool = 'assay' AND p.kind = 'question')
        OR (draw_pool = 'hall' AND p.kind = 'discussion')
        OR (draw_pool = 'grounded' AND (cardinality(p.refs) > 0 OR p.source_kind IN ('kn', 'guide')))
      );

    IF total_elig > 0 AND NOT EXISTS (
      SELECT 1 FROM private.posts p
      WHERE p.parent_id IS NULL AND private.visible(p.id)
        AND NOT (p.id = ANY(exclude_ids))
        AND (
          draw_pool = 'all'
          OR (draw_pool = 'kn' AND p.source_kind = 'kn')
          OR (draw_pool = 'guides' AND p.source_kind = 'guide')
          OR (draw_pool = 'notes' AND p.kind = 'article' AND p.source_kind = 'community')
          OR (draw_pool = 'season' AND p.kind = 'article' AND 'season-notes' = ANY(p.tags))
          OR (draw_pool = 'field' AND p.kind = 'article' AND p.source_kind = 'community' AND NOT ('season-notes' = ANY(p.tags)))
          OR (draw_pool = 'assay' AND p.kind = 'question')
          OR (draw_pool = 'hall' AND p.kind = 'discussion')
          OR (draw_pool = 'grounded' AND (cardinality(p.refs) > 0 OR p.source_kind IN ('kn', 'guide')))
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
          OR (draw_pool = 'kn' AND p.source_kind = 'kn')
          OR (draw_pool = 'guides' AND p.source_kind = 'guide')
          OR (draw_pool = 'notes' AND p.kind = 'article' AND p.source_kind = 'community')
          OR (draw_pool = 'season' AND p.kind = 'article' AND 'season-notes' = ANY(p.tags))
          OR (draw_pool = 'field' AND p.kind = 'article' AND p.source_kind = 'community' AND NOT ('season-notes' = ANY(p.tags)))
          OR (draw_pool = 'assay' AND p.kind = 'question')
          OR (draw_pool = 'hall' AND p.kind = 'discussion')
          OR (draw_pool = 'grounded' AND (cardinality(p.refs) > 0 OR p.source_kind IN ('kn', 'guide')))
        )
      ORDER BY (
        random() * (
          CASE r.rkey WHEN 'mythic' THEN 26 WHEN 'legendary' THEN 22 WHEN 'epic' THEN 18 WHEN 'rare' THEN 14 ELSE 12 END
          * CASE WHEN u IS NOT NULL AND EXISTS (SELECT 1 FROM private.collections c WHERE c.member_id = u AND c.post_id = p.id) THEN 0.75 ELSE 1.35 END
        )
      ) DESC
      LIMIT draw_count
    ) picked;

    RETURN jsonb_build_object('cards', result, 'pool', draw_pool, 'total_eligible', total_elig, 'cycle_reset', cycle_reset);

  ELSIF op = 'thread' THEN
    pid := nullif(args->>'id', '')::bigint;
    IF pid IS NULL AND coalesce(btrim(args->>'source_id'), '') <> '' THEN
      SELECT id INTO pid FROM private.posts WHERE lower(source_id) = lower(btrim(args->>'source_id')) LIMIT 1;
    END IF;
    IF pid IS NULL OR NOT private.visible(pid) THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Post not found';
    END IF;
    RETURN jsonb_build_object(
      'post', private.post_json(pid),
      'answers', coalesce((
        SELECT jsonb_agg(private.post_json(a.id))
        FROM (
          SELECT a.id
          FROM private.posts a
          JOIN private.posts q ON q.id = a.parent_id
          WHERE a.parent_id = pid AND private.visible(a.id)
          ORDER BY
            EXISTS (SELECT FROM private.pins x WHERE x.post_id = a.id AND x.scope = 'thread' AND (x.expires IS NULL OR x.expires > now())) DESC,
            (q.accepted_id = a.id) DESC,
            a.id
          LIMIT lim OFFSET offst
        ) a
      ), '[]'),
      'comments', coalesce((
        SELECT jsonb_agg(row)
        FROM (
          SELECT to_jsonb(c) || jsonb_build_object(
            'name', m.name,
            'score', coalesce((SELECT sum(value) FROM private.votes WHERE comment_id = c.id), 0),
            'own_vote', coalesce((SELECT value FROM private.votes WHERE comment_id = c.id AND member_id = u), 0),
            'pinned', EXISTS (SELECT FROM private.pins WHERE comment_id = c.id AND scope = 'thread' AND (expires IS NULL OR expires > now()))
          ) row
          FROM private.comments c
          JOIN private.members m ON m.id = c.author
          WHERE c.post_id = pid AND c.visibility = 'public'
          ORDER BY
            EXISTS (SELECT FROM private.pins x WHERE x.comment_id = c.id AND x.scope = 'thread' AND (x.expires IS NULL OR x.expires > now())) DESC,
            c.id
          LIMIT lim OFFSET offst
        ) c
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
        'kn', count(*) FILTER (WHERE source_kind = 'kn'),
        'guides', count(*) FILTER (WHERE source_kind = 'guide'),
        'season_notes', count(*) FILTER (WHERE kind = 'article' AND source_kind = 'community' AND 'season-notes' = ANY(tags)),
        'field_notes', count(*) FILTER (WHERE kind = 'article' AND source_kind = 'community' AND NOT ('season-notes' = ANY(tags))),
        'community_notes', count(*) FILTER (WHERE kind = 'article' AND source_kind = 'community'),
        'articles', count(*) FILTER (WHERE kind = 'article'),
        'questions', count(*) FILTER (WHERE kind = 'question'),
        'discussions', count(*) FILTER (WHERE kind = 'discussion'),
        'grounded', count(*) FILTER (WHERE cardinality(refs) > 0 OR source_kind IN ('kn', 'guide')),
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
      'drafts', coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM private.drafts d WHERE d.author = u), '[]'),
      'posts', coalesce((SELECT jsonb_agg(to_jsonb(p) - 'search' ORDER BY p.id) FROM private.posts p WHERE p.author = u), '[]'),
      'comments', coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM private.comments c WHERE c.author = u), '[]'),
      'saves', coalesce((SELECT jsonb_agg(s.post_id ORDER BY s.post_id) FROM private.saves s WHERE s.member_id = u), '[]'),
      'collections', coalesce((SELECT jsonb_agg(to_jsonb(col) ORDER BY col.collected_at DESC) FROM private.collections col WHERE col.member_id = u), '[]'),
      'watches', coalesce((SELECT jsonb_agg(w.post_id ORDER BY w.post_id) FROM private.watches w WHERE w.member_id = u), '[]'),
      'subscriptions', jsonb_build_object(
        'authors', coalesce((SELECT jsonb_agg(af.author_id ORDER BY af.author_id) FROM private.author_follows af WHERE af.follower_id = u), '[]'),
        'tags', coalesce((SELECT jsonb_agg(tf.tag ORDER BY tf.tag) FROM private.tag_follows tf WHERE tf.member_id = u), '[]')
      ),
      'notifications', coalesce((SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id DESC) FROM private.notifications n WHERE n.member_id = u), '[]')
    );

  ELSIF op = 'admin' THEN
    IF me.role = 'member' THEN
      RAISE SQLSTATE 'PT403' USING MESSAGE = 'Staff access required';
    END IF;
    RETURN jsonb_build_object(
      'review', CASE WHEN me.role IN ('editor', 'admin') THEN coalesce((
        SELECT jsonb_agg(to_jsonb(d) ORDER BY d.updated DESC)
        FROM (SELECT * FROM private.drafts WHERE state = 'submitted' ORDER BY updated DESC LIMIT 50) d
      ), '[]') ELSE '[]'::jsonb END,
      'scheduled', CASE WHEN me.role IN ('editor', 'admin') THEN coalesce((
        SELECT jsonb_agg(to_jsonb(d) ORDER BY d.scheduled_for ASC)
        FROM (SELECT * FROM private.drafts WHERE state = 'scheduled' ORDER BY scheduled_for ASC LIMIT 50) d
      ), '[]') ELSE '[]'::jsonb END,
      'reports', CASE WHEN me.role IN ('moderator', 'admin') THEN coalesce((
        SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id DESC)
        FROM (SELECT * FROM private.reports ORDER BY resolved, id DESC LIMIT 50) r
      ), '[]') ELSE '[]'::jsonb END,
      'members', CASE WHEN me.role IN ('moderator', 'admin') THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', id, 'login', login, 'name', name, 'role', role, 'suspended', suspended, 'deleted', deleted_at IS NOT NULL) ORDER BY id)
        FROM (SELECT * FROM private.members ORDER BY id LIMIT 50) m
      ), '[]') ELSE '[]'::jsonb END,
      'audit', CASE WHEN me.role IN ('moderator', 'admin') THEN coalesce((
        SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id DESC)
        FROM (SELECT * FROM private.audit ORDER BY id DESC LIMIT 50) a
      ), '[]') ELSE '[]'::jsonb END
    );
  END IF;
  RAISE SQLSTATE 'PT404' USING MESSAGE = 'Unknown query';
END $$;

-- Guard Git-synced KNs/guides from being forked into web edits via trigger on private.drafts.
CREATE OR REPLACE FUNCTION private.guard_synced_draft() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, private AS $$
BEGIN
  IF NEW.post_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM private.posts WHERE id = NEW.post_id AND source_id IS NOT NULL
  ) THEN
    RAISE SQLSTATE 'PT403' USING MESSAGE = 'Git-synced knowledge entries must be edited in their source repository';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS drafts_guard_synced ON private.drafts;
CREATE TRIGGER drafts_guard_synced
  BEFORE INSERT OR UPDATE ON private.drafts
  FOR EACH ROW EXECUTE FUNCTION private.guard_synced_draft();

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
  src_id text;
  src_kind text;
  src_stage text;
  src_digest text;
  src_url text;
  src_ver int;
  src_hash text;
  src_title text;
  src_body text;
  src_tags text[];
  src_refs text[];
  src_author bigint;
  src_login text;
  src_author_name text;
  src_created timestamptz;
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

  IF op = 'sync_knowledge' THEN
    src_id := btrim(coalesce(args->>'source_id', ''));
    src_kind := lower(btrim(coalesce(args->>'source_kind', 'kn')));
    src_stage := left(btrim(coalesce(args->>'source_stage', '')), 40);
    src_digest := left(btrim(coalesce(args->>'source_digest', '')), 1000);
    src_url := btrim(coalesce(args->>'source_url', ''));
    src_ver := greatest(1, coalesce((args->>'source_version')::int, 1));
    src_hash := left(btrim(coalesce(args->>'source_hash', '')), 64);
    src_title := left(btrim(coalesce(args->>'title', '')), 180);
    src_body := coalesce(args->>'body', '');
    src_author := coalesce((args->>'author_id')::bigint, 900000);
    src_login := left(btrim(coalesce(args->>'author_login', 'buildguild-hearth')), 80);
    src_author_name := left(btrim(coalesce(args->>'author_name', 'GuildBuild · The Hearth')), 80);
    src_created := coalesce(nullif(args->>'published_at', '')::timestamptz, now());

    IF length(src_id) NOT BETWEEN 1 AND 64 OR src_kind NOT IN ('kn', 'guide') THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid knowledge source metadata';
    END IF;
    IF length(src_title) NOT BETWEEN 1 AND 180 OR octet_length(src_body) NOT BETWEEN 1 AND 131072 THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid knowledge title or body';
    END IF;
    IF src_url <> '' AND src_url !~ '^https://\S+$' THEN
      RAISE SQLSTATE 'PT422' USING MESSAGE = 'Invalid knowledge source URL';
    END IF;

    SELECT coalesce(array_agg(DISTINCT lower(btrim(x))), '{}') INTO src_tags
      FROM jsonb_array_elements_text(coalesce(args->'tags', '[]')) x
      WHERE lower(btrim(x)) ~ '^[a-z0-9][a-z0-9-]{0,29}$';
    src_tags := src_tags[1:10];

    SELECT coalesce(array_agg(DISTINCT lower(btrim(x))), '{}') INTO src_refs
      FROM jsonb_array_elements_text(coalesce(args->'refs', '[]')) x
      WHERE lower(btrim(x)) ~ '^(build|trial|season):[a-z0-9][a-z0-9-]{0,63}$|^module:(skill|agent|hook|mcp|playbook|tool)/[a-z0-9][a-z0-9-]{0,63}$';
    src_refs := src_refs[1:10];

    INSERT INTO private.members(id, login, name, bio, role)
    VALUES (src_author, src_login, src_author_name, 'Measured knowledge notes (KNs) and guides from the BuildGuild Hearth.', 'editor')
    ON CONFLICT (id) DO NOTHING;

    SELECT * INTO p FROM private.posts WHERE source_id = src_id FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO private.posts(
        kind, parent_id, author, title, slug, body, tags, refs,
        source_id, source_kind, source_stage, source_digest, source_url, source_version, source_hash,
        created, updated
      ) VALUES (
        'article', NULL, src_author, src_title, private.slugify(src_title), src_body, src_tags, src_refs,
        src_id, src_kind, src_stage, src_digest, src_url, src_ver, src_hash,
        src_created, now()
      ) RETURNING * INTO p;
      INSERT INTO private.revisions(post_id, version, body, title, tags, refs, actor)
      VALUES (p.id, p.version, p.body, p.title, p.tags, p.refs, src_author);
      INSERT INTO private.audit(actor, action, target, reason)
      VALUES (src_author, 'sync_knowledge', p.id, 'Created ' || src_id);
      RETURN jsonb_build_object('action', 'created', 'id', p.id, 'slug', p.slug, 'version', p.version, 'source_id', src_id);
    END IF;

    IF p.source_hash <> '' AND p.source_hash = src_hash THEN
      RETURN jsonb_build_object('action', 'unchanged', 'id', p.id, 'slug', p.slug, 'version', p.version, 'source_id', src_id);
    END IF;

    UPDATE private.posts
      SET title = src_title,
          slug = private.slugify(src_title),
          body = src_body,
          tags = src_tags,
          refs = src_refs,
          source_kind = src_kind,
          source_stage = src_stage,
          source_digest = src_digest,
          source_url = src_url,
          source_version = src_ver,
          source_hash = src_hash,
          version = version + 1,
          updated = now()
      WHERE id = p.id
      RETURNING * INTO p;
    INSERT INTO private.revisions(post_id, version, body, title, tags, refs, actor)
    VALUES (p.id, p.version, p.body, p.title, p.tags, p.refs, src_author);
    INSERT INTO private.audit(actor, action, target, reason)
    VALUES (src_author, 'sync_knowledge', p.id, 'Updated ' || src_id || ' (src v' || src_ver || ')');
    RETURN jsonb_build_object('action', 'updated', 'id', p.id, 'slug', p.slug, 'version', p.version, 'source_id', src_id);

  ELSIF op = 'publish_due' THEN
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
