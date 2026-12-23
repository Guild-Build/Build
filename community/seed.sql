BEGIN;
INSERT INTO private.members(id, login, name, bio, role) VALUES
  (900000, 'buildguild-hearth', 'GuildBuild · The Hearth', 'Measured knowledge notes (KNs) and guides from the BuildGuild Hearth.', 'editor'),
  (900001, 'demo-river', 'River Chen', 'I build small agent harnesses and write down what broke.', 'member'),
  (900002, 'demo-moss', 'Moss Patel', 'Learning in public. Testing hooks and handoff trials.', 'member'),
  (900003, 'demo-editor', 'Ellis · Editor', 'Helping measured field notes reach the next builder.', 'editor'),
  (900004, 'demo-moderator', 'Morgan · Moderator', 'Keep the workshop welcoming and the discussion useful.', 'moderator'),
  (900005, 'demo-admin', 'Alex · Admin', 'Local demonstration administrator.', 'admin');

INSERT INTO private.posts(kind, author, title, body, tags, refs) VALUES
  ('article', 900003, 'Season 0 field note: what Runbook First actually moves on Client Deployment',
   E'A measured slice beats a convincing diagram.\n\n## Hypothesis\nCan a single SessionStart hook ([[module:hook/operating-docs-notice]]) move real deployment reliability without adding heavy prompts?\n\n## What changed in Season 0\nOn [[trial:client-deployment-v1]], [[build:runbook-first]] led the bare runtime primarily on `preflight-then-change`, while matching bare on cases that did not require discovering a runbook.\n\n- Keep hooks small and inspectable.\n- Compare every run against bare runtime before claiming a gain.\n- Leave failed and neutral runs in the denominator.\n\n> Small reproducible increments compound faster than sprawling agent configs.\n\n**This is synthetic demo content.** Bring your own measured field notes when you are ready.',
   ARRAY['season-notes', 'field-notes', 'runbook'],
   ARRAY['build:runbook-first', 'trial:client-deployment-v1', 'module:hook/operating-docs-notice', 'season:season-0']),
  ('question', 900001, 'How do you keep a pre-tool hook fast under large monorepos?',
   E'My pre-tool safety hook works cleanly on small repositories, but slows down when git status scans tens of thousands of files.\n\nWhat would you change first: pathspec scoping, caching inside the turn, or moving checks to a post-edit hook like [[build:measured-delivery]]?\n\n```text\nPreToolUse -> hook script -> git check -> allow/deny\n```',
   ARRAY['hooks', 'questions'],
   ARRAY['build:measured-delivery']),
  ('discussion', 900002, 'What did you remove from your last agent build?',
   E'I removed three overlapping review prompts and replaced them with one checklist skill plus a deterministic merge guard.\n\nWhat simplification made your build easier to hand to another teammate?',
   ARRAY['building', 'discussion'],
   ARRAY['build:evidence-first-review']);

INSERT INTO private.posts(kind, parent_id, author, title, body, tags, refs) VALUES
  ('answer', 2, 900002, 'Scope the check to the staged or target path first',
   E'Pass the exact file path from the tool payload and run `git diff --cached -- <path>` instead of scanning the full working tree.\n\nThat keeps latency under 20 ms even in large repositories.',
   ARRAY['hooks'],
   ARRAY['build:measured-delivery']);

INSERT INTO private.posts(kind, author, title, body, tags, refs) VALUES
  ('article', 900001, 'Measured Delivery on Guild Smoke: why scout-first saved 18% tokens',
   E'Running a read-only scout before touching source files cut wasted edits across multi-file tasks.\n\n## Build & Modules\nTested [[build:measured-delivery]] with [[module:agent/scout]] and [[module:skill/test-first]] on [[trial:guild-smoke-v1]].\n\n## Observed Delta vs. Bare Runtime\nPass rate stayed steady while unnecessary file rewrites dropped noticeably on scoped changes.\n\n```sh\nnode cli/buildguild.mjs test measured-delivery --trial guild-smoke-v1 --model claude-sonnet-5-5\n```',
   ARRAY['field-notes', 'delivery', 'cost'],
   ARRAY['build:measured-delivery', 'trial:guild-smoke-v1', 'module:agent/scout']),
  ('discussion', 900002, 'Should Season 1 weight handoff clarity higher than raw pass rate?',
   E'On frontier models, bare runtimes pass simple edits easily — the real divergence shows up in honest handoffs, rollback steps, and knowing when to stop.\n\nCurious where builders think Season 1 weights should land.',
   ARRAY['seasons', 'discussion'],
   ARRAY[]::text[]);

INSERT INTO private.posts(kind, author, title, body, tags, refs, source_id, source_kind, source_stage, source_digest, source_url, source_version) VALUES
  ('article', 900000, 'Prose rules vs. deterministic hooks: why runtime guards catch habit',
   E'A sentence in an instruction file is a request; a pre-tool hook is a guard.\n\n## What to measure\nRun the same task suite with prose-only rules against a minimal pre-tool hook on [[build:runbook-first]] and log refusal counts alongside completion rate.\n\n## What to do with it\n1. Keep always-on rules tiny and resident.\n2. Put deterministic hooks behind boundaries that cannot fail silently.\n3. Inspect hook refusals to surface recurring habits.\n\n*Synthetic Apache-2.0 demo KN placeholder — sync your live Knowledge Catalogue via `scripts/sync-knowledge.mjs`.*',
   ARRAY['kn', 'measured', 'hooks'],
   ARRAY['build:runbook-first'],
   'KN-DEMO-01', 'kn', 'Measured',
   'A sentence in an instruction file is a request; a hook is a guard. Sync your live Knowledge Catalogue via scripts/sync-knowledge.mjs.',
   'https://buildguild.gg/guides/', 1),
  ('article', 900000, 'How BuildGuild tiers are earned from accepted trial evidence',
   E'BuildGuild tiers (`D`, `C`, `B`, `A`, `S`) are computed strictly from accepted evidence records — never voted in and never sold.\n\n## The ladder\n- **D**: listed build with no accepted trial evidence yet.\n- **C**: author reference run published and validated.\n- **B**: independent Assayer reproduction within tolerance.\n- **A**: B plus passing hidden-slice guild check and cost profile.\n- **S**: top A build per category when the season closes.\n\n## What community votes do\nHearth votes, bookmarks, and replies power Hearth card rarity and surface helpful notes — they never move a Build tier.',
   ARRAY['guide', 'tiers', 'trials'],
   ARRAY['season:season-0'],
   'GUIDE:how-tiers-are-earned', 'guide', 'Canon',
   'BuildGuild tiers (D through S) are computed strictly from accepted trial evidence records — never voted in and never sold.',
   'https://buildguild.gg/guides/how-tiers-are-earned/', 1);

INSERT INTO private.comments(post_id, author, body) VALUES
  (2, 900003, 'How large is the working tree and are untracked files ignored in the check?'),
  (3, 900001, 'I replaced a multi-step prompt template with one readable handoff note skill.');

INSERT INTO private.comments(post_id, parent_id, author, body) VALUES
  (2, 1, 900001, 'Roughly 45k files, and `-uno` helped cut the scan time in half.');

INSERT INTO private.pins(post_id, scope, actor, reason) VALUES
  (1, 'home', 900004, 'Season 0 orientation');

UPDATE private.posts SET views = 35 WHERE id = 1;
UPDATE private.posts SET views = 18 WHERE id = 2;
UPDATE private.posts SET views = 7 WHERE id = 3;
UPDATE private.posts SET views = 12 WHERE id = 5;
UPDATE private.posts SET views = 3 WHERE id = 6;
UPDATE private.posts SET views = 8 WHERE id = 8;

INSERT INTO private.votes(member_id, post_id, comment_id, value) VALUES
  (900001, 1, NULL, 1), (900002, 1, NULL, 1), (900004, 1, NULL, 1), (900005, 1, NULL, 1),
  (900002, 2, NULL, 1), (900002, 5, NULL, 1), (900003, 5, NULL, 1);

INSERT INTO private.saves(member_id, post_id) VALUES
  (900001, 1), (900002, 1), (900004, 1), (900002, 2), (900003, 5);

INSERT INTO private.collections(member_id, post_id, collected_fp, collected_rarity, collected_via) VALUES
  (900001, 1, 4, 'common', ARRAY['saved', 'upvoted']),
  (900001, 3, 6, 'rare', ARRAY['replied']),
  (900002, 1, 15, 'epic', ARRAY['saved', 'upvoted']),
  (900002, 2, 10, 'rare', ARRAY['saved', 'upvoted', 'replied']),
  (900002, 5, 11, 'rare', ARRAY['upvoted']);

INSERT INTO private.drafts(author, kind, title, body, tags, refs) VALUES
  (900001, 'article', 'Notes from our first calibration run', 'Private working notes. This text is not in the public feed.', ARRAY['trials'], ARRAY['trial:calibration-shell-v1']);

INSERT INTO private.revisions(post_id, version, body, title, tags, refs, actor)
  SELECT id, version, body, title, tags, refs, author FROM private.posts;
COMMIT;
