// Shared deterministic Rarity & Forge Power engine for BuildGuild · The Chronicle.
// Used identically by the server, SQLite store, and browser UI (zero dependencies).
// Forge Power governs Chronicle card rarity only; Build trial tiers remain strictly evidence-computed.

export const RARITY_TIERS = [
  { key: 'common', label: 'Common', rank: 0, min: 0, next: 'rare', nextLabel: 'Rare', nextMin: 5, weight: 12 },
  { key: 'rare', label: 'Rare', rank: 1, min: 5, next: 'epic', nextLabel: 'Epic', nextMin: 12, weight: 14 },
  { key: 'epic', label: 'Epic', rank: 2, min: 12, next: 'legendary', nextLabel: 'Legendary', nextMin: 25, weight: 18 },
  { key: 'legendary', label: 'Legendary', rank: 3, min: 25, next: 'mythic', nextLabel: 'Mythic', nextMin: 50, weight: 22 },
  { key: 'mythic', label: 'Mythic', rank: 4, min: 50, next: null, nextLabel: null, nextMin: null, weight: 26 },
];

const BY_KEY = new Map(RARITY_TIERS.map(t => [t.key, t]));

export function rarityRank(key) {
  return BY_KEY.get(key)?.rank ?? 0;
}

export function rarityMeta(key) {
  return BY_KEY.get(key) || RARITY_TIERS[0];
}

export function computeForgePower({
  score = 0,
  saves_count = 0,
  replies = 0,
  answers_count = 0,
  refs_count = 0,
  source_kind = 'community',
  accepted_id = null,
  views = 0,
} = {}) {
  const usefulPts = Math.max(0, Number(score) || 0) * 3;
  const savePts = Math.max(0, Number(saves_count) || 0) * 4;
  const replyPts = Math.max(0, Number(replies) || 0) * 2;
  const answerPts = Math.max(0, Number(answers_count) || 0) * 4;
  const isGroundedOrMeasured = (Number(refs_count) || 0) > 0 || source_kind === 'kn' || source_kind === 'guide';
  const groundedPts = isGroundedOrMeasured ? 4 : 0;
  const acceptedPts = accepted_id ? 3 : 0;
  const viewPts = Math.min(8, Math.floor(Math.log2(Math.max(0, Number(views) || 0) + 1)));
  const fp = usefulPts + savePts + replyPts + answerPts + groundedPts + acceptedPts + viewPts;

  let tier = RARITY_TIERS[0];
  for (const t of RARITY_TIERS) {
    if (fp >= t.min) tier = t;
  }

  const span = tier.nextMin !== null ? Math.max(1, tier.nextMin - tier.min) : 1;
  const progressPct = tier.nextMin !== null
    ? Math.max(0, Math.min(100, Math.round(((fp - tier.min) / span) * 100)))
    : 100;

  return {
    forge_power: fp,
    rarity: tier.key,
    rarity_label: tier.label,
    rarity_rank: tier.rank,
    next_rarity: tier.next,
    next_rarity_label: tier.nextLabel,
    next_threshold: tier.nextMin,
    rarity_progress_pct: progressPct,
    to_next: tier.nextMin !== null ? Math.max(0, tier.nextMin - fp) : 0,
    breakdown: {
      useful: usefulPts,
      saves: savePts,
      replies: replyPts,
      answers: answerPts,
      grounded: groundedPts,
      accepted: acceptedPts,
      views: viewPts,
    },
  };
}

/**
 * Weighted random draw without replacement.
 * Balances exciting Epic/Legendary/Mythic reveals with fresh Common/Rare discovery,
 * and boosts posts not yet in the member's Collection.
 */
export function weightedDraw(candidates, count = 1, rng = Math.random) {
  const pool = [...candidates];
  const n = Math.min(Math.max(1, Number(count) || 1), pool.length);
  const picked = [];
  for (let i = 0; i < n; i++) {
    const weights = pool.map(item => {
      const base = rarityMeta(item.rarity).weight;
      const uncollectedBoost = item.collected ? 0.75 : 1.35;
      return base * uncollectedBoost;
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let target = rng() * total;
    let chosen = 0;
    for (let j = 0; j < pool.length; j++) {
      target -= weights[j];
      if (target <= 0) { chosen = j; break; }
    }
    picked.push(pool.splice(chosen, 1)[0]);
  }
  return picked;
}
