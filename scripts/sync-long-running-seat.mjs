// Refresh the installable files from their owning bundles. CI checks the same bytes.
import { readFileSync, writeFileSync } from 'node:fs';

const bundles = new URL('../bundles/', import.meta.url);
const copies = [
  ['lean-start', 'skills/context-budget/SKILL.md'],
  ['measured-delivery', 'skills/handoff-note/SKILL.md'],
  ['lean-start', 'playbooks/lean-start.md'],
];

for (const [owner, path] of copies) {
  const source = new URL(`${owner}/${path}`, bundles);
  const target = new URL(`long-running-seat/${path}`, bundles);
  let text = readFileSync(source, 'utf8');
  if (path.startsWith('playbooks/')) {
    // Ship the instructions. The source's historical measurements stay in Lean Start.
    const start = text.indexOf('## What loads at every start\n');
    const end = text.indexOf('## Rules for a lean session\n');
    if (start < 0 || end <= start) throw Error('Review the sections in the Lean Start playbook before syncing.');
    text = text.slice(0, start) + text.slice(end);
  }
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== text) throw Error(`Refresh ${path} with node scripts/sync-long-running-seat.mjs`);
  } else {
    writeFileSync(target, text);
  }
}
