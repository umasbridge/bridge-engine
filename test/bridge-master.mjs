// Bridge Master specs: checks each problem's adaptive-deal spec.
//   1. The book line, played against the book's defence (bridgeMasterDefend) with the adaptive
//      deal on, makes and never moves the cards.
//   2. Each recorded alternative (spec.alternatives: a wrong line the solution names): played
//      from the start (pattern cards: '?' the solver's best, 'H*' the best heart), the
//      defenders as in the app; at its last card the cards must move. Each failsOn layout must
//      fit the constraints and the play so far, the alternative's card must fail there double
//      dummy, and the book's line (from the start) must make there: its bookLine (the
//      solution's branch for that layout), else spec.line.
//
// BM_FILE=<path> (default data/bridge-master/kantar-tybp.json), BM_FILTER=<num>.

import { readFileSync } from 'node:fs';
import { parseDeal, initPlay, applyCard, loadSolver, legalMoves, isComplete, sideOf, ddSuggest, ddCardScores } from '../index.js';
import { createBridgeMaster, bridgeMasterStep, bridgeMasterDefend, parseLine, bookCard, bookPath, fitsConstraints, layoutFromHands, bookLineMakes, parseHand } from '../src/adaptive.js';

const dds = await loadSolver();
const file = process.env.BM_FILE || new URL('../data/bridge-master/kantar-tybp.json', import.meta.url);
const specs = JSON.parse(readFileSync(file));
const LHO = { N: 'E', E: 'S', S: 'W', W: 'N' };

function setup(spec) {
  const state = initPlay({ hands: parseDeal(spec.md).hands, leader: LHO[spec.declarer], trump: spec.trump,
    declarer: spec.declarer, contractLevel: spec.level });
  for (const c of parseLine(spec.start)) {
    if (state.turn !== c.seat || !state.remaining[c.seat][c.suit].includes(c.rank))
      throw new Error(`start: ${c.seat} ${c.suit}${c.rank} not playable`);
    applyCard(state, c);
  }
  return state;
}

const declTricks = state => sideOf(state.declarer) === 'NS' ? state.nsTricks : state.ewTricks;

// The book line: the book's card on its path, then the solver's.
function playBook(spec) {
  const state = setup(spec), ctx = createBridgeMaster(spec, state);
  let moved = null;
  while (!isComplete(state)) {
    let card;
    if (sideOf(state.turn) === sideOf(state.declarer)) {
      card = bookCard(dds, ctx, state) || ddSuggest(dds, state);
      if (bridgeMasterStep(dds, ctx, state, card).swapped && moved === null) moved = state.tricks.length + 1;
    } else card = bridgeMasterDefend(dds, ctx, state);
    applyCard(state, card);
  }
  return { made: declTricks(state) >= spec.level + 6, tricks: declTricks(state), moved, ctx };
}

// Plays an alternative's pattern up to its last card. Returns { state, ctx, card } at the
// last card (not yet played), or { error }.
function playAlternative(spec, alt) {
  const state = setup(spec), ctx = createBridgeMaster(spec, state);
  const pat = alt.line.split(',').map(x => x.trim()).filter(Boolean);
  for (let i = 0; i < pat.length;) {
    if (isComplete(state)) return { error: 'deal over before the pattern ends' };
    if (sideOf(state.turn) !== sideOf(state.declarer)) { applyCard(state, bridgeMasterDefend(dds, ctx, state)); continue; }
    const [seat, c] = pat[i].split(/\s+/);
    if (seat !== state.turn) return { error: `item ${i + 1} (${pat[i]}): ${state.turn} is to play` };
    const legal = legalMoves(state, state.turn).filter(m => c === '?' || (m.suit === c[0] && (c[1] === '*' || m.rank === c.slice(1).replace('10', 'T'))));
    if (!legal.length) return { error: `item ${i + 1} (${pat[i]}) not playable` };
    const sc = ddCardScores(dds, state, { level: spec.level });
    const card = legal.sort((x, y) => (sc.get(y.suit + y.rank) ?? -99) - (sc.get(x.suit + x.rank) ?? -99))[0];
    if (++i === pat.length) return { state, ctx, card };
    if (bridgeMasterStep(dds, ctx, state, card).swapped) return { error: `moved early at item ${i}` };
    applyCard(state, card);
  }
}

let bad = 0;
for (const spec of specs) {
  if (spec.type === 'skip') continue;
  if (process.env.BM_FILTER && spec.num !== process.env.BM_FILTER) continue;
  const book = playBook(spec);
  const onPath = new Set(bookPath(dds, book.ctx).map(c => c.seat + c.suit + c.rank));
  const missing = parseLine(spec.line).filter(c => !onPath.has(c.seat + c.suit + c.rank));
  if (missing.length) console.log(`SHORT ${spec.num} line cards never played on the book path: ${missing.map(c => c.seat + c.suit + c.rank).join(' ')}`);
  const bookOk = book.made && book.moved === null;
  const problems = [];
  const alts = spec.alternatives || [];
  for (const [n, alt] of alts.entries()) {
    const tag = `alt ${n + 1} (${alt.name})`;
    const r = playAlternative(spec, alt);
    if (r.error) { problems.push(`${tag}: ${r.error}`); continue; }
    const key = r.card.suit + r.card.rank;
    const asDealt = ddCardScores(dds, r.state, { level: spec.level }).get(key) ?? 0;
    const fine = [];
    for (const [k, hands] of (alt.failsOn || []).entries()) {
      const why = [];
      for (const seat of r.ctx.defenders)
        if (!fitsConstraints(parseHand(hands[seat] || ''), spec.constraints?.[seat])) why.push(`${seat} breaks the constraints`);
      const layout = layoutFromHands(r.ctx, r.state, hands);
      if (!layout) why.push('doesn\'t fit the cards / the play so far');
      else {
        const w = { ...r.state, remaining: { ...r.state.remaining, ...layout } };
        if (!((ddCardScores(dds, w, { level: spec.level }).get(key) ?? 0) < 0)) why.push(`${key} makes there`);
        const atStart = layoutFromHands(r.ctx, r.ctx.start, hands);
        // The book's play on this layout (the solution's branch for it), else spec.line.
        const bctx = { ...r.ctx, line: hands.bookLine ? parseLine(hands.bookLine) : r.ctx.line };
        if (!bookLineMakes(dds, bctx, { at: r.ctx.start }, r.ctx.start, atStart)) why.push('book line fails there');
      }
      if (why.length) problems.push(`${tag} layout ${k + 1}: ${why.join(', ')}`); else fine.push(k + 1);
    }
    const step = bridgeMasterStep(dds, r.ctx, r.state, r.card);
    const info = asDealt < 0 ? `${key} fails as dealt (no move needed)` : step.swapped ? `moves at ${key}` : `NO MOVE at ${key}`;
    if (asDealt >= 0 && !step.swapped) problems.push(`${tag}: no move`);
    console.log(`      ${tag}: ${info}; layouts ok ${fine.join(',') || 'none'}`);
  }
  if (!bookOk || problems.length) bad++;
  console.log(`${bookOk && !problems.length ? 'ok  ' : 'BAD '} ${spec.num} [${spec.type}] book line ${book.made ? 'makes' : 'FAILS'} (${book.tricks})`
    + (book.moved ? `, deal moved at trick ${book.moved}` : '') + `, ${alts.length} alternative(s)`
    + (problems.length ? '\n      ' + problems.join('\n      ') : ''));
}

if (bad) { console.log(`\n${bad} spec(s) bad`); process.exit(1); }
