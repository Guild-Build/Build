// Shared zero-dependency Personal Intellectual Property (IP) model & secret/leak guard.
// Used identically by the Hearth server, SQLite store, and browser UI (and mirrored in bundles/hearth-companion).
// Protects member copyright ("Your files stay yours") and blocks accidental secret leakage.

export const DEFAULT_MEMBER_LICENSE = 'All-Rights-Reserved';

export const LICENSE_CATALOG = [
  {
    id: 'All-Rights-Reserved',
    label: 'All Rights Reserved (Personal IP)',
    shortLabel: 'Personal IP · All Rights Reserved',
    url: '',
    redistributionAllowed: false,
    aiTrainingAllowed: false,
    summary: 'Personal intellectual property. Readers and agents may study and cite this entry, but may not redistribute, republish, or train models on it without the author\'s explicit permission.',
  },
  {
    id: 'CC-BY-4.0',
    label: 'CC BY 4.0 (Share with attribution)',
    shortLabel: 'CC BY 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
    redistributionAllowed: true,
    aiTrainingAllowed: false,
    summary: 'Creative Commons Attribution 4.0 International. Free to share and adapt with attribution to the author.',
  },
  {
    id: 'Apache-2.0',
    label: 'Apache-2.0 (Open-source code & configs)',
    shortLabel: 'Apache-2.0',
    url: 'https://www.apache.org/licenses/LICENSE-2.0',
    redistributionAllowed: true,
    aiTrainingAllowed: true,
    summary: 'Apache License 2.0. Free to use, modify, and redistribute code and build configurations with attribution.',
  },
];

const BY_LICENSE = new Map(LICENSE_CATALOG.map(x => [x.id, x]));

export function normalizeLicense(raw, fallback = DEFAULT_MEMBER_LICENSE) {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  if (BY_LICENSE.has(s)) return s;
  const lower = s.toLowerCase();
  if (lower === 'all-rights-reserved' || lower === 'personal-ip' || lower === 'proprietary') return 'All-Rights-Reserved';
  if (lower === 'cc-by-4.0' || lower === 'cc-by') return 'CC-BY-4.0';
  if (lower === 'apache-2.0' || lower === 'apache2') return 'Apache-2.0';
  return null;
}

export function licenseMeta(id) {
  return BY_LICENSE.get(id) || BY_LICENSE.get(DEFAULT_MEMBER_LICENSE);
}

export function ipRightsObject(post) {
  const lic = licenseMeta(post?.license || (post?.source_kind === 'kn' || post?.source_kind === 'guide' ? 'CC-BY-4.0' : DEFAULT_MEMBER_LICENSE));
  const holder = post?.name || 'Author';
  return {
    copyright_holder: holder,
    license: lic.id,
    license_label: lic.shortLabel,
    license_url: lic.url || null,
    attribution_required: true,
    redistribution_allowed: lic.redistributionAllowed,
    ai_training_allowed: lic.aiTrainingAllowed,
    ai_assisted: Boolean(post?.ai_assisted),
    policy: lic.summary,
  };
}

// Blocking patterns: credentials, private keys, and tokens must NEVER leave the machine or be stored in drafts.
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

// Advisory privacy / personal-IP patterns: warn the author before uploading so they can scrub local/proprietary details.
const ADVISORY_LEAK_RULES = [
  ['local_unix_path', /(?<![A-Za-z0-9])\/(?:Users|home)\/[A-Za-z0-9._-]+\/[^\s`"')]+/g, 'Local home directory path (replace with <repo>/ or relative path)'],
  ['local_win_path', /[A-Z]:\\Users\\[A-Za-z0-9._-]+\\[^\s`"')]+/g, 'Local Windows user path (replace with relative path)'],
  ['email_address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, 'Email address (verify you intend to share it)'],
  ['private_ipv4', /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g, 'Internal/private network IP address'],
];

export function scanForSecretsAndLeaks(text) {
  const src = String(text || '');
  const blockers = [];
  const warnings = [];
  for (const [code, re, label] of BLOCKING_SECRET_RULES) {
    re.lastIndex = 0;
    const m = re.exec(src);
    if (m) blockers.push({ code, label });
  }
  for (const [code, re, label] of ADVISORY_LEAK_RULES) {
    re.lastIndex = 0;
    const matches = src.match(re);
    if (matches && matches.length) {
      warnings.push({ code, label, count: matches.length });
    }
  }
  // Advisory check for large raw fenced code blocks (> 80 lines) that may accidentally paste proprietary source.
  const fenced = src.matchAll(/```[^\n]*\n([\s\S]*?)```/g);
  for (const m of fenced) {
    const lines = m[1].split('\n').length;
    if (lines > 80) {
      warnings.push({
        code: 'large_code_block',
        label: `Large fenced code block (${lines} lines) — prefer concise excerpts, counts, and patterns over full proprietary source files`,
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
