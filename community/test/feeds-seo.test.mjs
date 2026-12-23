import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atomFeed, jsonFeed, rssFeed, sitemapXml } from '../lib/feeds.mjs';
import { page, threadHTML, threadJsonLd } from '../lib/views.mjs';

const sampleArticle = {
  id: 1,
  kind: 'article',
  title: 'Safe <Tags> & "Quotes" in Builds',
  slug: 'safe-tags-quotes-in-builds',
  body: '## First section\nIntro paragraph.\n\n## Second section\nMore **details** & `code`.',
  author: 900003,
  name: 'Ellis & Co',
  tags: ['building', 'field-notes'],
  created: '2026-12-01T10:00:00.000Z',
  updated: '2026-12-02T12:00:00.000Z',
  score: 5,
  replies: 2,
  version: 1,
};

test('Atom 1.0, RSS 2.0, JSON Feed 1.1, and XML Sitemap generate valid escaped outputs', () => {
  const origin = 'https://buildguild.gg';

  const atom = atomFeed([sampleArticle], { origin });
  assert(atom.startsWith('<?xml version="1.0" encoding="utf-8"?>'));
  assert(atom.includes('<feed xmlns="http://www.w3.org/2005/Atom">'));
  assert(atom.includes('<id>https://buildguild.gg/blog/1/safe-tags-quotes-in-builds</id>'));
  assert(atom.includes('Safe &lt;Tags&gt; &amp; &quot;Quotes&quot; in Builds'));
  assert(atom.includes('<category term="field-notes"/>'));
  assert(atom.includes('<content type="html">'));

  const rss = rssFeed([sampleArticle], { origin });
  assert(rss.includes('<rss version="2.0"'));
  assert(rss.includes('<guid isPermaLink="true">https://buildguild.gg/blog/1/safe-tags-quotes-in-builds</guid>'));
  assert(rss.includes('<category>building</category>'));

  const jf = jsonFeed([sampleArticle], { origin });
  assert.equal(jf.version, 'https://jsonfeed.org/version/1.1');
  assert.equal(jf.items.length, 1);
  assert.equal(jf.items[0].url, 'https://buildguild.gg/blog/1/safe-tags-quotes-in-builds');
  assert(jf.items[0].content_html.includes('<h3 id="first-section">First section</h3>'));
  assert.deepEqual(jf.items[0].tags, ['article', 'building', 'field-notes']);

  const sm = sitemapXml([{ id: 1, slug: 'safe-tags-quotes-in-builds', updated: '2026-12-02T12:00:00.000Z' }], { origin });
  assert(sm.includes('<loc>https://buildguild.gg/blog</loc>'));
  assert(sm.includes('<loc>https://buildguild.gg/blog/1/safe-tags-quotes-in-builds</loc>'));
  assert(sm.includes('<lastmod>2026-12-02</lastmod>'));
});

test('Article page renders Table of Contents, OpenGraph, alternate feeds, and escaped JSON-LD', () => {
  const t = { post: sampleArticle, answers: [], comments: [] };
  const html = threadHTML(t, null);
  assert(html.includes('class="toc"'), 'Article with >= 2 headings gets a Table of Contents');
  assert(html.includes('href="#first-section"'));
  assert(html.includes('href="#second-section"'));

  const ld = threadJsonLd(t, 'https://buildguild.gg');
  assert.equal(ld['@type'], 'BlogPosting');
  assert.equal(ld.url, 'https://buildguild.gg/blog/1/safe-tags-quotes-in-builds');

  const full = page(sampleArticle.title, html, 'production', {
    origin: 'https://buildguild.gg',
    path: '/blog/1/safe-tags-quotes-in-builds',
    ogType: 'article',
    publishedTime: sampleArticle.created,
    tags: sampleArticle.tags,
    jsonld: [ld],
  });
  assert(full.includes('<link rel="canonical" href="https://buildguild.gg/blog/1/safe-tags-quotes-in-builds">'));
  assert(full.includes('<meta property="og:type" content="article">'));
  assert(full.includes('<link rel="alternate" type="application/atom+xml"'));
  assert(full.includes('<link rel="alternate" type="application/rss+xml"'));
  assert(full.includes('<link rel="alternate" type="application/feed+json"'));
  assert(!full.includes('</script><script>'), 'JSON-LD escapes < cleanly');
});

test('Question thread builds QAPage JSON-LD with acceptedAnswer when present', () => {
  const q = { ...sampleArticle, id: 2, kind: 'question', accepted_id: 4, slug: 'how-to-hook' };
  const a = { ...sampleArticle, id: 4, kind: 'answer', parent_id: 2, slug: 'scope-paths' };
  const ld = threadJsonLd({ post: q, answers: [a], comments: [] }, 'https://buildguild.gg');
  assert.equal(ld['@type'], 'QAPage');
  assert.equal(ld.mainEntity['@type'], 'Question');
  assert.equal(ld.mainEntity.acceptedAnswer['@type'], 'Answer');
  assert.equal(ld.mainEntity.acceptedAnswer.url, 'https://buildguild.gg/blog/4/scope-paths');
});
