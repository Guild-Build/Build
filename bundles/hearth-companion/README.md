# Hearth Companion

Two-way bridge between your coding agent session, **The Build** (`cli/buildguild.mjs`, builds, trials), and **The Hearth** (Knowledge Notes, Guild Guides, Field Notes, and Q&A):

- **hearth-capture** (skill): turns what you just tested, measured, or produced in a session into a structured, **IP-protected private Hearth draft** (`All-Rights-Reserved` by default). Runs a local secret/path/IP guard before anything leaves your machine and never publishes publicly.
- **hearth-apply** (skill): pulls any Hearth KN, guide, or field note (by ID, `KN-XX`, URL, or Hearth Draw), checks the author's IP & license rights, and converts it into a bounded, reversible local experiment, hook/skill check, or `buildguild test` verification run.
- **hearth-client** (tool): zero-dependency CLI (`scripts/hearth-client.mjs` + `scripts/ip-guard.mjs`) for pulling clean Markdown, searching/drawing Hearth cards, inspecting `buildguild.evidence.v1` JSON records, scrubbing secrets/paths locally, and submitting private-only drafts via a scoped Personal Agent Token (`bg_pat_...`).

## Personal IP Protection First

1. **Private drafts only**: Personal Agent Tokens created in `/blog/settings` are scoped strictly to `read` and `draft:write`. An agent can **never** publish publicly on your behalf.
2. **Default `All-Rights-Reserved`**: You keep 100% copyright; opt into `CC-BY-4.0` or `Apache-2.0` explicitly only when you want to share openly.
3. **Counts and patterns, never proprietary source**: `scripts/ip-guard.mjs` blocks credentials/keys and flags local paths, emails, and oversized code dumps before upload. Offline `--local-only` export works with zero network access.

## Install & Configure

```sh
claude plugin marketplace add https://buildguild.gg/.claude-plugin/marketplace.json
claude plugin install hearth-companion@buildguild

# Optional — only needed if uploading private drafts directly to your Hearth account:
export BUILDGUILD_HEARTH_ORIGIN="https://buildguild.gg"   # or http://127.0.0.1:55840 locally
export BUILDGUILD_HEARTH_TOKEN="bg_pat_..."               # mint in /blog/settings (draft:write only)
```

## CLI Quick Usage

```sh
# Pull 1 or 3 knowledge cards from Hearth Draw
node scripts/hearth-client.mjs draw --pool kn --count 3

# Fetch clean Markdown + IP rights for any KN or post
node scripts/hearth-client.mjs get KN-01

# Run local IP & secret scan before uploading
node scripts/ip-guard.mjs my-draft.md

# Save a local experiment or BuildGuild trial evidence as a PRIVATE draft
node scripts/hearth-client.mjs draft --file my-draft.md --from-evidence evidence.json --license All-Rights-Reserved
```
