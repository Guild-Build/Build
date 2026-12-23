// Pure syndication and discovery generators: Atom 1.0, RSS 2.0, JSON Feed 1.1, and XML Sitemap.
// Zero dependencies. All text and HTML fragments are safely XML/JSON escaped.
import { excerpt, markdown, plainText, slugify } from './core.mjs';
import { ipRightsObject } from './ip-guard.mjs';

export function escapeXml(s) {
  return String(s ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function canonicalPath(post) {
  const slug = post.slug || slugify(post.title);
  return `/blog/${post.id}/${slug}`;
}

function isoDate(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date(0).toISOString();
}

function rfc2822Date(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toUTCString() : new Date(0).toUTCString();
}

export function atomFeed(posts, {
  origin,
  title = 'BuildGuild · The Hearth',
  subtitle = 'Measured knowledge notes (KNs), guild guides, field notes, questions, and build discussions.',
  selfPath = '/blog/feed.xml',
} = {}) {
  const latest = posts.length ? isoDate(posts[0].updated || posts[0].created) : new Date().toISOString();
  const entries = posts.map(p => {
    const url = origin + canonicalPath(p);
    const published = isoDate(p.created);
    const updated = isoDate(p.updated || p.created);
    const summary = p.source_digest || excerpt(p.body, 280);
    const html = markdown(p.body);
    const cats = [p.kind, ...(p.tags || [])].map(c => `    <category term="${escapeXml(c)}"/>`).join('\n');
    return `  <entry>
    <id>${escapeXml(url)}</id>
    <title>${escapeXml(p.title)}</title>
    <link href="${escapeXml(url)}" rel="alternate" type="text/html"/>
    <published>${published}</published>
    <updated>${updated}</updated>
    <author><name>${escapeXml(p.name)}</name><uri>${escapeXml(origin + '/blog/member/' + p.author)}</uri></author>
${cats}
    <summary>${escapeXml(summary)}</summary>
    <content type="html">${escapeXml(html)}</content>
  </entry>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${escapeXml(origin + '/blog')}</id>
  <title>${escapeXml(title)}</title>
  <subtitle>${escapeXml(subtitle)}</subtitle>
  <link href="${escapeXml(origin + selfPath)}" rel="self" type="application/atom+xml"/>
  <link href="${escapeXml(origin + '/blog')}" rel="alternate" type="text/html"/>
  <updated>${latest}</updated>
${entries}
</feed>
`;
}

export function rssFeed(posts, {
  origin,
  title = 'BuildGuild · The Hearth',
  description = 'Measured knowledge notes (KNs), guild guides, field notes, questions, and build discussions.',
  selfPath = '/blog/rss.xml',
} = {}) {
  const items = posts.map(p => {
    const url = origin + canonicalPath(p);
    const cats = [p.kind, ...(p.tags || [])].map(c => `      <category>${escapeXml(c)}</category>`).join('\n');
    return `    <item>
      <title>${escapeXml(p.title)}</title>
      <link>${escapeXml(url)}</link>
      <guid isPermaLink="true">${escapeXml(url)}</guid>
      <pubDate>${rfc2822Date(p.created)}</pubDate>
${cats}
      <description>${escapeXml(p.source_digest || excerpt(p.body, 280))}</description>
    </item>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(origin + '/blog')}</link>
    <description>${escapeXml(description)}</description>
    <language>en-CA</language>
    <atom:link href="${escapeXml(origin + selfPath)}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

export function jsonFeed(posts, {
  origin,
  title = 'BuildGuild · The Hearth',
  description = 'Measured knowledge notes (KNs), guild guides, field notes, questions, and build discussions.',
  selfPath = '/blog/feed.json',
} = {}) {
  return {
    version: 'https://jsonfeed.org/version/1.1',
    title,
    home_page_url: origin + '/blog',
    feed_url: origin + selfPath,
    description,
    language: 'en-CA',
    items: posts.map(p => {
      const url = origin + canonicalPath(p);
      return {
        id: url,
        url,
        title: p.title,
        summary: p.source_digest || excerpt(p.body, 280),
        content_html: markdown(p.body),
        content_text: plainText(p.body),
        date_published: isoDate(p.created),
        date_modified: isoDate(p.updated || p.created),
        authors: [{ name: p.name, url: `${origin}/blog/member/${p.author}` }],
        tags: [p.kind, ...(p.tags || [])],
      };
    }),
  };
}

export function sitemapXml(entries, { origin }) {
  const urls = [
    `  <url>\n    <loc>${escapeXml(origin + '/blog')}</loc>\n  </url>`,
    ...entries.map(row => {
      const loc = `${origin}/blog/${row.id}/${row.slug || 'post'}`;
      const lastmod = isoDate(row.updated || row.created).slice(0, 10);
      return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`;
    }),
  ].join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

export function llmsTxt(posts, { origin, catalog = null } = {}) {
  const season = catalog?.activeSeason;
  const lines = [
    '# BuildGuild · The Hearth (Knowledge & Community)',
    '',
    '> Measured knowledge notes (KNs), guild guides, field notes, season notes, questions, and build discussions from BuildGuild.',
    '> Craft oath: votes surface useful notes; Build tiers move only on accepted trial evidence. Failed runs stay in the denominator.',
    '> Personal IP policy: authors retain full copyright. Always inspect each entry\'s `license`, `copyright_holder`, `redistribution_allowed`, and `ai_training_allowed` fields before reusing or redistributing content.',
    '',
    '## Discovery & Agent Endpoints',
    `- Hearth index: ${origin}/blog`,
    `- Per-entry clean Markdown (with IP frontmatter): ${origin}/blog/<id>/<slug>.md`,
    `- Agent Hearth Draw (pull 1 or 3 cards): ${origin}/blog/api/agent/draw?pool=all&count=1`,
    `- Agent search/feed JSON: ${origin}/blog/api/agent/feed?q=<query>`,
    `- Agent post lookup (by ID or KN-XX): ${origin}/blog/api/agent/posts/<id-or-KN-XX>`,
    `- Agent private-draft capture (Bearer bg_pat_..., draft:write only): POST ${origin}/blog/api/agent/drafts`,
    '- Official BuildGuild plugin (capture + apply skills): claude plugin install hearth-companion@buildguild',
    `- Atom 1.0 feed: ${origin}/blog/feed.xml`,
    `- RSS 2.0 feed: ${origin}/blog/rss.xml`,
    `- JSON Feed 1.1: ${origin}/blog/feed.json`,
    `- XML Sitemap: ${origin}/blog/sitemap.xml`,
    `- Read-only BuildGuild catalog JSON: ${origin}/blog/api/catalog`,
    '- Main site: https://buildguild.gg/llms.txt',
  ];
  if (season) {
    lines.push(`- Active season: ${season.name} (${season.start} to ${season.end})`);
  }
  lines.push('', '## Latest entries');
  if (!posts.length) {
    lines.push('- No published entries yet.');
  } else {
    for (const p of posts) {
      const url = origin + canonicalPath(p);
      const mdUrl = url + '.md';
      const date = isoDate(p.created).slice(0, 10);
      const src = p.source_id ? `${p.source_id}${p.source_stage ? ' ' + p.source_stage : ''}, ` : '';
      const rights = ipRightsObject(p);
      const refs = (p.refs || []).length ? ` · cites: ${p.refs.join(', ')}` : '';
      const tags = (p.tags || []).length ? ` · tags: ${p.tags.join(', ')}` : '';
      lines.push(`- [${p.title}](${url}) ([md](${mdUrl}) · ${src}${p.kind}, ${date}, © ${p.name}, ${rights.license}${refs}${tags}): ${p.source_digest || excerpt(p.body, 160)}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function yamlStr(v) {
  return JSON.stringify(String(v ?? ''));
}

export function postToAgentMarkdown(t, { origin, catalog = null } = {}) {
  const p = t.post;
  const url = origin + canonicalPath(p);
  const rights = ipRightsObject(p);
  const resolvedRefs = catalog ? catalog.resolvePostRefs(p) : [];
  const equipCmds = catalog ? catalog.equipCommands(resolvedRefs) : '';

  const fm = [
    '---',
    `id: ${p.id}`,
    ...(p.source_id ? [`source_id: ${yamlStr(p.source_id)}`, `source_kind: ${yamlStr(p.source_kind)}`, ...(p.source_stage ? [`source_stage: ${yamlStr(p.source_stage)}`] : [])] : [`source_kind: ${yamlStr(p.source_kind || 'community')}`]),
    `title: ${yamlStr(p.title)}`,
    `kind: ${yamlStr(p.kind)}`,
    `author: ${yamlStr(p.name)}`,
    `url: ${yamlStr(url)}`,
    `published: ${yamlStr(isoDate(p.created))}`,
    `updated: ${yamlStr(isoDate(p.updated || p.created))}`,
    `version: ${p.version}`,
    `rarity: ${yamlStr(p.rarity || 'common')}`,
    `forge_power: ${Number(p.forge_power) || 0}`,
    `score: ${Number(p.score) || 0}`,
    `views: ${Number(p.views) || 0}`,
    `copyright_holder: ${yamlStr(rights.copyright_holder)}`,
    `license: ${yamlStr(rights.license)}`,
    `redistribution_allowed: ${rights.redistribution_allowed}`,
    `ai_training_allowed: ${rights.ai_training_allowed}`,
    `attribution_required: ${rights.attribution_required}`,
    `ai_assisted: ${rights.ai_assisted}`,
    `tags: [${(p.tags || []).map(yamlStr).join(', ')}]`,
    `refs: [${(p.refs || []).map(yamlStr).join(', ')}]`,
    ...(p.source_digest ? [`digest: ${yamlStr(p.source_digest)}`] : []),
    '---',
  ];

  const sections = [
    fm.join('\n'),
    '',
    `# ${p.title}`,
    '',
    ...(p.source_digest ? [`> ${p.source_digest}`, ''] : []),
    `> **Personal IP & License**: © ${rights.copyright_holder} · \`${rights.license}\` — ${rights.policy}`,
    '',
    p.body.trim(),
  ];

  if (resolvedRefs.length) {
    sections.push('', '## Referenced BuildGuild Records');
    for (const r of resolvedRefs) {
      sections.push(`- \`${r.ref}\` — [${r.name}](${r.url})${r.summary ? `: ${r.summary}` : ''}`);
    }
  }
  if (equipCmds) {
    sections.push('', '## Equip & Verify', '', '```sh', equipCmds, '```');
  }
  if ((t.answers || []).length) {
    sections.push('', '## Answers');
    for (const a of t.answers) {
      const acc = p.accepted_id === a.id ? ' (ACCEPTED)' : '';
      sections.push('', `### ${a.title}${acc} — by ${a.name}`, '', a.body.trim());
    }
  }
  if ((t.comments || []).length) {
    sections.push('', '## Community Replies');
    for (const c of t.comments) {
      sections.push('', `- **${c.name}**: ${c.body.trim().replace(/\n+/g, ' ')}`);
    }
  }
  sections.push('');
  return sections.join('\n');
}

