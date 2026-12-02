// adaptive.js — "Bridge Master" deals: the defenders' hidden cards adjust to
// the declarer's play so that only the right line succeeds.
//
// A problem spec (from the book's solution) says:
//   type         'guaranteed'  the book line makes against every layout that
//                              fits the constraints (where any line can): a
//                              card that fails in a fitting layout where the
//                              book's card makes is wrong; off the book line,
//                              one that fails where some card still makes.
//                'percentage'  the book line is the best-odds line: if it fails
//                              on the book deal, so be it; a declarer card that
//                              differs from the book's card is wrong when some
//                              fitting layout beats it but not the book's card.
//   line         the book's declarer-side cards in order: 'S D5, N DA, S H2, …'
//   constraints  what the auction, lead and solution show about the defenders'
//                original hands: { W: { hcp: [min, max], S: [min, max], …,
//                has: ['SK'], lacks: ['HA'] }, E: { … } }
//   testLayouts  layouts the solution discusses (the ones that beat the wrong
//                lines), as the defenders' original hands: [{ W: 'SKQ..H..', E: … }]
//
// Before each declarer-side card, bridgeMasterStep() looks at layouts that fit
// the constraints and every card played so far. When the card is wrong it moves
// the defenders' unplayed cards to the fitting layout nearest the current one
// in which the card fails double dummy; the defenders then play double dummy.

import { SUITS, RANK_VAL, sideOf, partnerOf, legalMoves, cardsInHand } from './game.js';
import { ddCardScores, ddSuggest } from './dd.js';

const HCP = { A: 4, K: 3, Q: 2, J: 1 };
const RANKS = 'AKQJT98765432';

function parseLine(line) {
  return (line || '').split(',').map(s => s.trim()).filter(Boolean).map(mv => {
    const [seat, card] = mv.split(/\s+/);
    return { seat, suit: card[0], rank: card[1] };
  });
}

// 'SKQ5HQJ42DAJ6CAT8' → { S: ['K','Q','5'], … }
function parseHand(text) {
  const hand = { S: [], H: [], D: [], C: [] };
  let suit = null;
  for (const ch of text.replace(/10/g, 'T').toUpperCase()) {
    if ('SHDC'.includes(ch)) suit = ch;
    else if (suit && RANKS.includes(ch)) hand[suit].push(ch);
  }
  return hand;
}

function defendersOf(declarer) {
  return [{ N: 'E', E: 'S', S: 'W', W: 'N' }[declarer], { N: 'W', E: 'N', S: 'E', W: 'S' }[declarer]];
}

function createBridgeMaster(spec, state) {
  return {
    spec,
    defenders: defendersOf(state.declarer),
    line: parseLine(spec.line),
    swapped: false,
    log: [],
  };
}

// Cards each defender has played, and suits each has shown out of.
function defenderHistory(state, seat) {
  const played = { S: [], H: [], D: [], C: [] };
  const voids = new Set();
  for (const p of state.playHistory || []) {
    if (p.seat !== seat) continue;
    played[p.suit].push(p.rank);
    if (p.isDiscard) {
      const led = (state.playHistory.find(q => q.trickIndex === p.trickIndex && q.position === 0) || {}).suit;
      if (led) voids.add(led);
    }
  }
  // The current trick's lead also counts (playHistory has it).
  return { played, voids };
}

function fitsConstraints(original, c) {
  if (!c) return true;
  let hcp = 0;
  for (const suit of SUITS) {
    for (const rank of original[suit]) hcp += HCP[rank] || 0;
    const range = c[suit];
    if (range && (original[suit].length < range[0] || original[suit].length > range[1])) return false;
  }
  if (c.hcp && (hcp < c.hcp[0] || hcp > c.hcp[1])) return false;
  for (const card of c.has || []) if (!original[card[0]].includes(card[1])) return false;
  for (const card of c.lacks || []) if (original[card[0]].includes(card[1])) return false;
  return true;
}

function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const layoutKey = (layout, seat) => SUITS.map(s => layout[seat][s].slice().sort().join('')).join('.');

// Layouts of the defenders' unplayed cards that fit the play so far and the
// constraints. Each layout: { [seat]: { S: [...], … } } (remaining cards).
// Sampling is biased toward uneven splits (a random suit gets a random split)
// so the rare bad breaks a guaranteed line must handle are always present.
function fittingLayouts(ctx, state, { count = 60, seed = 1 } = {}) {
  const [a, b] = ctx.defenders;
  const hist = { [a]: defenderHistory(state, a), [b]: defenderHistory(state, b) };
  const need = { [a]: cardsInHand(state, a).length, [b]: cardsInHand(state, b).length };
  const unseen = SUITS.flatMap(s => [...state.remaining[a][s], ...state.remaining[b][s]].map(r => ({ suit: s, rank: r })));
  const rand = mulberry32(seed);
  const out = new Map();

  const accept = layout => {
    for (const seat of [a, b]) {
      for (const s of hist[seat].voids) if (layout[seat][s].length) return;
      const original = {};
      for (const s of SUITS) original[s] = [...hist[seat].played[s], ...layout[seat][s]];
      if (!fitsConstraints(original, ctx.spec.constraints?.[seat])) return;
    }
    const key = layoutKey(layout, a);
    if (!out.has(key)) out.set(key, layout);
  };
  const fromCards = (cardsA, cardsB) => {
    const layout = { [a]: { S: [], H: [], D: [], C: [] }, [b]: { S: [], H: [], D: [], C: [] } };
    for (const c of cardsA) layout[a][c.suit].push(c.rank);
    for (const c of cardsB) layout[b][c.suit].push(c.rank);
    return layout;
  };

  // The current deal, and the solution's own test layouts.
  accept({ [a]: structuredClone(state.remaining[a]), [b]: structuredClone(state.remaining[b]) });
  for (const t of ctx.spec.testLayouts || []) {
    const layout = {};
    for (const seat of [a, b]) {
      const original = parseHand(t[seat]);
      layout[seat] = {};
      for (const s of SUITS) layout[seat][s] = original[s].filter(r => !hist[seat].played[s].includes(r));
    }
    const all = [...SUITS.flatMap(s => layout[a][s].map(r => s + r)), ...SUITS.flatMap(s => layout[b][s].map(r => s + r))];
    if (all.length === unseen.length && unseen.every(c => all.includes(c.suit + c.rank))
        && SUITS.reduce((n, s) => n + layout[a][s].length, 0) === need[a]) accept(layout);
  }

  for (let tries = 0; out.size < count && tries < count * 60; tries++) {
    const pool = shuffle(unseen.slice(), rand);
    let cardsA = [], rest = pool;
    if (rand() < 0.7) {
      // Force a random split in one suit.
      const suit = SUITS[Math.floor(rand() * 4)];
      const inSuit = pool.filter(c => c.suit === suit);
      const lo = Math.max(0, inSuit.length - need[b]), hi = Math.min(inSuit.length, need[a]);
      const k = lo + Math.floor(rand() * (hi - lo + 1));
      cardsA = inSuit.slice(0, k);
      rest = pool.filter(c => c.suit !== suit);
      const restA = rest.slice(0, need[a] - k);
      const restB = [...inSuit.slice(k), ...rest.slice(need[a] - k)];
      if (restB.length !== need[b]) continue;
      accept(fromCards([...cardsA, ...restA], restB));
    } else {
      accept(fromCards(pool.slice(0, need[a]), pool.slice(need[a])));
    }
  }
  return [...out.values()];
}

function withLayout(state, layout) {
  const s = { ...state, remaining: { ...state.remaining } };
  for (const seat of Object.keys(layout)) s.remaining[seat] = layout[seat];
  return s;
}

// Number of unplayed cards held by a different defender than now.
function distance(state, layout, seat) {
  let d = 0;
  for (const s of SUITS)
    for (const r of layout[seat][s]) if (!state.remaining[seat][s].includes(r)) d++;
  return d;
}

// The book's card for this decision: the first line card not yet played, when
// it belongs to the seat to play and is legal.
function bookCard(ctx, state) {
  const played = new Set((state.playHistory || []).map(p => p.seat + p.suit + p.rank));
  const next = ctx.line.find(c => !played.has(c.seat + c.suit + c.rank));
  if (!next || next.seat !== state.turn) return null;
  return legalMoves(state, state.turn).some(c => c.suit === next.suit && c.rank === next.rank) ? next : null;
}

// Call before applying a declarer-side card. When the card is wrong, moves the
// defenders' unplayed cards (state.remaining / originalRemaining) to a fitting
// layout where it fails. Returns { swapped, reason }.
function bridgeMasterStep(dds, ctx, state, card, opts = {}) {
  if (ctx.swapped || sideOf(state.turn) !== sideOf(state.declarer)) return { swapped: false };
  const layouts = fittingLayouts(ctx, state, opts);
  const key = card.suit + card.rank;
  const contract = { level: state.contractLevel };
  const book = bookCard(ctx, state);
  const bookKey = book && book.suit + book.rank;
  if (bookKey === key) return { swapped: false, layouts: layouts.length };
  if (ctx.spec.type === 'percentage' && !book) return { swapped: false, layouts: layouts.length };

  // A layout counts against the card only when the right play still makes
  // there: the book's card, or (off the book line, guaranteed problems) some
  // card. Layouts where every line fails (a 5-0 trump break the book ignores)
  // prove nothing.
  const failing = [];
  for (const layout of layouts) {
    const scores = ddCardScores(dds, withLayout(state, layout), contract);
    if (!((scores.get(key) ?? 0) < 0)) continue;
    if (bookKey ? !((scores.get(bookKey) ?? -1) >= 0) : ![...scores.values()].some(v => v >= 0)) continue;
    failing.push(layout);
  }
  const result = { swapped: false, layouts: layouts.length, failing: failing.length };
  if (!failing.length) return result;
  const [a] = ctx.defenders;
  failing.sort((x, y) => distance(state, x, a) - distance(state, y, a));
  const chosen = failing[0];
  const current = ddCardScores(dds, state, contract).get(key) ?? 0;
  if (current < 0) {
    ctx.swapped = true;
    ctx.log.push({ trick: state.tricks.length, card: key, book: bookKey, moved: false });
    return { ...result, reason: 'fails on the deal as it stands' };
  }
  for (const seat of ctx.defenders) {
    const played = defenderHistory(state, seat).played;
    for (const s of SUITS) chosen[seat][s].sort((x, y) => RANK_VAL[y] - RANK_VAL[x]);
    state.remaining[seat] = chosen[seat];
    state.originalRemaining[seat] = {};
    for (const s of SUITS) state.originalRemaining[seat][s] = [...played[s], ...chosen[seat][s]].sort((x, y) => RANK_VAL[y] - RANK_VAL[x]);
  }
  ctx.swapped = true;
  ctx.log.push({ trick: state.tricks.length, card: key, book: bookKey, moved: true });
  return { ...result, swapped: true, reason: bookKey ? `the book plays ${bookKey}` : 'a fitting layout beats it' };
}

// The defender's card in Bridge Master mode: double dummy once the deal has
// been turned against declarer, otherwise the given fallback (the engine).
function bridgeMasterDefend(dds, ctx, state, fallback) {
  if (ctx.swapped) return ddSuggest(dds, state);
  return fallback(state);
}

// The Bridge Master specs, keyed by problem id (bp_problems.id). Each book's
// specs live in data/bridge-master/<book>.json.
const SPEC_FILES = ['kantar-tybp.json'];
let specsPromise = null;
function loadBridgeMasterSpecs() {
  if (!specsPromise) specsPromise = Promise.all(SPEC_FILES.map(async name => {
    const url = new URL('../data/bridge-master/' + name, import.meta.url);
    if (url.protocol === 'file:') {
      const { readFile } = await import('node:fs/promises');
      return JSON.parse(await readFile(url, 'utf8'));
    }
    const res = await fetch(url);
    return res.ok ? res.json() : [];
  })).then(lists => new Map(lists.flat().filter(s => s.type !== 'skip').map(s => [s.id, s])));
  return specsPromise;
}

async function findBridgeMasterSpec(problemId) {
  return (await loadBridgeMasterSpecs()).get(problemId) || null;
}

export { loadBridgeMasterSpecs, findBridgeMasterSpec, createBridgeMaster, bridgeMasterStep, bridgeMasterDefend, fittingLayouts, parseHand, parseLine, fitsConstraints };
