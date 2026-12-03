// Bridge Master specs: checks each problem's adaptive-deal spec.
//   1. The book line, played against the book's defence (bridgeMasterDefend) with the adaptive
//      deal on, makes and never moves the cards.
//   2. Each alternative to a book card (at the book's decisions) is reported as
//      punished (the deal turns against it) or not. Declarer then plays double
//      dummy, so a punished alternative must fail even against perfect play.
//
// 3. With bookMakes (where the book's line makes): info on set layouts where a
//    book card fails double dummy (the engine skips those).
//
// BM_FILE=<path> (default data/bridge-master/kantar-tybp.json), BM_FILTER=<num>,
// BM_DEVIATIONS=0 skips part 2, BM_VERBOSE=1.

import { readFileSync } from 'node:fs';
import { parseDeal, initPlay, applyCard, loadSolver, legalMoves, isComplete, sideOf, ddSuggest, ddCardScores } from '../index.js';
import { createBridgeMaster, bridgeMasterStep, bridgeMasterDefend, parseLine, fittingLayouts, ddDefenderCard, bookCard, bookPath, fitsConstraints, inBookSet } from '../src/adaptive.js';
const handStr = h => ['S', 'H', 'D', 'C'].map(s => s + h[s].join('')).join('');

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
    } else card = bridgeMasterDefend(dds, ctx, state);
    applyCard(state, card);
  }
  return { made: declTricks(state) >= spec.level + 6, swapAt, tricks: declTricks(state) };
}

// Declarer: the book's card while on the book's path; after it, like a
// careful player, the double-dummy best card that fails in the fewest fitting
// layouts (where some card still makes).
function bookChooser(ctx) {
  return state => {
    const book = bookCard(dds, ctx, state);
    if (book) return book;
    const scores = ddCardScores(dds, state, { level: state.contractLevel });
    const top = Math.max(...scores.values());
    const cands = [...scores.keys()].filter(k => scores.get(k) === top);
    if (cands.length === 1 || (ctx.spec.type !== 'guaranteed' && !ctx.spec.bookMakes)) return ddSuggest(dds, state);
    // Guaranteed: over the fitting layouts where some card makes; with bookMakes,
    // over those where the book's line makes (as the user is judged there).
    const fails = new Map(cands.map(k => [k, 0]));
    for (const layout of fittingLayouts(ctx, state)) {
      if (ctx.spec.bookMakes && !inBookSet(ctx, state, layout)) continue;
      const sc = ddCardScores(dds, { ...state, remaining: { ...state.remaining, ...layout } }, { level: state.contractLevel });
      if (![...sc.values()].some(v => v >= 0)) continue;
      for (const k of cands) if ((sc.get(k) ?? 0) < 0) fails.set(k, fails.get(k) + 1);
    }
    const k = cands.sort((x, y) => fails.get(x) - fails.get(y))[0];
    return { suit: k[0], rank: k[1] };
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
  const onPath = new Set(bookPath(dds, ctx).map(c => c.seat + c.suit + c.rank));
  const missing = parseLine(spec.line).filter(c => !onPath.has(c.seat + c.suit + c.rank));
  if (missing.length) console.log(`SHORT ${spec.num} line cards never played on the book path: ${missing.map(c => c.seat + c.suit + c.rank).join(" ")}`);
  if (!bookOk) bad++;
  console.log(`${bookOk ? 'ok  ' : 'BAD '} ${spec.num} [${spec.type}] book line ${book.made ? 'makes' : 'FAILS'} (${book.tricks})`
    + (book.swapAt ? `, deal moved at trick ${book.swapAt}` : ''));
  // Guaranteed: each book card must make in every fitting layout where some
  // card makes (else the line isn't sure, or a constraint is missing).
  if (spec.type === 'guaranteed') {
    const st = setup(spec), cx = createBridgeMaster(spec, st);
    const gaps = [];
    while (!isComplete(st)) {
      let card;
      if (sideOf(st.turn) === sideOf(st.declarer)) {
        card = bookCard(dds, cx, st);
        if (!card) break; // the book's path ends
        let n = 0;
        for (const layout of fittingLayouts(cx, st)) {
          const w = { ...st, remaining: { ...st.remaining, ...layout } };
          const sc = ddCardScores(dds, w, { level: spec.level });
          if ((sc.get(card.suit + card.rank) ?? 0) < 0 && [...sc.values()].some(v => v >= 0)) n++;
        }
        if (n) gaps.push(`${st.turn}${card.suit}${card.rank}@${st.tricks.length + 1}:${n}`);
      } else card = bridgeMasterDefend(dds, cx, st);
      applyCard(st, card);
    }
    if (gaps.length) console.log(`GAP  ${spec.num} book card fails in fitting layouts where another card makes: ${gaps.join(' ')}`);
  }
  // bookMakes: the book deal (when the line makes there) lies in the set, and in
  // fitting layouts inside the set every book card on the path makes double
  // dummy (else the set is too wide, or the line is wrong).
  if (spec.bookMakes) {
    const st = setup(spec), cx = createBridgeMaster(spec, st);
    const out = [];
    const inSet = (state, layout) => {
      const orig = {};
      for (const seat of cx.defenders) { orig[seat] = {}; for (const su of ['S', 'H', 'D', 'C']) orig[seat][su] = [...state.originalRemaining[seat][su]].filter(r => !state.remaining[seat][su].includes(r)).concat(layout[seat][su]); }
      return spec.bookMakes.some(alt => cx.defenders.every(seat => fitsConstraints(orig[seat], alt[seat])));
    };
    if (book.made && !inSet(st, { [cx.defenders[0]]: st.remaining[cx.defenders[0]], [cx.defenders[1]]: st.remaining[cx.defenders[1]] })) out.push('book deal not in the set');
    let n = 0, total = 0;
    while (!isComplete(st)) {
      let card;
      if (sideOf(st.turn) === sideOf(st.declarer)) {
        card = bookCard(dds, cx, st);
        if (!card) break;
        const bad = [];
        for (const layout of fittingLayouts(cx, st)) {
          if (!inSet(st, layout)) continue;
          total++;
          const sc = ddCardScores(dds, { ...st, remaining: { ...st.remaining, ...layout } }, { level: spec.level });
          if ((sc.get(card.suit + card.rank) ?? 0) < 0) { n++; bad.push(layout); }
        }
        if (bad.length) out.push(`${st.turn}${card.suit}${card.rank}@${st.tricks.length + 1} fails in ${bad.length}, e.g. W ${handStr(bad[0][cx.defenders.includes('W') ? 'W' : 'N'])}`);
      } else card = bridgeMasterDefend(dds, cx, st);
      applyCard(st, card);
    }
    // Info: the engine skips such layouts (the book's own card fails there), so
    // these show where the solution's conditions are wider than double dummy.
    console.log(`set  ${spec.num} bookMakes: ${out.length ? 'book card fails double dummy (skipped) in: ' + out.join('; ') : 'book cards make in all ' + total + ' set layouts checked'}`);
  }
  if (process.env.BM_DEVIATIONS === '0') continue;

  // 2. Alternatives at each book decision (the declarer-side cards on the book's path).
  const out = [];
  const path = bookPath(dds, createBridgeMaster(spec, setup(spec)));
  for (let j = 0; j < path.length; j++) {
    if (sideOf(path[j].seat) !== sideOf(spec.declarer)) continue;
    state = setup(spec);
    for (const c of path.slice(0, j)) applyCard(state, c);
    const scores = ddCardScores(dds, state, { level: spec.level });
    const book = path[j], bookKey = book.suit + book.rank;
    const seen = new Set();
    for (const alt of legalMoves(state, state.turn)) {
      const key = alt.suit + alt.rank;
      if (key === bookKey) continue;
      // Skip cards touching the book card (same suit, no gap in the remaining cards).
      if (alt.suit === book.suit && equalCards(state, alt, book)) continue;
      const group = alt.suit + ':' + scores.get(key);
      if (seen.has(group)) continue;
      seen.add(group);
      const s2 = structuredClone(state), c2 = createBridgeMaster(spec, setup(spec));
      const r = playOut(spec, s2, c2, st => st.playHistory.length === state.playHistory.length ? alt : ddSuggest(dds, st));
      out.push(`${book.seat}${key}${r.made ? '+' : '-'}`);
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
