---
name: hearth-capture
description: Captures what was just tested, measured, or produced in the current session into an IP-protected BuildGuild Hearth private draft (context -> post). Enforces strict personal intellectual property protection, local secret/path redaction, and explicit human review before anything leaves the machine.
---

# Hearth Capture (Context → IP-Protected Private Draft)

Turn real work from this session — a benchmark, hook experiment, BuildGuild trial run, bug postmortem, or workflow lesson — into a measured Hearth draft while fiercely protecting the user's personal and organizational intellectual property.

## Non-Negotiable IP & Safety Rules

1. **Knowledge belongs to the author.** Treat every note as the user's personal intellectual property. Default license is **`All-Rights-Reserved`** unless the user explicitly chooses `CC-BY-4.0` or `Apache-2.0`.
2. **Counts, patterns, and classes — never proprietary source.** Do not copy confidential business logic, client names, internal hostnames, private prompts, credentials, or large chunks of company source code into a draft. Abstract the mechanism and report measured deltas, timings, token counts, and failure modes.
3. **Always run `ip-guard.mjs` before any upload.** Never bypass a secret blocker. Redact `/Users/...` or `C:\Users\...` paths and internal identifiers first.
4. **Private drafts ONLY — never publish publicly.** Even with `BUILDGUILD_HEARTH_TOKEN` set, upload only as a private draft (`POST /blog/api/agent/drafts`) and hand the user the browser `edit_url` so they inspect and publish manually.
5. **Explicit consent before network transfer.** Show the user the exact title, license, refs, and `ip-guard.mjs` report and ask whether to:
   - save **locally only** (`--local-only`), or
   - upload as a **private Hearth draft** (`hearth-client.mjs draft`).

## Procedure

1. **Gather real session evidence (never invent numbers):**
   - Review what was actually tested or changed in this session (commands run, pass/fail counts, latency/token deltas, files/modules touched).
   - If the user ran a BuildGuild trial (`node cli/buildguild.mjs test <build> --trial <trial> --model <model>`), locate the `evidence-*.json` file so `--from-evidence` can attach exact measured metrics and `[[build:...]]` / `[[trial:...]]` refs automatically.
   - Identify any BuildGuild catalog records cited (`build:<slug>`, `trial:<slug>`, `module:<type>/<slug>`, `season:<slug>`).

2. **Draft in BuildGuild's measured structure:**
   - **Title**: state the concrete finding or reader question (max 180 chars).
   - **First paragraph (3 sentences)**: the direct answer so a busy reader gets the takeaway immediately.
   - **`## Context & Hypothesis`**: what single change or approach was tested and why.
   - **`## Observed Delta`**: concrete numbers, tables, or before/after checks. Failed and neutral runs stay in the denominator.
   - **`## What to Do With It`**: 3–5 concrete, numbered actions another builder can test in their own setup.
   - **`## Limits & How We Know`**: sample size, model/harness version, OS, and where this does NOT apply.

3. **Run the local Personal IP & Secret Guard:**
   ```sh
   node <plugin-dir>/scripts/ip-guard.mjs --redact-paths <draft-file.md>
   ```
   - Fix every **blocker** (credentials, API keys, tokens, private keys).
   - Review every **warning** (local paths, emails, private IPs, >80-line code blocks) with the user and scrub anything private.

4. **Confirm IP license & destination with the user:**
   - Ask the user to confirm:
     - **License**: `All-Rights-Reserved` (default — personal IP), `CC-BY-4.0` (share with attribution), or `Apache-2.0` (open-source code/configs).
     - **Destination**: local Markdown file only OR private Hearth draft via `hearth-client.mjs`.

5. **Save or upload private draft:**
   ```sh
   # Offline / local-only option (zero network):
   node <plugin-dir>/scripts/hearth-client.mjs draft --file <draft-file.md> --license All-Rights-Reserved --local-only ./hearth-draft.md

   # Private Hearth draft upload (requires BUILDGUILD_HEARTH_TOKEN from /blog/settings):
   node <plugin-dir>/scripts/hearth-client.mjs draft \
     --file <draft-file.md> \
     --kind article \
     --license All-Rights-Reserved \
     --tags "field-notes,hooks" \
     --refs "build:runbook-first,trial:client-deployment-v1" \
     [--from-evidence evidence.json]
   ```
   - Return the `edit_url` clearly and remind the user: *"Saved as a private draft (`All-Rights-Reserved`). Review your text in the browser before publishing."*
