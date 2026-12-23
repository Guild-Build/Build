BEGIN;
CREATE SCHEMA IF NOT EXISTS private;
CREATE SCHEMA IF NOT EXISTS api;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='bg_public') THEN CREATE ROLE bg_public NOLOGIN; END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='bg_user') THEN CREATE ROLE bg_user NOLOGIN; END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='bg_auth') THEN CREATE ROLE bg_auth NOLOGIN; END IF;
END $$;
CREATE TABLE private.members(id bigint PRIMARY KEY CHECK(id>0), login text NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80), bio text NOT NULL DEFAULT '' CHECK(length(bio)<=1000), website text NOT NULL DEFAULT '' CHECK(website='' OR website ~ '^https://[^[:space:]]+$'), role text NOT NULL DEFAULT 'member' CHECK(role IN('member','editor','moderator','admin')), suspended boolean NOT NULL DEFAULT false, activity boolean NOT NULL DEFAULT true, notifications boolean NOT NULL DEFAULT true, version int NOT NULL DEFAULT 1, joined timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.sessions(token text PRIMARY KEY CHECK(length(token)=64), member_id bigint NOT NULL REFERENCES private.members, csrf text NOT NULL, expires timestamptz NOT NULL);
CREATE TABLE private.posts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text NOT NULL CHECK(kind IN('article','question','discussion','answer')), parent_id bigint REFERENCES private.posts, author bigint NOT NULL REFERENCES private.members, title text NOT NULL CHECK(length(title) BETWEEN 1 AND 180), body text NOT NULL CHECK(octet_length(body) BETWEEN 1 AND 131072), tags text[] NOT NULL DEFAULT '{}', visibility text NOT NULL DEFAULT 'public' CHECK(visibility IN('public','hidden')), locked boolean NOT NULL DEFAULT false, version int NOT NULL DEFAULT 1, accepted_id bigint REFERENCES private.posts, created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(), search tsvector GENERATED ALWAYS AS(to_tsvector('english',title||' '||body)) STORED, CHECK((kind='answer')=(parent_id IS NOT NULL)), CHECK(cardinality(tags)<=10));
CREATE TABLE private.drafts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, author bigint NOT NULL REFERENCES private.members, post_id bigint REFERENCES private.posts, parent_id bigint REFERENCES private.posts, kind text NOT NULL CHECK(kind IN('article','question','discussion','answer')), title text NOT NULL CHECK(length(title) BETWEEN 1 AND 180), body text NOT NULL CHECK(octet_length(body) BETWEEN 1 AND 131072), tags text[] NOT NULL DEFAULT '{}', base_version int, version int NOT NULL DEFAULT 1, state text NOT NULL DEFAULT 'private' CHECK(state IN('private','submitted','published','rejected')), updated timestamptz NOT NULL DEFAULT now(), CHECK(cardinality(tags)<=10));
CREATE TABLE private.comments(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, post_id bigint NOT NULL REFERENCES private.posts, parent_id bigint REFERENCES private.comments, author bigint NOT NULL REFERENCES private.members, body text NOT NULL CHECK(octet_length(body) BETWEEN 1 AND 16384), visibility text NOT NULL DEFAULT 'public' CHECK(visibility IN('public','hidden')), version int NOT NULL DEFAULT 1, created timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.votes(member_id bigint NOT NULL REFERENCES private.members, post_id bigint REFERENCES private.posts, comment_id bigint REFERENCES private.comments, value int NOT NULL CHECK(value IN(-1,1)), CHECK(num_nonnulls(post_id,comment_id)=1));
CREATE UNIQUE INDEX vote_post ON private.votes(member_id,post_id) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX vote_comment ON private.votes(member_id,comment_id) WHERE comment_id IS NOT NULL;
CREATE TABLE private.pins(post_id bigint REFERENCES private.posts,comment_id bigint REFERENCES private.comments,scope text NOT NULL CHECK(scope IN('home','thread','tag')),tag text NOT NULL DEFAULT '',expires timestamptz,actor bigint NOT NULL REFERENCES private.members,reason text NOT NULL,CHECK(num_nonnulls(post_id,comment_id)=1),CHECK((comment_id IS NULL) OR scope='thread'));
CREATE UNIQUE INDEX pin_post ON private.pins(post_id,scope,tag) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX pin_comment ON private.pins(comment_id) WHERE comment_id IS NOT NULL;
CREATE TABLE private.saves(member_id bigint REFERENCES private.members,post_id bigint REFERENCES private.posts,PRIMARY KEY(member_id,post_id));
CREATE TABLE private.watches(member_id bigint REFERENCES private.members,post_id bigint REFERENCES private.posts,PRIMARY KEY(member_id,post_id));
CREATE TABLE private.notifications(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,member_id bigint NOT NULL REFERENCES private.members,post_id bigint REFERENCES private.posts,message text NOT NULL,read boolean NOT NULL DEFAULT false,created timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.reports(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,reporter bigint NOT NULL REFERENCES private.members,post_id bigint NOT NULL REFERENCES private.posts,reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 1000),resolved boolean NOT NULL DEFAULT false,UNIQUE(reporter,post_id));
CREATE TABLE private.audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,actor bigint NOT NULL REFERENCES private.members,action text NOT NULL,target bigint,reason text NOT NULL,created timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.revisions(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,post_id bigint NOT NULL REFERENCES private.posts,version int NOT NULL,body text NOT NULL,title text NOT NULL,actor bigint NOT NULL REFERENCES private.members,created timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.receipts(actor bigint NOT NULL REFERENCES private.members,key text NOT NULL,request jsonb NOT NULL,result jsonb NOT NULL,created timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor,key));
CREATE TABLE private.rate(member_id bigint PRIMARY KEY REFERENCES private.members,minute timestamptz NOT NULL,count int NOT NULL);
CREATE INDEX post_search ON private.posts USING gin(search);
CREATE INDEX post_feed ON private.posts(visibility,created DESC,id DESC);
CREATE INDEX post_parent ON private.posts(parent_id,visibility,id);
CREATE INDEX post_author ON private.posts(author,created DESC);
CREATE INDEX comments_post ON private.comments(post_id,id);
CREATE INDEX notify_owner ON private.notifications(member_id,id DESC);
CREATE INDEX drafts_owner ON private.drafts(author,updated DESC);
CREATE TABLE private.schema_migrations(name text PRIMARY KEY,sha256 text NOT NULL,applied timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION private.relationships() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,private AS $$
BEGIN
 IF TG_TABLE_NAME='posts' THEN
  IF TG_OP='UPDATE' AND (NEW.kind IS DISTINCT FROM OLD.kind OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.author<>OLD.author) THEN RAISE check_violation USING MESSAGE='Post identity is immutable'; END IF;
  IF NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT FROM private.posts WHERE id=NEW.parent_id AND kind='question' AND parent_id IS NULL) THEN RAISE check_violation USING MESSAGE='Answer parent must be a question'; END IF;
  IF NEW.accepted_id IS NOT NULL AND NOT EXISTS(SELECT FROM private.posts WHERE id=NEW.accepted_id AND kind='answer' AND parent_id=NEW.id) THEN RAISE check_violation USING MESSAGE='Accepted answer belongs to question'; END IF;
 ELSIF TG_TABLE_NAME='comments' THEN
  IF TG_OP='UPDATE' AND (NEW.post_id<>OLD.post_id OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.author<>OLD.author) THEN RAISE check_violation USING MESSAGE='Reply identity is immutable'; END IF;
  IF NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT FROM private.comments WHERE id=NEW.parent_id AND post_id=NEW.post_id AND id<NEW.id) THEN RAISE check_violation USING MESSAGE='Reply parent must precede it in same post'; END IF;
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER post_relationship BEFORE INSERT OR UPDATE ON private.posts FOR EACH ROW EXECUTE FUNCTION private.relationships();
CREATE TRIGGER comment_relationship BEFORE INSERT OR UPDATE ON private.comments FOR EACH ROW EXECUTE FUNCTION private.relationships();
CREATE FUNCTION private.uid() RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims',true)::jsonb->>'sub','')::bigint $$;
CREATE FUNCTION private.visible(pid bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT FROM private.posts p LEFT JOIN private.posts root ON root.id=p.parent_id WHERE p.id=pid AND p.visibility='public' AND (p.parent_id IS NULL OR root.visibility='public')) $$;
CREATE FUNCTION private.post_json(pid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT to_jsonb(p)-'search' || jsonb_build_object('name',m.name,'login',m.login,'score',coalesce((SELECT sum(value) FROM private.votes WHERE post_id=p.id),0),'own_vote',coalesce((SELECT value FROM private.votes WHERE post_id=p.id AND member_id=private.uid()),0),'replies',(SELECT count(*) FROM private.comments WHERE post_id=p.id AND visibility='public'),'pinned',EXISTS(SELECT FROM private.pins WHERE post_id=p.id AND (expires IS NULL OR expires>now())),'saved',EXISTS(SELECT FROM private.saves WHERE post_id=p.id AND member_id=private.uid()),'watching',EXISTS(SELECT FROM private.watches WHERE post_id=p.id AND member_id=private.uid())) FROM private.posts p JOIN private.members m ON m.id=p.author WHERE p.id=pid AND private.visible(pid)
$$;
CREATE FUNCTION api.query(op text,args jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,private AS $$
DECLARE u bigint:=private.uid(); me private.members; result jsonb; pid bigint; lim int:=least(50,greatest(1,coalesce((args->>'limit')::int,20))); offst int:=least(10000,greatest(0,coalesce((args->>'offset')::int,0)));
BEGIN
 SELECT * INTO me FROM private.members WHERE id=u;
 IF op='feed' THEN
 SELECT coalesce(jsonb_agg(row),'[]') INTO result FROM (SELECT private.post_json(p.id) row FROM private.posts p WHERE parent_id IS NULL AND private.visible(p.id) AND (coalesce(args->>'q','')='' OR search @@ websearch_to_tsquery('english',left(args->>'q',200))) AND (coalesce(args->>'kind','')='' OR kind=args->>'kind') AND (coalesce(args->>'tag','')='' OR args->>'tag'=ANY(tags)) ORDER BY EXISTS(SELECT FROM private.pins x WHERE x.post_id=p.id AND (x.expires IS NULL OR x.expires>now()) AND (x.scope='home' OR x.scope='tag' AND x.tag=args->>'tag')) DESC, CASE WHEN args->>'sort'='top' THEN (SELECT coalesce(sum(value),0) FROM private.votes WHERE post_id=p.id) END DESC,created DESC,id DESC LIMIT lim OFFSET offst) q; RETURN result;
 ELSIF op='thread' THEN
 pid:=(args->>'id')::bigint; IF NOT private.visible(pid) THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Post not found'; END IF;
 RETURN jsonb_build_object('post',private.post_json(pid),'answers',coalesce((SELECT jsonb_agg(private.post_json(id) ORDER BY id) FROM (SELECT id FROM private.posts WHERE parent_id=pid AND private.visible(id) ORDER BY id LIMIT lim OFFSET offst) s),'[]'),'comments',coalesce((SELECT jsonb_agg(row ORDER BY id) FROM (SELECT c.id,to_jsonb(c)||jsonb_build_object('name',m.name,'score',coalesce((SELECT sum(value) FROM private.votes WHERE comment_id=c.id),0),'own_vote',coalesce((SELECT value FROM private.votes WHERE comment_id=c.id AND member_id=u),0),'pinned',EXISTS(SELECT FROM private.pins WHERE comment_id=c.id AND (expires IS NULL OR expires>now()))) row FROM private.comments c JOIN private.members m ON m.id=c.author WHERE c.post_id=pid AND c.visibility='public' ORDER BY c.id LIMIT lim OFFSET offst) s),'[]'));
 ELSIF op='profile' THEN
 SELECT * INTO me FROM private.members WHERE id=(args->>'id')::bigint;
 IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Member not found'; END IF;
 RETURN jsonb_build_object('id',me.id,'login',me.login,'name',me.name,'bio',me.bio,'website',me.website,'role',me.role,'joined',me.joined,'posts',CASE WHEN me.activity THEN coalesce((SELECT jsonb_agg(private.post_json(id)) FROM (SELECT id FROM private.posts WHERE author=me.id AND private.visible(id) ORDER BY id DESC LIMIT lim OFFSET offst) p),'[]') ELSE '[]'::jsonb END);
 END IF;
 IF u IS NULL OR me.id IS NULL THEN RAISE SQLSTATE 'PT401' USING MESSAGE='Sign in required'; END IF;
 IF op='me' THEN RETURN to_jsonb(me);
 ELSIF op='writing' THEN RETURN coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY updated DESC) FROM (SELECT * FROM private.drafts WHERE author=u ORDER BY updated DESC LIMIT lim OFFSET offst) d),'[]');
 ELSIF op='draft' THEN SELECT to_jsonb(d) INTO result FROM private.drafts d WHERE id=(args->>'id')::bigint AND (author=u OR state='submitted' AND me.role IN('editor','admin')); IF result IS NULL THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Draft not found'; END IF; RETURN result;
 ELSIF op='saved' THEN RETURN coalesce((SELECT jsonb_agg(private.post_json(post_id)) FROM (SELECT post_id FROM private.saves WHERE member_id=u AND private.visible(post_id) ORDER BY post_id DESC LIMIT lim OFFSET offst) s),'[]');
 ELSIF op='notifications' THEN RETURN coalesce((SELECT jsonb_agg(to_jsonb(n) ORDER BY id DESC) FROM (SELECT * FROM private.notifications WHERE member_id=u AND (post_id IS NULL OR private.visible(post_id)) ORDER BY id DESC LIMIT lim OFFSET offst) n),'[]');
 ELSIF op='admin' AND me.role IN('editor','moderator','admin') AND NOT me.suspended THEN
 RETURN jsonb_build_object('review',CASE WHEN me.role IN('editor','admin') THEN coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM (SELECT * FROM private.drafts WHERE state='submitted' ORDER BY id LIMIT 50) d),'[]') ELSE '[]'::jsonb END,'reports',CASE WHEN me.role IN('moderator','admin') THEN coalesce((SELECT jsonb_agg(to_jsonb(r)) FROM (SELECT * FROM private.reports ORDER BY id DESC LIMIT 50) r),'[]') ELSE '[]'::jsonb END,'members',CASE WHEN me.role IN('moderator','admin') THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'role',role,'suspended',suspended)) FROM (SELECT * FROM private.members ORDER BY id LIMIT 50) m),'[]') ELSE '[]'::jsonb END,'audit',CASE WHEN me.role IN('moderator','admin') THEN coalesce((SELECT jsonb_agg(to_jsonb(a)) FROM (SELECT * FROM private.audit ORDER BY id DESC LIMIT 50) a),'[]') ELSE '[]'::jsonb END);
 END IF;
 RAISE SQLSTATE 'PT403' USING MESSAGE='Operation not permitted';
END $$;
CREATE FUNCTION api.command(op text,args jsonb,key text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,private AS $$
DECLARE u bigint:=private.uid(); me private.members; d private.drafts; p private.posts; c private.comments; existing private.receipts; result jsonb; target bigint; ownerid bigint; taglist text[]; rootid bigint; cnt int; act text; why text;
BEGIN
 IF u IS NULL THEN RAISE SQLSTATE 'PT401' USING MESSAGE='Sign in required'; END IF;
 IF key IS NULL OR length(key) NOT BETWEEN 16 AND 100 THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Idempotency key required'; END IF;
 -- One short transaction-wide domain lock gives deterministic policy/visibility
 -- ordering for this bounded demo. Replace only after measured concurrency work.
 PERFORM pg_advisory_xact_lock(7291029);
 SELECT * INTO me FROM private.members WHERE id=u FOR UPDATE;
 IF NOT FOUND OR me.suspended THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Participation restricted'; END IF;
 IF args IS NULL OR jsonb_typeof(args)<>'object' OR args ?| ARRAY['actor','author','member_id','role'] THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Identity/grants are server owned'; END IF;
 IF op IN('draft_save','submit','publish','reject','comment_edit','comment_withdraw','profile') AND (args->>'version' IS NULL OR (args->>'version')::int<1) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Expected version required'; END IF;
 IF op='vote' AND (args->>'value' IS NULL OR args->>'target' IS NULL OR args->>'target' NOT IN('post','comment')) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Vote value and target required'; END IF;
 IF op IN('save','watch') AND args->>'enabled' IS NULL THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Desired state required'; END IF;
 SELECT * INTO existing FROM private.receipts r WHERE r.actor=u AND r.key=command.key;
 IF FOUND THEN IF existing.request=jsonb_build_object('op',op,'args',args) THEN RETURN existing.result; ELSE RAISE SQLSTATE 'PT409' USING MESSAGE='Idempotency key reused with different input'; END IF; END IF;
 INSERT INTO private.rate VALUES(u,date_trunc('minute',now()),1) ON CONFLICT(member_id) DO UPDATE SET count=CASE WHEN private.rate.minute=excluded.minute THEN private.rate.count+1 ELSE 1 END,minute=excluded.minute RETURNING count INTO cnt;
 IF cnt>120 THEN RAISE SQLSTATE 'PT429' USING MESSAGE='Please slow down'; END IF;
 target:=nullif(args->>'id','')::bigint;
 IF op IN('draft_create','draft_save') THEN
 SELECT coalesce(array_agg(DISTINCT lower(t)), '{}') INTO taglist FROM jsonb_array_elements_text(coalesce(args->'tags','[]')) t;
 IF cardinality(taglist)>10 OR EXISTS(SELECT FROM unnest(taglist) t WHERE t !~ '^[a-z0-9][a-z0-9-]{0,29}$') THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Invalid tags'; END IF;
 IF op='draft_create' THEN
 IF args->>'kind'='answer' THEN SELECT * INTO p FROM private.posts WHERE id=(args->>'parent_id')::bigint; IF NOT FOUND OR p.kind<>'question' OR p.locked OR NOT private.visible(p.id) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Answer requires an open question'; END IF;
 ELSIF args->>'parent_id' IS NOT NULL THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Only answers have parents'; END IF;
 IF args->>'post_id' IS NOT NULL THEN SELECT * INTO p FROM private.posts WHERE id=(args->>'post_id')::bigint; IF NOT FOUND OR p.author<>u OR p.locked OR NOT private.visible(p.id) THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Cannot edit this post'; END IF;
 IF p.kind IS DISTINCT FROM args->>'kind' OR p.parent_id IS DISTINCT FROM (args->>'parent_id')::bigint THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Post kind and parent are immutable'; END IF; END IF;
 INSERT INTO private.drafts(author,post_id,parent_id,kind,title,body,tags,base_version) VALUES(u,(args->>'post_id')::bigint,(args->>'parent_id')::bigint,args->>'kind',btrim(args->>'title'),args->>'body',taglist,CASE WHEN args->>'post_id' IS NOT NULL THEN p.version END) RETURNING * INTO d;
 ELSE
 SELECT * INTO d FROM private.drafts WHERE id=target AND author=u FOR UPDATE;
 IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Draft not found'; END IF;
 IF d.version<>(args->>'version')::int OR d.state='published' THEN RAISE SQLSTATE 'PT409' USING MESSAGE='Draft changed; reload before saving'; END IF;
 UPDATE private.drafts SET title=btrim(args->>'title'),body=args->>'body',tags=taglist,state='private',version=version+1,updated=now() WHERE id=d.id RETURNING * INTO d;
 END IF; result:=to_jsonb(d);
 ELSIF op IN('submit','publish','reject') THEN
 SELECT * INTO d FROM private.drafts WHERE id=target FOR UPDATE;
 IF NOT FOUND OR NOT (d.author=u OR d.state='submitted' AND me.role IN('editor','admin')) THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Draft not found'; END IF;
 IF d.version<>(args->>'version')::int OR d.state='published' THEN RAISE SQLSTATE 'PT409' USING MESSAGE='Draft version changed'; END IF;
 IF op='publish' THEN
 IF me.role NOT IN('editor','admin') AND (d.kind='article' OR d.author<>u) THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Article requires editor review'; END IF;
 IF d.parent_id IS NOT NULL THEN SELECT * INTO p FROM private.posts WHERE id=d.parent_id; IF NOT FOUND OR p.kind<>'question' OR p.locked OR NOT private.visible(p.id) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Answer parent unavailable'; END IF; END IF;
 IF d.post_id IS NULL THEN
 INSERT INTO private.posts(kind,parent_id,author,title,body,tags) VALUES(d.kind,d.parent_id,d.author,d.title,d.body,d.tags) RETURNING * INTO p;
 ELSE
 SELECT * INTO p FROM private.posts WHERE id=d.post_id FOR UPDATE;
 IF p.version<>d.base_version OR p.locked OR NOT private.visible(p.id) THEN RAISE SQLSTATE 'PT409' USING MESSAGE='Published version changed or locked'; END IF;
 UPDATE private.posts SET title=d.title,body=d.body,tags=d.tags,version=version+1,updated=now() WHERE id=p.id RETURNING * INTO p;
 END IF;
 INSERT INTO private.revisions(post_id,version,body,title,actor) VALUES(p.id,p.version,p.body,p.title,u);
 UPDATE private.drafts SET state='published',post_id=p.id,version=version+1,updated=now() WHERE id=d.id;
 INSERT INTO private.notifications(member_id,post_id,message) SELECT id,p.id,'A watched thread was updated' FROM private.members WHERE notifications AND id<>u AND id IN(SELECT member_id FROM private.watches WHERE post_id=coalesce(p.parent_id,p.id));
 INSERT INTO private.notifications(member_id,post_id,message) SELECT id,p.id,'Your post is published' FROM private.members WHERE id=d.author AND notifications;
 INSERT INTO private.audit(actor,action,target,reason) VALUES(u,'publish',p.id,'Published draft '||d.id);
 result:=jsonb_build_object('id',p.id,'version',p.version);
 ELSE
 IF op='reject' AND me.role NOT IN('editor','admin') THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Editor required'; END IF;
 UPDATE private.drafts SET state=CASE WHEN op='submit' THEN 'submitted' ELSE 'rejected' END,version=version+1 WHERE id=d.id RETURNING * INTO d;
 result:=to_jsonb(d);
 INSERT INTO private.audit(actor,action,target,reason) VALUES(u,op,d.id,left(coalesce(args->>'reason','Submitted for review'),1000));
 END IF;
 ELSIF op IN('comment','comment_edit','comment_withdraw','vote','save','watch','accept','withdraw','report') THEN
 IF op IN('comment_edit','comment_withdraw') OR (op='vote' AND args->>'target'='comment') THEN
 SELECT * INTO c FROM private.comments WHERE id=target; target:=c.post_id;
 END IF;
 SELECT * INTO p FROM private.posts WHERE id=target FOR UPDATE;
 IF NOT FOUND OR NOT private.visible(p.id) THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Post not found'; END IF;
 rootid:=coalesce(p.parent_id,p.id);
 IF p.locked OR EXISTS(SELECT FROM private.posts WHERE id=rootid AND locked) THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Thread is locked'; END IF;
 IF op='comment' THEN
 IF args->>'parent_id' IS NOT NULL AND NOT EXISTS(SELECT FROM private.comments WHERE id=(args->>'parent_id')::bigint AND post_id=p.id AND visibility='public') THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Reply parent belongs to another thread'; END IF;
 INSERT INTO private.comments(post_id,parent_id,author,body) VALUES(p.id,(args->>'parent_id')::bigint,u,args->>'body') RETURNING * INTO c;
 INSERT INTO private.notifications(member_id,post_id,message) SELECT id,p.id,'New reply in your thread' FROM private.members WHERE id<>u AND notifications AND (id=p.author OR id IN(SELECT member_id FROM private.watches WHERE post_id=p.id)); result:=to_jsonb(c);
 ELSIF op IN('comment_edit','comment_withdraw') THEN
 IF c.author<>u OR c.version<>(args->>'version')::int THEN RAISE SQLSTATE 'PT409' USING MESSAGE='Reply owner/version mismatch'; END IF;
 UPDATE private.comments SET body=CASE WHEN op='comment_edit' THEN args->>'body' ELSE body END,visibility=CASE WHEN op='comment_withdraw' THEN 'hidden' ELSE visibility END,version=version+1 WHERE id=c.id RETURNING * INTO c; result:=to_jsonb(c);
 ELSIF op='vote' THEN
 ownerid:=CASE WHEN args->>'target'='comment' THEN c.author ELSE p.author END;
 IF ownerid=u OR (c.id IS NOT NULL AND c.visibility<>'public') THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Cannot vote on this target'; END IF;
 IF (args->>'value')::int NOT IN(-1,0,1) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Invalid vote'; END IF;
 IF args->>'target'='comment' THEN DELETE FROM private.votes WHERE member_id=u AND comment_id=c.id; IF (args->>'value')::int<>0 THEN INSERT INTO private.votes VALUES(u,NULL,c.id,(args->>'value')::int); END IF;
 ELSE DELETE FROM private.votes WHERE member_id=u AND post_id=p.id; IF (args->>'value')::int<>0 THEN INSERT INTO private.votes VALUES(u,p.id,NULL,(args->>'value')::int); END IF; END IF; result:=jsonb_build_object('value',(args->>'value')::int);
 ELSIF op='save' THEN DELETE FROM private.saves WHERE member_id=u AND post_id=p.id; IF (args->>'enabled')::boolean THEN INSERT INTO private.saves VALUES(u,p.id); END IF; result:='{"ok":true}';
 ELSIF op='watch' THEN DELETE FROM private.watches WHERE member_id=u AND post_id=p.id; IF (args->>'enabled')::boolean THEN INSERT INTO private.watches VALUES(u,p.id); END IF; result:='{"ok":true}';
 ELSIF op='accept' THEN
 IF p.author<>u OR p.kind<>'question' THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Question author required'; END IF;
 IF args->>'answer_id' IS NOT NULL AND NOT EXISTS(SELECT FROM private.posts WHERE id=(args->>'answer_id')::bigint AND parent_id=p.id AND private.visible(id)) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Answer belongs to another question'; END IF;
 UPDATE private.posts SET accepted_id=(args->>'answer_id')::bigint,version=version+1 WHERE id=p.id; result:='{"ok":true}';
 ELSIF op='withdraw' THEN IF p.author<>u THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Author required'; END IF; UPDATE private.posts SET visibility='hidden',version=version+1 WHERE id=p.id; result:='{"ok":true}';
 ELSE INSERT INTO private.reports(reporter,post_id,reason) VALUES(u,p.id,args->>'reason') ON CONFLICT(reporter,post_id) DO NOTHING; result:='{"ok":true}'; END IF;
 ELSIF op='profile' THEN
 IF me.version<>(args->>'version')::int THEN RAISE SQLSTATE 'PT409' USING MESSAGE='Profile changed'; END IF;
 UPDATE private.members m SET name=args->>'name',bio=coalesce(args->>'bio',''),website=coalesce(args->>'website',''),activity=coalesce((args->>'activity')::boolean,true),notifications=coalesce((args->>'notifications')::boolean,true),version=version+1 WHERE id=u RETURNING to_jsonb(m) INTO result;
 ELSIF op='read_notification' THEN UPDATE private.notifications SET read=true WHERE id=target AND member_id=u; result:='{"ok":true}';
 ELSIF op='moderate' THEN
 act:=args->>'action';why:=btrim(args->>'reason');
 IF me.role NOT IN('moderator','admin') OR length(coalesce(why,'')) NOT BETWEEN 3 AND 1000 THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Staff role and reason required'; END IF;
 IF act IN('suspend','unsuspend') THEN
 IF target=u OR NOT EXISTS(SELECT FROM private.members WHERE id=target AND role='member') THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Cannot restrict this member'; END IF;
 UPDATE private.members SET suspended=(act='suspend'),version=version+1 WHERE id=target; DELETE FROM private.sessions WHERE member_id=target;
 ELSIF act='resolve' THEN UPDATE private.reports SET resolved=true WHERE id=target; IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Report not found'; END IF;
 ELSIF args->>'target'='comment' THEN
 SELECT * INTO c FROM private.comments WHERE id=target; IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Reply not found'; END IF;
 IF act IN('hide','restore') THEN UPDATE private.comments SET visibility=CASE WHEN act='hide' THEN 'hidden' ELSE 'public' END,version=version+1 WHERE id=target;
 ELSIF act IN('pin','unpin') THEN DELETE FROM private.pins WHERE comment_id=target; IF act='pin' THEN IF c.visibility<>'public' OR NOT private.visible(c.post_id) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Hidden target'; END IF; INSERT INTO private.pins(comment_id,scope,expires,actor,reason) VALUES(target,'thread',(args->>'expires')::timestamptz,u,why); END IF;
 ELSE RAISE SQLSTATE 'PT422' USING MESSAGE='Unsupported reply action'; END IF;
 ELSE
 SELECT * INTO p FROM private.posts WHERE id=target; IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE='Post not found'; END IF;
 IF act IN('hide','restore') THEN UPDATE private.posts SET visibility=CASE WHEN act='hide' THEN 'hidden' ELSE 'public' END,version=version+1 WHERE id=target;
 ELSIF act IN('lock','unlock') THEN UPDATE private.posts SET locked=(act='lock'),version=version+1 WHERE id=target;
 ELSIF act IN('pin','unpin') THEN DELETE FROM private.pins WHERE post_id=target; IF act='pin' THEN
 IF NOT private.visible(target) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Hidden target'; END IF;
 IF (p.kind='answer' AND coalesce(args->>'scope','home')<>'thread') OR (p.kind<>'answer' AND args->>'scope'='thread') OR (args->>'scope'='tag' AND NOT coalesce(args->>'tag'=ANY(p.tags),false)) THEN RAISE SQLSTATE 'PT422' USING MESSAGE='Pin scope does not match target'; END IF;
 INSERT INTO private.pins(post_id,scope,tag,expires,actor,reason) VALUES(target,coalesce(args->>'scope','home'),coalesce(args->>'tag',''),(args->>'expires')::timestamptz,u,why); END IF;
 ELSE RAISE SQLSTATE 'PT422' USING MESSAGE='Unsupported moderation action'; END IF; END IF;
 INSERT INTO private.audit(actor,action,target,reason) VALUES(u,act,target,why); result:='{"ok":true}';
 ELSE RAISE SQLSTATE 'PT422' USING MESSAGE='Unknown command'; END IF;
 INSERT INTO private.receipts VALUES(u,key,jsonb_build_object('op',op,'args',args),result,now()); RETURN result;
END $$;
CREATE FUNCTION api.session(op text,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,private AS $$
DECLARE m private.members; s private.sessions;
BEGIN
 IF op='create' THEN
 SELECT * INTO m FROM private.members WHERE id=(args->>'id')::bigint FOR UPDATE;
 IF FOUND THEN IF m.suspended THEN RAISE SQLSTATE 'PT403' USING MESSAGE='Participation restricted'; END IF; UPDATE private.members SET login=args->>'login' WHERE id=m.id;
 ELSE INSERT INTO private.members(id,login,name) VALUES((args->>'id')::bigint,args->>'login',left(args->>'login',80)); END IF;
 DELETE FROM private.sessions WHERE expires<now();
 INSERT INTO private.sessions VALUES(args->>'token',(args->>'id')::bigint,args->>'csrf',now()+interval '8 hours'); RETURN '{"ok":true}';
 ELSIF op='lookup' THEN SELECT * INTO s FROM private.sessions WHERE token=args->>'token' AND expires>now(); IF FOUND AND EXISTS(SELECT FROM private.members WHERE id=s.member_id AND NOT suspended) THEN RETURN jsonb_build_object('id',s.member_id,'csrf',s.csrf); END IF; RETURN 'null';
 ELSIF op='delete' THEN DELETE FROM private.sessions WHERE token=args->>'token'; RETURN '{"ok":true}'; END IF;
 RAISE SQLSTATE 'PT422' USING MESSAGE='Unknown session action';
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA private FROM PUBLIC,bg_public,bg_user,bg_auth;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA api FROM PUBLIC;
GRANT USAGE ON SCHEMA api TO bg_public,bg_user,bg_auth;
GRANT EXECUTE ON FUNCTION api.query(text,jsonb) TO bg_public,bg_user;
GRANT EXECUTE ON FUNCTION api.command(text,jsonb,text) TO bg_user;
GRANT EXECUTE ON FUNCTION api.session(text,jsonb) TO bg_auth;
COMMIT;
