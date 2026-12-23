#!/usr/bin/env node
// Standalone zero-dependency Personal IP & Secret Guard for BuildGuild Hearth Companion.
// Blocks credentials/private keys and flags local paths, emails, private IPs, and oversized code dumps
// BEFORE any context leaves the user's machine.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const BLOCKING_SECRET_RULES = [
  ['anthropic_key', /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, 'Anthropic API key (sk-ant-...)'],
  ['openai_key', /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{24,}\b/g, 'API secret key (sk-...)'],
  ['github_token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, 'GitHub access token'],
  ['github_pat', /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, 'GitHub fine-grained PAT'],
  ['hearth_token', /\bbg_pat_[A-Za-z0-9_-]{20,}\b/g, 'BuildGuild Hearth Agent Token (bg_pat_...)'],
  ['stripe_key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g, 'Stripe live secret key'],
  ['webhook_secret', /\bwhsec_[A-Za-z0-9]{16,}\b/g, 'Webhook signing secret'],
  ['aws_access_key', /\bAKIA[0-9A-Z]{16}\b/g, 'AWS access key ID'],
  ['private_key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, 'Private key PEM block'],
  ['bearer_header', /Authorization\s*:\s*Bearer\s+[A-Za-z0-9._-]{20,}/gi, 'Hardcoded Authorization Bearer header'],
  ['db_url_creds', /\bpostgres(?:ql)?:\/\/[^:\s/]+:[^@\s/]{6,}@[^\s]+/gi, 'Database URL with embedded password'],
];

const ADVISORY_LEAK_RULES = [
  ['local_unix_path', /(?<![A-Za-z0-9])\/(?:Users|home)\/[A-Za-z0-9._-]+\/[^\s`"')]+/g, 'Local home directory path (replace with ~/ or relative path)'],
  ['local_win_path', /[A-Z]:\\Users\\[A-Za-z0-9._-]+\\[^\s`"')]+/g, 'Local Windows user path (replace with relative path)'],
  ['email_address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, 'Email address (verify intended disclosure)'],
  ['private_ipv4', /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g, 'Internal/private network IP address'],
];

export function scanText(text) {
  const src = String(text || '');
  const blockers = [];
  const warnings = [];
  for (const [code, re, label] of BLOCKING_SECRET_RULES) {
    re.lastIndex = 0;
    if (re.test(src)) blockers.push({ code, label });
  }
  for (const [code, re, label] of ADVISORY_LEAK_RULES) {
    re.lastIndex = 0;
    const matches = src.match(re);
    if (matches && matches.length) warnings.push({ code, label, count: matches.length });
  }
  for (const m of src.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    const lines = m[1].split('\n').length;
    if (lines > 80) {
      warnings.push({
        code: 'large_code_block',
        label: `Large fenced code block (${lines} lines) — prefer counts, patterns, and small excerpts over full proprietary source files`,
        count: 1,
      });
      break;
    }
  }
  return { ok: blockers.length === 0, blockers, warnings };
}

export function redactLocalPaths(text) {
  return String(text || '')
    .replace(/(?<![A-Za-z0-9])\/(?:Users|home)\/[A-Za-z0-9._-]+\//g, '~/')
    .replace(/[A-Z]:\\Users\\[A-Za-z0-9._-]+\\/g, '~\\');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const doRedact = args.includes('--redact-paths');
  const file = args.find(a => !a.startsWith('--'));
  if (!file) {
    console.error('Usage: node ip-guard.mjs [--json] [--redact-paths] <file.md>');
    process.exit(2);
  }
  let text = readFileSync(resolve(file), 'utf8');
  let redacted = false;
  if (doRedact) {
    const next = redactLocalPaths(text);
    if (next !== text) {
      writeFileSync(resolve(file), next, 'utf8');
      text = next;
      redacted = true;
    }
  }
  const report = { ...scanText(text), redacted_paths: redacted };
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    if (!report.ok) {
      console.error('BLOCKED — secrets or credentials detected:');
      for (const b of report.blockers) console.error('  -', b.label);
    } else {
      console.log('PASS — no blocking secrets detected.');
    }
    if (report.warnings.length) {
      console.log('Personal IP & privacy advisories:');
      for (const w of report.warnings) console.log(`  - ${w.label} (${w.count})`);
    }
    if (redacted) console.log('Redacted local user home paths in place.');
  }
  process.exit(report.ok ? 0 : 1);
}
