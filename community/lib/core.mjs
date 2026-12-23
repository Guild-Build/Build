// Shared by server and browser preview. Zero dependencies.
// Raw HTML and embedded images are never interpreted; only https:// links are allowed.

export const escapeHTML = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function slugify(input = '') {
  const s = String(input ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return s || 'post';
}

export const REF_RE = /^(?:build:[a-z0-9][a-z0-9-]{0,63}|trial:[a-z0-9][a-z0-9-]{0,63}|module:(?:skill|agent|hook|mcp|playbook|tool)\/[a-z0-9][a-z0-9-]{0,63}|season:[a-z0-9][a-z0-9-]{0,63})$/;

export function normalizeRef(value = '') {
  const s = String(value ?? '').trim().toLowerCase();
  return REF_RE.test(s) ? s : null;
}

// Extracts explicit [[build:slug]], [[trial:slug]], [[module:type/slug]], [[season:slug]]
// citations from Markdown prose while ignoring fenced code blocks and inline code spans.
export function extractInlineRefs(source = '') {
  const stripped = String(source ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
  const found = [];
  const seen = new Set();
  for (const m of stripped.matchAll(/\[\[([a-z0-9:\/-]+)\]\]/gi)) {
    const ref = normalizeRef(m[1]);
    if (ref && !seen.has(ref)) {
      seen.add(ref);
      found.push(ref);
      if (found.length >= 10) break;
    }
  }
  return found;
}

function inlineMarkdown(src) {
  // Lift inline code spans first so formatting syntax inside code stays literal.
  const codes = [];
  let out = escapeHTML(src).replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  // Explicit BuildGuild record citations [[build:slug]], [[trial:slug]], [[module:type/slug]], [[season:slug]].
  out = out.replace(/\[\[([a-z0-9:\/-]+)\]\]/gi, (full, raw) => {
    const ref = normalizeRef(raw);
    if (!ref) return full;
    const [kind, target] = ref.split(':');
    const href = kind === 'build'
      ? `https://buildguild.gg/builds/${target}/`
      : kind === 'trial'
        ? `https://buildguild.gg/trials/${target}/`
        : kind === 'module'
          ? `https://buildguild.gg/modules/${target}/`
          : 'https://buildguild.gg/seasons/';
    return `<a class="ref-chip ref-${kind}" href="${href}">${escapeHTML(ref)}</a>`;
  });
  // Restricted links: https:// only, no whitespace/quotes/angle brackets/parentheses.
  out = out.replace(/\[([^\]\n]+)\]\((https:\/\/[^\s<>"'()]+)\)/g, (_, label, url) =>
    `<a href="${url}" rel="nofollow ugc noreferrer">${label}</a>`
  );
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  out = out.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

function renderMarkdownWithMeta(source = '') {
  const lines = String(source ?? '').slice(0, 131072).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const headings = [];
  const usedIds = new Map();
  let i = 0;

  const uniqueId = text => {
    const base = slugify(text);
    const n = usedIds.get(base) || 0;
    usedIds.set(base, n + 1);
    return n === 0 ? base : `${base}-${n + 1}`;
  };

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Fenced code blocks.
    if (line.startsWith('```')) {
      const rawLang = line.slice(3).trim();
      const lang = /^[a-zA-Z0-9_-]{1,32}$/.test(rawLang) ? rawLang.toLowerCase() : '';
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
      if (i < lines.length && lines[i].startsWith('```')) i++;
      const cls = lang ? ` class="language-${lang}"` : '';
      out.push(`<pre><code${cls}>${escapeHTML(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // ATX headings (#..#### mapped to h2..h5 so every page keeps a single h1).
    const h = /^(#{1,4}) +(.+)$/.exec(line);
    if (h) {
      const level = Math.min(5, h[1].length + 1);
      const rawText = h[2].trim();
      const id = uniqueId(rawText);
      headings.push({ level, text: rawText, id });
      out.push(`<h${level} id="${id}">${inlineMarkdown(rawText)}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule.
    if (/^(?:-{3,}|\*{3,})$/.test(line.trim())) {
      out.push('<hr>');
      i++;
      continue;
    }

    // Blockquote.
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i++].replace(/^>\s?/, ''));
      }
      const inner = buf.filter(Boolean).map(l => `<p>${inlineMarkdown(l)}</p>`).join('\n');
      out.push(`<blockquote>${inner}</blockquote>`);
      continue;
    }

    // Pipe table (header + divider row + body rows).
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const splitRow = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      const head = splitRow(lines[i]);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i++]));
      }
      out.push(
        '<div class="table-wrap"><table><thead><tr>' +
        head.map(c => `<th>${inlineMarkdown(c)}</th>`).join('') +
        '</tr></thead><tbody>' +
        bodyRows.map(r => '<tr>' + head.map((_, idx) => `<td>${inlineMarkdown(r[idx] ?? '')}</td>`).join('') + '</tr>').join('') +
        '</tbody></table></div>'
      );
      continue;
    }

    // Unordered or ordered list (single level).
    const ul = /^\s*[-*] +/.test(line);
    const ol = /^\s*\d+[.)] +/.test(line);
    if (ul || ol) {
      const tag = ul ? 'ul' : 'ol';
      const re = ul ? /^\s*[-*] +/ : /^\s*\d+[.)] +/;
      const items = [];
      while (i < lines.length && re.test(lines[i])) {
        items.push(lines[i++].replace(re, ''));
      }
      out.push(`<${tag}>${items.map(item => `<li>${inlineMarkdown(item)}</li>`).join('')}</${tag}>`);
      continue;
    }

    // Paragraph (join contiguous plain lines).
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith('```') &&
      !/^#{1,4} +/.test(lines[i]) &&
      !/^(?:-{3,}|\*{3,})$/.test(lines[i].trim()) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*] +/.test(lines[i]) &&
      !/^\s*\d+[.)] +/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1]))
    ) {
      para.push(lines[i++].trim());
    }
    if (para.length) out.push(`<p>${inlineMarkdown(para.join(' '))}</p>`);
  }

  return { html: out.join('\n'), headings };
}

export function markdown(source = '') {
  return renderMarkdownWithMeta(source).html;
}

export function extractHeadings(source = '') {
  return renderMarkdownWithMeta(source).headings;
}

export function plainText(source = '') {
  return String(source ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]\n]+)\]\((https:\/\/[^\s<>"'()]+)\)/g, '$1')
    .replace(/[#>*_`~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function excerpt(source = '', maxLen = 180) {
  const clean = plainText(source);
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen).replace(/\s+\S*$/, '');
  return (cut || clean.slice(0, maxLen)) + '…';
}

export function readingTime(source = '') {
  const words = plainText(source).split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(1, Math.ceil(words / 220));
  return { words, minutes, label: `${minutes} min read` };
}

export function safeNext(value) {
  if (typeof value !== 'string') return '/blog';
  if (!/^\/blog(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(value)) return '/blog';
  if (/^\/blog\/(?:auth|api|assets|health)(?:\/|$)/.test(value)) return '/blog';
  return value;
}

export function validateConfig(c) {
  const u = new URL(c.origin);
  const backend = c.storageBackend || 'postgres';
  if (!['demo', 'production'].includes(c.mode) || u.origin !== c.origin || u.username || u.password) {
    throw Error('Invalid application origin/mode');
  }
  if (!['postgres', 'sqlite'].includes(backend)) {
    throw Error('Invalid storage backend');
  }
  if (c.mode === 'demo' && (c.nodeEnv === 'production' || u.protocol !== 'http:' || u.hostname !== '127.0.0.1')) {
    throw Error('Demo is loopback development only');
  }
  if (c.mode === 'production') {
    if (u.protocol !== 'https:' || !c.githubClientId || !c.githubClientSecret || !c.sessionSecret || c.sessionSecret.length < 32) {
      throw Error('Production requires HTTPS, GitHub and session secrets');
    }
    if (backend !== 'postgres') {
      throw Error('Production requires PostgreSQL + PostgREST storage backend');
    }
  }
  if (!c.sessionSecret || c.sessionSecret.length < 32) {
    throw Error('Session secret must be at least 32 characters');
  }
  if (backend === 'postgres') {
    if (!c.jwtSecret || c.jwtSecret.length < 32 || !/^http:\/\/(127\.0\.0\.1|api):\d+$/.test(c.api)) {
      throw Error('Invalid internal PostgREST API configuration');
    }
  }
  return { ...c, storageBackend: backend };
}
