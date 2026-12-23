// Pure zero-dependency inline SVG visualizations for BuildGuild · The Chronicle.
// Uses CSS classes and SVG presentation attributes only (zero inline `style=""` attributes)
// so strict `style-src 'self'` CSP passes with zero violations.
import { escapeHTML as e } from './core.mjs';
import { computeForgePower, RARITY_TIERS, rarityMeta } from './rarity.mjs';

export function resolvePostRarity(p) {
  if (p && p.rarity && typeof p.forge_power === 'number') {
    const meta = rarityMeta(p.rarity);
    return {
      forge_power: p.forge_power,
      rarity: meta.key,
      rarity_label: p.rarity_label || meta.label,
      rarity_rank: typeof p.rarity_rank === 'number' ? p.rarity_rank : meta.rank,
      next_rarity: p.next_rarity !== undefined ? p.next_rarity : meta.next,
      next_rarity_label: meta.nextLabel,
      next_threshold: p.next_threshold !== undefined ? p.next_threshold : meta.nextMin,
      rarity_progress_pct: typeof p.rarity_progress_pct === 'number' ? p.rarity_progress_pct : 0,
    };
  }
  return computeForgePower({
    score: p?.score || 0,
    saves_count: p?.saves_count || 0,
    replies: p?.replies || 0,
    answers_count: p?.answers_count || 0,
    refs_count: (p?.refs || []).length,
    source_kind: p?.source_kind || 'community',
    accepted_id: p?.accepted_id || null,
    views: p?.views || 0,
  });
}

export function ascensionBarSvg(post, { compact = false } = {}) {
  const r = resolvePostRarity(post);
  const pct = Math.max(0, Math.min(100, Number(r.rarity_progress_pct) || 0));
  const fillW = r.next_threshold === null ? 120 : (r.forge_power > 0 ? Math.max(6, Math.round((pct / 100) * 120)) : 0);
  const label = r.next_threshold !== null
    ? (compact ? `${r.forge_power}/${r.next_threshold} FP` : `${r.forge_power}/${r.next_threshold} FP → ${r.next_rarity_label}`)
    : (compact ? `${r.forge_power} FP MAX` : `${r.forge_power} FP · Max Tier`);
  const title = r.next_threshold !== null
    ? `${r.rarity_label} · ${r.forge_power} FP (${Math.max(0, r.next_threshold - r.forge_power)} FP to ${r.next_rarity_label})`
    : `${r.rarity_label} · ${r.forge_power} FP (Max Tier)`;

  return `<div class="ascend-meter rar-${e(r.rarity)}${compact ? ' is-compact' : ''}" title="${e(title)}">` +
    `<svg class="viz-ascend" viewBox="0 0 120 5" width="${compact ? 72 : 112}" height="5" aria-hidden="true">` +
    `<rect class="ascend-track" x="0" y="0" width="120" height="5" rx="2"/>` +
    `${fillW > 0 ? `<rect class="ascend-fill" x="0" y="0" width="${fillW}" height="5" rx="2"/>` : ''}` +
    `</svg>` +
    `<span class="ascend-label num">${e(label)}</span>` +
    `</div>`;
}

export function rarityLegendStrip(byRarity = null) {
  const counts = byRarity || {};
  return `<div class="rarity-legend" aria-label="Chronicle rarity tiers">${[...RARITY_TIERS].reverse().map(t => {
    const n = counts[t.key];
    return `<span class="rarity-dot rar-${e(t.key)}" title="${e(t.label)}: ${t.min}${t.nextMin ? '–' + (t.nextMin - 1) : '+'} Forge Power"><span class="rarity-swatch" aria-hidden="true"></span>${e(t.label)}${typeof n === 'number' ? ` <span class="num">${n}</span>` : ''}</span>`;
  }).join('')}</div>`;
}

export function seasonHeatBar(season, now = new Date()) {
  if (!season || !season.start || !season.end) return '';
  const startMs = Date.parse(season.start + 'T00:00:00Z');
  const endMs = Date.parse(season.end + 'T23:59:59Z');
  const nowMs = now.getTime();
  const total = Math.max(1, endMs - startMs);
  const ratio = Math.max(0, Math.min(1, (nowMs - startMs) / total));
  const segments = 13;
  const lit = Math.max(1, Math.min(segments, Math.round(ratio * segments)));
  const daysLeft = Math.ceil((endMs - nowMs) / 86400000);
  const statusLabel = daysLeft > 1 ? `${daysLeft}d left` : daysLeft === 1 ? '1d left' : daysLeft === 0 ? 'Closes today' : 'Closed';

  const rects = [];
  for (let i = 0; i < segments; i++) {
    const x = i * 16;
    const cls = i < lit ? (i >= lit - 2 ? 'seg-hot' : 'seg-lit') : 'seg-dim';
    rects.push(`<rect class="heat-seg ${cls} s${i}" x="${x}" y="1" width="12" height="8" rx="1"/>`);
  }

  return `<a class="season-bar" href="https://buildguild.gg/seasons/" title="${e(season.name)} (${e(season.start)} to ${e(season.end)})">` +
    `<span class="season-name">${e(season.name)}</span>` +
    `<svg class="viz-season" viewBox="0 0 204 10" width="136" height="8" aria-hidden="true">${rects.join('')}</svg>` +
    `<span class="season-left num">${e(statusLabel)}</span>` +
    `</a>`;
}

export function telemetryStrip(stats, { activeCited = false } = {}) {
  const s = stats || { total: 0, kn: 0, guides: 0, community_notes: 0, season_notes: 0, field_notes: 0, questions: 0, discussions: 0, grounded: 0 };
  const total = Math.max(0, Number(s.total) || 0);
  const grounded = Math.max(0, Number(s.grounded) || 0);
  const pct = total ? Math.round((grounded / total) * 100) : 0;
  const notesCount = s.community_notes !== undefined
    ? Number(s.community_notes) || 0
    : (Number(s.season_notes) || 0) + (Number(s.field_notes) || 0);

  // Hearth composition horizontal bar (width 320).
  const slices = [
    ['kn', Number(s.kn) || 0, 'Knowledge (KN)'],
    ['guide', Number(s.guides) || 0, 'Guild Guides'],
    ['field', notesCount, 'Field & Season Notes'],
    ['assay', Number(s.questions) || 0, 'Assays & Q&A'],
    ['hall', Number(s.discussions) || 0, 'Discussions'],
  ].filter(([, n]) => n > 0);

  let cursor = 0;
  const barWidth = 320;
  const gap = slices.length > 1 ? 3 : 0;
  const usable = barWidth - gap * Math.max(0, slices.length - 1);
  const bars = slices.map(([lane, n], idx) => {
    const w = idx === slices.length - 1
      ? Math.max(6, barWidth - cursor)
      : Math.max(6, Math.round((n / Math.max(1, total)) * usable));
    const rect = `<rect class="mix-seg fill-${lane} s${idx}" x="${cursor}" y="0" width="${w}" height="8"/>`;
    cursor += w + gap;
    return rect;
  });

  // Circular grounded ratio ring (r = 15, circumference = 94.25).
  const circ = 94.25;
  const offset = Number((circ * (1 - pct / 100)).toFixed(2));
  const toggleHref = activeCited ? '/blog' : '/blog?cited=1';

  return `<section class="telemetry-strip" aria-label="Hearth telemetry">` +
    `<div class="telemetry-mix">` +
    `<div class="telemetry-label"><span class="eyebrow">Hearth pulse</span><span class="num muted">${total} ${total === 1 ? 'card' : 'cards'}</span></div>` +
    `<svg class="viz-mix" viewBox="0 0 320 8" preserveAspectRatio="none" aria-hidden="true">${bars.length ? bars.join('') : '<rect class="seg-dim" x="0" y="0" width="320" height="8"/>'}</svg>` +
    `</div>` +
    `<a class="grounded-meter${activeCited ? ' is-active' : ''}" href="${toggleHref}" title="${activeCited ? 'Show all entries' : 'Filter to measured KNs, guides & record-grounded entries'}">` +
    `<svg class="viz-gauge" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">` +
    `<circle class="gauge-track" cx="20" cy="20" r="15" fill="none" stroke-width="4"/>` +
    `<circle class="gauge-fill" cx="20" cy="20" r="15" fill="none" stroke-width="4" stroke-dasharray="${circ}" stroke-dashoffset="${offset}" transform="rotate(-90 20 20)"/>` +
    `<text class="gauge-text" x="20" y="23" text-anchor="middle">${pct}%</text>` +
    `</svg>` +
    `<div><strong class="num">${grounded}/${total} Grounded</strong><span>${activeCited ? 'Showing measured & cited · clear' : 'KNs, guides & record-cited'}</span></div>` +
    `</a>` +
    `</section>`;
}

export function recordFlowSvg(resolvedRefs) {
  if (!resolvedRefs || !resolvedRefs.length) return '';
  // Order along BuildGuild's natural craft pipeline: module -> build -> trial -> season.
  const order = { module: 0, build: 1, trial: 2, season: 3 };
  const ordered = [...resolvedRefs]
    .sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9))
    .slice(0, 5);

  const nodeW = 148;
  const gap = 36;
  const padX = 12;
  const width = padX * 2 + ordered.length * nodeW + Math.max(0, ordered.length - 1) * gap;
  const height = 66;

  const edges = [];
  const nodes = [];
  ordered.forEach((rec, i) => {
    const x = padX + i * (nodeW + gap);
    if (i > 0) {
      const x1 = x - gap + 2;
      const x2 = x - 4;
      edges.push(`<line class="flow-edge" x1="${x1}" y1="33" x2="${x2}" y2="33" stroke-width="2" stroke-dasharray="5 4"/>`);
      edges.push(`<polygon class="flow-arrow" points="${x2 + 2},33 ${x2 - 5},29 ${x2 - 5},37"/>`);
    }
    const shortName = rec.name.length > 18 ? rec.name.slice(0, 17) + '…' : rec.name;
    nodes.push(
      `<g class="flow-node flow-${e(rec.type)} s${i}">` +
      `<rect class="flow-box" x="${x}" y="8" width="${nodeW}" height="50"/>` +
      `<rect class="flow-bar" x="${x}" y="8" width="${nodeW}" height="3"/>` +
      `<text class="flow-kind" x="${x + 10}" y="26">${e(rec.type.toUpperCase())}</text>` +
      `<text class="flow-name" x="${x + 10}" y="45">${e(shortName)}</text>` +
      `</g>`
    );
  });

  return `<div class="flow-wrap" aria-label="BuildGuild record linkage">` +
    `<svg class="viz-flow" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Linked BuildGuild records flow: ${e(ordered.map(r => r.ref).join(' to '))}">` +
    edges.join('') + nodes.join('') +
    `</svg></div>`;
}
