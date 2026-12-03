// node find.mjs <specFile> <num> '<pattern>' [count]
// Layouts where the pattern's last card fails double dummy and the book's line (from the
// start) makes, fitting the constraints and the play so far; nearest to the book deal first.
import { readFileSync } from 'node:fs';
import { parseDeal, initPlay, applyCard, loadSolver, legalMoves, isComplete, sideOf, ddCardScores } from '/Users/umajalapathy/bridge-engine/index.js';
import { createBridgeMaster, bridgeMasterDefend, parseLine, fittingLayouts, bookLineMakes, layoutFromHands } from '/Users/umajalapathy/bridge-engine/src/adaptive.js';
const [file, num, pattern, count = '400'] = process.argv.slice(2);
const dds = await loadSolver();
const spec = JSON.parse(readFileSync(file)).find(s => s.num === num);
const LHO = { N: 'E', E: 'S', S: 'W', W: 'N' };
const state = initPlay({ hands: parseDeal(spec.md).hands, leader: LHO[spec.declarer], trump: spec.trump, declarer: spec.declarer, contractLevel: spec.level });
const ctx = createBridgeMaster(spec, state);
for (const c of parseLine(spec.start)) applyCard(state, c);
const pat = pattern.split(',').map(x => x.trim()).filter(Boolean);
let card;
for (let i = 0; i < pat.length;) {
  if (sideOf(state.turn) !== sideOf(state.declarer)) { const d = bridgeMasterDefend(dds, ctx, state); console.log(`  ${state.turn} ${d.suit}${d.rank}`); applyCard(state, d); continue; }
  const [seat, c] = pat[i].split(/\s+/);
  if (seat !== state.turn) { console.log(`item ${i + 1}: ${state.turn} is to play`); process.exit(1); }
  const legal = legalMoves(state, state.turn).filter(m => c === '?' || (m.suit === c[0] && (c[1] === '*' || m.rank === c.slice(1).replace('10', 'T'))));
  if (!legal.length) { console.log(`item ${i + 1} not playable`); process.exit(1); }
  const sc = ddCardScores(dds, state, { level: spec.level });
  card = legal.sort((x, y) => (sc.get(y.suit + y.rank) ?? -99) - (sc.get(x.suit + x.rank) ?? -99))[0];
  console.log(`  ${state.turn} ${card.suit}${card.rank}${++i === pat.length ? '   <- the alternative\'s card' : ''}`);
  if (i === pat.length) break;
  applyCard(state, card);
}
const key = card.suit + card.rank, lvl = { level: spec.level };
console.log(`${key} on the book deal: ${(ddCardScores(dds, state, lvl).get(key) ?? 0) < 0 ? 'FAILS (no move needed there)' : 'makes'}`);
const [a, b] = ctx.defenders;
const orig = (seat, layout) => { const h = {}; for (const s of 'SHDC') h[s] = [...state.originalRemaining[seat][s]].filter(r => !state.remaining[seat][s].includes(r)).concat(layout[seat][s]); return h; };
const str = h => 'SHDC'.split('').map(s => s + 'AKQJT98765432'.split('').filter(r => h[s].includes(r)).join('')).join('');
const dist = l => 'SHDC'.split('').reduce((n, s) => n + l[a][s].filter(r => !state.remaining[a][s].includes(r)).length, 0);
const found = [];
for (const layout of fittingLayouts(ctx, state, { count: +count }).sort((x, y) => dist(x) - dist(y))) {
  const w = { ...state, remaining: { ...state.remaining, ...layout } };
  if (!((ddCardScores(dds, w, lvl).get(key) ?? 0) < 0)) continue;
  const hands = { [a]: str(orig(a, layout)), [b]: str(orig(b, layout)) };
  if (!bookLineMakes(dds, ctx, { at: ctx.start }, ctx.start, layoutFromHands(ctx, ctx.start, hands))) continue;
  const split = 'SHDC'.split('').map(s => `${s}${orig(a, layout)[s].length}-${orig(b, layout)[s].length}`).join(' ');
  found.push(`moved ${dist(layout)}  ${split}  ${JSON.stringify(hands)}`);
  if (found.length >= 12) break;
}
console.log(found.length ? found.join('\n') : 'none found in the sample');
