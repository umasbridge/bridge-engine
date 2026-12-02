// Bridge Master specs: checks each problem's adaptive-deal spec.
//   1. The book line, played against double-dummy defence with the adaptive
//      deal on, makes and never moves the cards.
//   2. Each alternative to a book card (at the book's decisions) is reported as
//      punished (the deal turns against it) or not. Declarer then plays double
//      dummy, so a punished alternative must fail even against perfect play.
//
// BM_FILE=<path> (default data/bridge-master/kantar-tybp.json), BM_FILTER=<num>,
// BM_DEVIATIONS=0 skips part 2, BM_VERBOSE=1.

import { readFileSync } from 'node:fs';
import { parseDeal, initPlay, applyCard, loadSolver, legalMoves, isComplete, sideOf, ddSuggest, ddCardScores } from '../index.js';
import { createBridgeMaster, bridgeMasterStep, parseLine, fittingLayouts } from '../src/adaptive.js';

const dds = await loadSolver();
const file = process.env.BM_FILE || new URL('../data/bridge-master/kantar-tybp.json', import.meta.url);
const specs = JSON.parse(readFileSync(file));
const LHO = { N: 'E', E: 'S', S: 'W', W: 'N' };
const verbose = !!process.env.BM_VERBOSE;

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

// Plays to the end. Declarer: `choose` (book line, else double dummy);
// defenders: double dummy. Returns { made, swapped, trick }.
function playOut(spec, state, ctx, choose) {
  let swapAt = null;
  while (!isComplete(state)) {
    let card;
    if (sideOf(state.turn) === sideOf(state.declarer)) {
      card = choose(state);
      const r = bridgeMasterStep(dds, ctx, state, card);
      if (r.swapped && swapAt === null) swapAt = state.tricks.length + 1;
    } else card = ddSuggest(dds, state);
    applyCard(state, card);
  }
  return { made: declTricks(state) >= spec.level + 6, swapAt, tricks: declTricks(state) };
}

function bookChooser(ctx) {
  return state => {
    const played = new Set(state.playHistory.map(p => p.seat + p.suit + p.rank));
    const next = ctx.line.find(c => !played.has(c.seat + c.suit + c.rank));
    if (next && next.seat === state.turn
        && legalMoves(state, state.turn).some(c => c.suit === next.suit && c.rank === next.rank)) return next;
    return ddSuggest(dds, state);
  };
}

let bad = 0;
for (const spec of specs) {
  if (spec.type === 'skip') continue;
  if (process.env.BM_FILTER && spec.num !== process.env.BM_FILTER) continue;
  const t0 = Date.now();
  {
    const startCards = new Set(parseLine(spec.start).map(c => c.seat + c.suit + c.rank));
    const dup = parseLine(spec.line).filter(c => startCards.has(c.seat + c.suit + c.rank));
    if (dup.length) console.log(`WARN ${spec.num} line cards already played in start: ${dup.map(c => c.seat + ' ' + c.suit + c.rank).join(', ')}`);
  }
  // 1. The book line.
  let state = setup(spec), ctx = createBridgeMaster(spec, state);
  const book = playOut(spec, state, ctx, bookChooser(ctx));
  const bookOk = book.made && book.swapAt === null;
  if (!bookOk) bad++;
  console.log(`${bookOk ? 'ok  ' : 'BAD '} ${spec.num} [${spec.type}] book line ${book.made ? 'makes' : 'FAILS'} (${book.tricks})`
    + (book.swapAt ? `, deal moved at trick ${book.swapAt}` : ''));
  // Guaranteed: each book card must make in every fitting layout where some
  // card makes (else the line isn't sure, or a constraint is missing).
  if (spec.type === 'guaranteed') {
    const st = setup(spec), cx = createBridgeMaster(spec, st), choose = bookChooser(cx);
    const gaps = [];
    while (!isComplete(st)) {
      let card;
      if (sideOf(st.turn) === sideOf(st.declarer)) {
        const played = new Set(st.playHistory.map(p => p.seat + p.suit + p.rank));
        const next = cx.line.find(c => !played.has(c.seat + c.suit + c.rank));
        card = choose(st);
        if (!next || next.seat + next.suit + next.rank !== st.turn + card.suit + card.rank) break; // line exhausted
        let n = 0;
        for (const layout of fittingLayouts(cx, st)) {
          const w = { ...st, remaining: { ...st.remaining, ...layout } };
          const sc = ddCardScores(dds, w, { level: spec.level });
          if ((sc.get(card.suit + card.rank) ?? 0) < 0 && [...sc.values()].some(v => v >= 0)) n++;
        }
        if (n) gaps.push(`${st.turn}${card.suit}${card.rank}@${st.tricks.length + 1}:${n}`);
      } else card = ddSuggest(dds, st);
      applyCard(st, card);
    }
    if (gaps.length) console.log(`GAP  ${spec.num} book card fails in fitting layouts where another card makes: ${gaps.join(' ')}`);
  }
  if (process.env.BM_DEVIATIONS === '0') continue;

  // 2. Alternatives at each book decision.
  const out = [];
  const line = parseLine(spec.line);
  for (let i = 0; i < line.length; i++) {
    state = setup(spec); ctx = createBridgeMaster(spec, state);
    const choose = bookChooser(ctx);
    // Replay the book line up to decision i (defenders double dummy).
    let ok = true;
    while (!isComplete(state)) {
      const played = new Set(state.playHistory.map(p => p.seat + p.suit + p.rank));
      const next = ctx.line.find(c => !played.has(c.seat + c.suit + c.rank));
      if (next === ctx.line[i] && state.turn === next.seat) break;
      const card = sideOf(state.turn) === sideOf(state.declarer) ? choose(state) : ddSuggest(dds, state);
      applyCard(state, card);
    }
    if (isComplete(state) || state.turn !== line[i].seat) { ok = false; }
    if (!ok) continue;
    // Alternatives: one card per DD-equivalent group on the actual deal.
    const scores = ddCardScores(dds, state, { level: spec.level });
    const bookKey = line[i].suit + line[i].rank;
    const seen = new Set();
    for (const alt of legalMoves(state, state.turn)) {
      const key = alt.suit + alt.rank;
      if (key === bookKey) continue;
      const group = alt.suit + ':' + scores.get(key);
      // Skip cards touching the book card (same suit, no gap in the remaining cards).
      if (alt.suit === line[i].suit && equalCards(state, alt, line[i])) continue;
      if (seen.has(group)) continue;
      seen.add(group);
      const s2 = structuredClone(state), c2 = createBridgeMaster(spec, s2);
      const r = playOut(spec, s2, c2, st => st.playHistory.length === state.playHistory.length ? alt : ddSuggest(dds, st));
      out.push(`${line[i].seat}${key}${r.made ? '+' : '-'}`);
    }
  }
  console.log(`      deviations (- punished, + survives): ${out.join(' ')}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`);
}

function equalCards(state, a, b) {
  const RV = { A: 14, K: 13, Q: 12, J: 11, T: 10, 9: 9, 8: 8, 7: 7, 6: 6, 5: 5, 4: 4, 3: 3, 2: 2 };
  const lo = Math.min(RV[a.rank], RV[b.rank]), hi = Math.max(RV[a.rank], RV[b.rank]);
  const mine = state.remaining[state.turn][a.suit].map(r => RV[r]);
  // Every outstanding card between them is in this hand.
  const all = ['N', 'E', 'S', 'W'].flatMap(s => state.remaining[s][a.suit].map(r => ({ s, v: RV[r] })));
  return all.filter(x => x.v > lo && x.v < hi).every(x => x.s === state.turn) && mine.includes(lo) && mine.includes(hi);
}

if (bad) { console.log(`\n${bad} spec(s) bad`); process.exit(1); }
