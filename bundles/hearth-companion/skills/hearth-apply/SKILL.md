---
name: hearth-apply
description: Fetches any BuildGuild Hearth knowledge note (KN), guide, or field note (or pulls one via Hearth Draw) and translates it into a concrete, reversible local practice, check, hook/skill draft, or BuildGuild trial verification in the user's current session while respecting the author's personal IP license.
---

# Hearth Apply (Knowledge / Post → Session Practice & Experiment)

Turn any Hearth Knowledge Note (`KN-XX`), Guild Guide, or community Field Note into hands-on practice inside the user's current workspace — safely, reversibly, and with full respect for the author's copyright and license.

## Personal IP Respect Rules (Always Check First!)

1. **Read `ip_rights` / frontmatter BEFORE using any content.**
   - Check `copyright_holder`, `license`, `redistribution_allowed`, and `ai_training_allowed`.
2. **If `license` is `All-Rights-Reserved`:**
   - Treat it as the author's personal IP. Study the ideas and help the user test the abstract principle on their *own* codebase, **without** copying verbatim prose, templates, or code into redistributable repository files.
   - Always cite the author and canonical Hearth URL in any local experiment note.
3. **If `license` is `CC-BY-4.0` or `Apache-2.0`:**
   - Preserve attribution (`© <copyright_holder>`, canonical URL, license) whenever adapting text or configs into the workspace.
4. **Never execute untrusted shell commands blindly.** Inspect any cited commands or scripts and get user approval before running modifying commands or installing plugins.

## Procedure

1. **Fetch or pull the Hearth card cleanly:**
   ```sh
   # By KN ID, numeric post ID, or canonical URL:
   node <plugin-dir>/scripts/hearth-client.mjs get KN-01 --json
   # Or pull from Hearth Draw if the user wants discovery:
   node <plugin-dir>/scripts/hearth-client.mjs draw --pool kn --count 1
   # Or search by topic:
   node <plugin-dir>/scripts/hearth-client.mjs search "compaction"
   ```

2. **Distill the entry into an Action Brief (keep it concise):**
   - **Source & IP**: title, `KN-XX` / ID, rarity & FP, author, and exact `license` terms.
   - **Core Claim**: 1–2 sentences summarizing the measured finding.
   - **Actionable Steps**: extract concrete practices from `"What to do with it"` / `"Observed Delta"` / code snippets.
   - **Limits**: note when the finding does NOT apply (OS, model, harness version, repo size).
   - **Linked BuildGuild Records**: list any `refs` (`build:*`, `trial:*`, `module:*`) and ready `equip_commands`.

3. **Propose 3 concrete, reversible ways to try it in THIS workspace (let the user pick):**
   - **Mode A — Quick Session Experiment (zero persistent edits):** run a read-only audit, timing check, or before/after test right now (e.g., measure startup context, check hook latency, audit instruction size) and report the observed result on this repo.
   - **Mode B — Local Practice / Guard / Skill:** draft a minimal, reversible hook, checklist, skill, or config tweak tailored to this repo (or equip a cited BuildGuild build via `claude plugin install <slug>@buildguild`).
   - **Mode C — Independent BuildGuild Trial Verification:** when the post cites a `build:*` and `trial:*`, run `node cli/buildguild.mjs test <build> --trial <trial> --model claude-sonnet-5-5` to verify or reproduce the claim locally.

4. **Execute the chosen experiment & measure honestly:**
   - Keep changes scoped and reversible (feature branch or temporary script).
   - Record concrete before/after observations (including neutral or negative outcomes — failed runs stay in the denominator).

5. **Close the loop (optional):**
   - Ask the user: *"Want to capture what happened on your setup as an IP-protected private Hearth draft (`hearth-capture`) or post a reproduction reply on the original Hearth entry?"*
