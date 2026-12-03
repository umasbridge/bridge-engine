// adaptive.js — "Bridge Master" deals: the defenders' hidden cards adjust to
// the declarer's play so that only the right line succeeds.
//
// A problem spec (from the book's solution) says:
//   type         'guaranteed'  the book line makes against every layout that
//                              fits the constraints (where any line can).
//                'percentage'  the book line is the best-odds line: if it fails
//                              on the book deal, so be it.
//                A declarer card that differs from the book's (or, off the book's
//                line, any card until the line's cards are all played) is wrong
//                when a fitting layout beats it in which the book's line, played
//                from where the user left it, makes. Guaranteed problems past the
//                book's line: a layout where the card fails but some card makes.
//   line         the book's declarer-side cards in order: 'S D5, N DA, S H2, …'
//   constraints  what the auction, lead and solution show about the defenders'
//                original hands: { W: { hcp: [min, max], S: [min, max], …,
//                has: ['SK'], lacks: ['HA'], not: [{ S: [5, 13], H: [4, 5] }] },
//                E: { … } }; `not` lists hands the auction rules out. A moved
//                layout always fits them.
//   testLayouts  layouts the solution discusses (the ones that beat the wrong
//                lines), as the defenders' original hands: [{ W: 'SKQ..H..', E: … }]
//
// Before each declarer-side card, bridgeMasterStep() looks at layouts that fit
// the constraints and every card played so far. When the card is wrong it moves
// the defenders' unplayed cards to the fitting layout nearest the current one
// in which the card fails double dummy; the defenders then play double dummy.

import { SUITS, RANK_VAL, sideOf, partnerOf, legalMoves, cardsInHand, cloneState, applyCard, isComplete } from './game.js';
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
  // The user takes over after spec.start (the app may create this before the
  // recorded plays are replayed).
  const start = cloneState(state);
  const off = specMismatch(spec, state);
  if (off) console.warn(`[bridge-master] ${spec.num}: ${off}; Bridge Master off for this problem`);
  if (!off) for (const c of parseLine(spec.start).slice(start.playHistory.length)) applyCard(start, c);
  return {
    spec,
    off,                               // why the spec doesn't fit this deal (then no moves)
    defenders: defendersOf(state.declarer),
    line: off ? [] : parseLine(spec.line),
    start,                             // the position the user takes over
    path: null,                        // the book's play from there (bookPath)
    swapped: false,
    log: [],
  };
}

// The spec was made for one deal (spec.md). A problem edited since (a spot
// card corrected) keeps its spec when the spec still fits the deal: the
// recorded plays match spec.start, every line card is in its hand, and the
// defenders' hands meet the constraints. The book's line is taken to still
// make (edits bring a deal in line with the book). Returns why it doesn't
// fit, or null.
function specMismatch(spec, state) {
  const startPlays = parseLine(spec.start);
  const played = state.playHistory || [];
  for (let i = 0; i < Math.min(played.length, startPlays.length); i++)
    if (played[i].suit !== startPlays[i].suit || played[i].rank !== startPlays[i].rank) return 'the recorded play differs from the spec\'s';
  const orig = state.originalRemaining;
  if (!orig) return 'no deal';
  for (const c of [...startPlays, ...parseLine(spec.line)])
    if (!orig[c.seat]?.[c.suit]?.includes(c.rank)) return `${c.seat} doesn't hold the ${c.suit}${c.rank} (start or line)`;
  for (const seat of defendersOf(state.declarer))
    if (!fitsConstraints(orig[seat], spec.constraints?.[seat])) return `${seat}'s hand doesn't meet the constraints`;
  return null;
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
  // Hands the auction rules out, each in this same format: { S: [5, 13], H: [4, 5] }
  // (with five spades and four or five hearts East responds 1S, not 1H).
  for (const n of c.not || []) if (fitsConstraints(original, n)) return false;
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

// The book's play on the book deal: the line's cards for declarer's side (the
// solver fills cards the line leaves out, e.g. dummy's follows) and the
// defence the line was written and checked against (the solver's first best
// card, ddSuggest). It ends when every line card has been played, or at a
// line card that would lose the contract (out of step with the defence). On this
// path the defenders play its cards (bridgeMasterDefend), and a declarer-side
// card on it is the book's card (bookCard).
function bookPath(dds, ctx) {
  if (ctx.path) return ctx.path;
  const st = cloneState(ctx.start), path = [];
  const played = new Set();
  while (!isComplete(st) && ctx.line.some(c => !played.has(c.seat + c.suit + c.rank))) {
    let card;
    if (sideOf(st.turn) === sideOf(st.declarer)) {
      // The next line card when it is this seat's turn and legal; cards the
      // line leaves out (dummy's follows) are the solver's.
      const next = ctx.line.find(c => !played.has(c.seat + c.suit + c.rank));
      card = next.seat === st.turn && legalMoves(st, st.turn).some(c => c.suit === next.suit && c.rank === next.rank)
        ? next : ddSuggest(dds, st);
      // A line card that would lose the contract here, on the book deal it
      // was written for, is out of step with this defence: the path ends.
      if (card === next && (ddCardScores(dds, st, { level: st.contractLevel }).get(next.suit + next.rank) ?? 0) < 0) break;
    } else card = ddDefenderCard(dds, st);
    played.add(st.turn + card.suit + card.rank);
    path.push({ seat: st.turn, suit: card.suit, rank: card.rank });
    applyCard(st, card);
  }
  return (ctx.path = path);
}

// The book's card for this decision: while the play so far is still on the
// book's path, its next card when that is declarer's side's to play.
function nextOnPath(dds, ctx, state) {
  const path = bookPath(dds, ctx);
  const played = (state.playHistory || []).slice(ctx.start.playHistory.length);
  const off = firstOffPath(ctx, path, played);
  if (off < played.length) return null;
  const next = path[played.length];
  if (!next || next.seat !== state.turn) return null;
  const rank = off.subs.get(next.seat + next.suit + next.rank);
  return rank ? { ...next, rank } : next;
}

function bookCard(dds, ctx, state) {
  return sideOf(state.turn) === sideOf(state.declarer) ? nextOnPath(dds, ctx, state) : null;
}

// Call before applying a declarer-side card. When the card is wrong, moves the
// defenders' unplayed cards (state.remaining / originalRemaining) to a fitting
// layout where it fails. Returns { swapped, reason }.
function bridgeMasterStep(dds, ctx, state, card, opts = {}) {
  if (ctx.off || ctx.swapped || sideOf(state.turn) !== sideOf(state.declarer)) return { swapped: false };
  const layouts = fittingLayouts(ctx, state, opts);
  const key = card.suit + card.rank;
  const contract = { level: state.contractLevel };
  const book = bookCard(dds, ctx, state);
  const bookKey = book && book.suit + book.rank;
  if (bookKey === key) return { swapped: false, layouts: layouts.length };
  // The point the book's line is judged from: here while on the book's path;
  // off it, where the user left it (deviation). Percentage problems with
  // neither (the path or the line is over) are not judged.
  const dev = book ? { at: cloneState(state), bookKey } : deviation(dds, ctx, state);
  // A spec that says where the book's line makes (bookMakes) is judged at every
  // card: the card is wrong when it fails in a fitting layout where the book's
  // line makes.
  const bookSet = ctx.spec.bookMakes;
  if (ctx.spec.type === 'percentage' && !dev && !bookSet) return { swapped: false, layouts: layouts.length };

  // The nearest layout (fewest cards moved; the current deal first) where the
  // card fails double dummy and the book's line, played from that point, still
  // makes: the wrong line fails, the right one would not have (bookLineMakes;
  // at most 12 play-outs, after the cheap check that the book's card makes).
  // Guaranteed problems past the book's line: where some card still makes.
  // Layouts where every line fails (a 5-0 trump break the book ignores) prove
  // nothing.
  const [a] = ctx.defenders;
  layouts.sort((x, y) => distance(state, x, a) - distance(state, y, a));
  let chosen = null, failing = 0, tries = 0;
  // Past the book's line the book has no card here: a card is judged only when
  // some card makes in every set layout that fits the play so far (what the
  // book's line, followed to here, can still do). With no such card the book is
  // silent on this decision (1.38: a diamond guess the solution never
  // mentions), and nothing moves.
  if (bookSet && !book) {
    const inSet = layouts.filter(l => inBookSet(ctx, state, l));
    const all = new Map(), fails = [];
    for (const layout of inSet) {
      const scores = ddCardScores(dds, withLayout(state, layout), contract);
      for (const [k, v] of scores) if (v >= 0) all.set(k, (all.get(k) || 0) + 1);
      if ((scores.get(key) ?? 0) < 0) fails.push(layout);
    }
    // Having left the book's line before its end (dev) the user made the guess
    // himself (1.22: SA at trick 4, then neither heart is safe): judged anyway.
    const sure = [...all].some(([, n]) => n === inSet.length);
    if ((sure || dev) && fails.length) { chosen = fails[0]; failing = fails.length; }
  } else for (const layout of layouts) {
    if (bookSet && !inBookSet(ctx, state, layout)) continue;
    const scores = ddCardScores(dds, withLayout(state, layout), contract);
    if (!((scores.get(key) ?? 0) < 0)) continue;
    // Inside the set, a layout where the book's own card fails double dummy is
    // one the solution takes for granted won't happen (a 4-0 trump break, an
    // early ruff): skipped, so the set can be written as the solution states it.
    if (bookSet) { if (book && !((scores.get(bookKey) ?? -1) >= 0)) continue; }
    else if (dev) {
      if (book && !((scores.get(bookKey) ?? -1) >= 0)) continue;
      if (tries++ >= 12) break;
      if (!bookLineMakes(dds, ctx, dev, state, layout)) continue;
    } else if (![...scores.values()].some(v => v >= 0)) continue;
    failing++;
    chosen = layout;
    break;
  }
  const result = { swapped: false, layouts: layouts.length, failing };
  if (!chosen) return result;
  const current = ddCardScores(dds, state, contract).get(key) ?? 0;
  if (current < 0) {
    ctx.swapped = true;
    ctx.log.push({ trick: state.tricks.length, card: key, book: dev?.bookKey ?? null, moved: false,
      ...(dev && !book ? { bookTrick: dev.at.tricks.length } : {}) });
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
  ctx.log.push({ trick: state.tricks.length, card: key, book: dev?.bookKey ?? null, moved: true,
    ...(dev && !book ? { bookTrick: dev.at.tricks.length } : {}) });
  return { ...result, swapped: true, reason: bookKey ? `the book plays ${bookKey}` : 'a fitting layout beats it' };
}

// Where the play left the book's path: the position before the first
// declarer-side card that differs from the path's, and the path's card there.
// Null while on the path, when the path had already ended, or once the user
// has played every line card.
function deviation(dds, ctx, state) {
  // Once every line card has been played the book says no more (as on the path).
  const seen = new Set((state.playHistory || []).map(p => p.seat + p.suit + p.rank));
  if (ctx.line.every(c => seen.has(c.seat + c.suit + c.rank))) return null;
  const path = bookPath(dds, ctx);
  const played = (state.playHistory || []).slice(ctx.start.playHistory.length);
  const i = +firstOffPath(ctx, path, played);
  if (i >= played.length) return null;
  const p = path[i];
  if (!p || sideOf(p.seat) !== sideOf(state.declarer) || p.seat !== played[i].seat) return null;
  const at = cloneState(ctx.start);
  for (const c of played.slice(0, i)) applyCard(at, c);
  return { at, index: i, bookKey: p.suit + p.rank };
}

// The index of the first played card (from the start) that leaves the book's
// path, played.length if none. A card equal to the path's (same hand and suit,
// every card between them in that hand or already played: the S9 for the S6
// with the S8 and S7 in hand) stays on it.
function firstOffPath(ctx, path, played) {
  const st = cloneState(ctx.start);
  // After an equal card stands in for the path's, the path's later play of the
  // card already played means the one still held (H3 then H4 for H4 then H3).
  const subs = new Map();
  // A number (the index), carrying the substitutions for the next path card.
  const out = i => Object.assign(new Number(i), { subs });
  for (let i = 0; i < played.length; i++) {
    const p = path[i], c = played[i];
    if (!p) return out(i);
    const k = p.seat + p.suit;
    const rank = subs.get(k + p.rank) ?? p.rank;
    if (!(p.seat === c.seat && p.suit === c.suit && (rank === c.rank || equalInHand(st, c.seat, c.suit, rank, c.rank)))) return out(i);
    if (rank !== c.rank) { subs.set(k + c.rank, rank); subs.delete(k + p.rank); }
    applyCard(st, { suit: c.suit, rank: c.rank });
  }
  return out(played.length);
}

function equalInHand(state, seat, suit, r1, r2) {
  const [lo, hi] = [RANK_VAL[r1], RANK_VAL[r2]].sort((x, y) => x - y);
  const held = new Set(state.remaining[seat][suit]);
  if (!held.has(r1) || !held.has(r2)) return false;
  const gone = new Set((state.playHistory || []).filter(q => q.suit === suit).map(q => q.rank));
  return RANKS.split('').filter(r => RANK_VAL[r] > lo && RANK_VAL[r] < hi).every(r => held.has(r) || gone.has(r));
}

// Whether this layout (the defenders' unplayed cards now, plus what they have
// played) is one where the book's line makes, by the spec's bookMakes: a list of
// alternatives, each constraints per defender ({ W: { S: [3, 3], H: [3, 13] } }),
// on the original hands. Written from the solution ("spades 2-2, or the hand
// with three spades also holds three hearts and two clubs").
function inBookSet(ctx, state, layout) {
  const original = {};
  for (const seat of ctx.defenders) {
    const played = defenderHistory(state, seat).played;
    original[seat] = {};
    for (const s of SUITS) original[seat][s] = [...played[s], ...layout[seat][s]];
  }
  return ctx.spec.bookMakes.some(alt => ctx.defenders.every(seat => fitsConstraints(original[seat], alt[seat])));
}

// Whether the book's line makes on this layout (the defenders' unplayed cards
// now), played from the deviation point: the line's unplayed cards when it is
// their seat's turn and legal, else the solver's card; the defenders double
// dummy. Where the line ends, the solver decides (one call): the line makes
// when declarer's best card there still makes. A line card that loses there
// means the line fails.
function bookLineMakes(dds, ctx, dev, state, layout) {
  const st = cloneState(dev.at);
  const since = (state.playHistory || []).slice(dev.at.playHistory.length);
  for (const seat of ctx.defenders) {
    const hand = structuredClone(layout[seat]);
    for (const p of since) if (p.seat === seat) hand[p.suit].push(p.rank);
    for (const s of SUITS) hand[s].sort((x, y) => RANK_VAL[y] - RANK_VAL[x]);
    st.remaining[seat] = hand;
  }
  const contract = { level: st.contractLevel ?? 0 };
  const done = new Set((st.playHistory || []).map(p => p.seat + p.suit + p.rank));
  while (!isComplete(st)) {
    const next = ctx.line.find(c => !done.has(c.seat + c.suit + c.rank));
    let card;
    if (sideOf(st.turn) === sideOf(st.declarer)) {
      if (!next) return Math.max(...ddCardScores(dds, st, contract).values()) >= 0;
      if (next.seat === st.turn && legalMoves(st, st.turn).some(c => c.suit === next.suit && c.rank === next.rank)) {
        if ((ddCardScores(dds, st, contract).get(next.suit + next.rank) ?? -1) < 0) return false;
        card = next;
      } else card = ddSuggest(dds, st);
    } else card = ddSuggest(dds, st);
    done.add(st.turn + card.suit + card.rank);
    applyCard(st, { suit: card.suit, rank: card.rank });
  }
  const tricks = sideOf(st.declarer) === 'NS' ? st.nsTricks : st.ewTricks;
  return tricks >= (st.contractLevel ?? 0) + 6;
}

// The natural card among the double-dummy best (ddDefenderCard's fallback):
//   lead          top of a sequence (the solver lists a group by its top card)
//   second hand   a sure winner (beats every card this defender can't see),
//                 else low
//   third hand    high against a hidden fourth hand (lowest of touching cards),
//                 unless partner's card is a sure winner; against dummy fourth,
//                 the cheapest card that beats the trick and dummy's cards
//   fourth hand   the cheapest card that wins
//   otherwise     low; a discard is the lowest non-honour
// Among the double-dummy best cards, the one that leaves declarer clearly more
// to guess at his next card ("does it make declarer's life harder": of the
// layouts he can't tell apart, more where the contract can be made but his best
// single card fails); else the natural card. Not the raw share of layouts that
// make: that moves with what the card shows (a ruff with the DQ places it), not
// with any guess (TYBP 1.8: East discarded instead of ruffing). One card is tried per
// group of equal cards; the margin keeps sampling noise from deciding.
const HARDER_MARGIN = 0.1;
function ddDefenderCard(dds, state) {
  const natural = naturalDefenderCard(dds, state);
  if (sideOf(state.turn) === sideOf(state.declarer)) return natural;
  const scores = ddCardScores(dds, state, { level: state.contractLevel ?? 0 });
  if (scores.size < 2) return natural;
  const best = Math.min(...scores.values());
  const cards = [...scores.keys()].filter(k => scores.get(k) === best).map(k => ({ suit: k[0], rank: k[1] }));
  const groups = equalGroups(state, cards);
  if (groups.length < 2) return natural;
  const key = c => c.suit + c.rank;
  const naturalGroup = groups.find(g => g.some(c => key(c) === key(natural)));
  let pick = natural, pickGuess = declarerGuess(dds, state, natural);
  const lead = !state.trick.length;
  for (const g of groups) {
    if (g === naturalGroup) continue;
    const c = lead ? g[0] : g[g.length - 1];          // top of a sequence to lead, else lowest
    const g2 = declarerGuess(dds, state, c);
    if (g2 > pickGuess + HARDER_MARGIN) { pick = c; pickGuess = g2; }
  }
  return pick;
}

// Cards of one suit with no outstanding card between them (in this hand's
// view: not held, not played) are one group, highest first.
function equalGroups(state, cards) {
  const groups = [];
  for (const suit of SUITS) {
    const list = cards.filter(c => c.suit === suit).sort((x, y) => RANK_VAL[y.rank] - RANK_VAL[x.rank]);
    const held = new Set(state.remaining[state.turn][suit]);
    const gone = new Set((state.playHistory || []).filter(p => p.suit === suit).map(p => p.rank));
    let g = null;
    for (const c of list) {
      const prev = g && g[g.length - 1];
      const between = prev && RANKS.split('').filter(r => RANK_VAL[r] < RANK_VAL[prev.rank] && RANK_VAL[r] > RANK_VAL[c.rank]);
      if (prev && between.every(r => held.has(r) || gone.has(r))) g.push(c);
      else groups.push(g = [c]);
    }
  }
  return groups;
}

function naturalDefenderCard(dds, state) {
  const scores = ddCardScores(dds, state, { level: state.contractLevel ?? 0 });
  if (!scores.size) return ddSuggest(dds, state);
  if (sideOf(state.turn) === sideOf(state.declarer) || !state.trick.length) return ddSuggest(dds, state);
  // ddCardScores is declarer's result: the defenders want it lowest.
  const best = Math.min(...scores.values());
  const cards = [...scores.keys()].filter(k => scores.get(k) === best).map(k => ({ suit: k[0], rank: k[1] }));
  const rv = c => RANK_VAL[c.rank];
  const low = list => list.slice().sort((x, y) => rv(x) - rv(y))[0];
  const led = state.trick[0].suit, pos = state.trick.length;
  const follow = cards.filter(c => c.suit === led);
  if (!follow.length) {
    // Void: ruff with the cheapest winning trump if that is best, else discard.
    const ruffs = cards.filter(c => c.suit === state.trump && beatsTrick(state, c));
    if (ruffs.length && currentWinnerSeat(state) !== partnerOf(state.turn)) return low(ruffs);
    const spots = cards.filter(c => rv(c) < 10 && c.suit !== state.trump);
    return low(spots.length ? spots : cards);
  }
  const unseenTop = topUnseen(state, led);
  const beat = follow.filter(c => beatsTrick(state, c));
  if (pos === 1) {
    // A sure winner is taken, else low. Dummy playing fourth counts too: 1.29's
    // DK in front of dummy's DA is no winner (taking it spares declarer the finesse).
    const fourth = { N: 'E', E: 'S', S: 'W', W: 'N' }[state.turn];
    const behind = fourth === partnerOf(state.declarer)
      ? Math.max(0, ...state.remaining[fourth][led].map(r => RANK_VAL[r])) : 0;
    const sure = beat.filter(c => rv(c) > unseenTop && rv(c) > behind);
    return sure.length ? low(sure) : low(follow);
  }
  if (pos === 2) {
    const partnerWinning = currentWinnerSeat(state) === partnerOf(state.turn);
    const fourth = { N: 'E', E: 'S', S: 'W', W: 'N' }[state.turn];
    const dummy = partnerOf(state.declarer);
    if (partnerWinning && RANK_VAL[state.trick[0].rank] > unseenTop) return low(follow);
    if (fourth === dummy) {
      const dummyTop = Math.max(0, ...state.remaining[dummy][led].map(r => RANK_VAL[r]));
      const enough = beat.filter(c => rv(c) > dummyTop);
      if (enough.length) return low(enough);
      return partnerWinning || !beat.length ? low(follow) : low(beat);
    }
    if (!beat.length && partnerWinning) return low(follow);
    if (!beat.length) return low(follow);
    // High: the top card, stepping down through touching cards of this hand.
    const mine = state.remaining[state.turn][led].map(r => RANK_VAL[r]);
    const gone = new Set((state.playHistory || []).filter(p => p.suit === led).map(p => RANK_VAL[p.rank]));
    let pick = beat.slice().sort((x, y) => rv(y) - rv(x))[0];
    for (let v = rv(pick) - 1; v >= 2; v--) {
      if (gone.has(v)) continue;
      const c = follow.find(x => rv(x) === v);
      if (!mine.includes(v) || !c || !beatsTrick(state, c)) break;
      pick = c;
    }
    return pick;
  }
  return beat.length ? low(beat) : low(follow);
}

// After this defender's card, how much declarer's side must guess at its next
// card: of the layouts it can't tell apart (the defenders' unseen cards
// reshuffled; no constraints), the share where some card makes the contract
// but its best single card (one card for all layouts) does not. 0 when the
// next card isn't declarer's side's.
export function declarerGuess(dds, state, card, count = 24) {
  const after = cloneState(state);
  applyCard(after, card);
  if (isComplete(after) || sideOf(after.turn) !== sideOf(after.declarer)) return 0;
  const ctx = { spec: {}, defenders: defendersOf(after.declarer) };
  const makes = new Map();
  let n = 0, makeable = 0;
  for (const layout of fittingLayouts(ctx, after, { count, seed: 7 })) {
    const scores = ddCardScores(dds, withLayout(after, layout), { level: after.contractLevel ?? 0 });
    n++;
    if ([...scores.values()].some(v => v >= 0)) makeable++;
    for (const [k, v] of scores) if (v >= 0) makes.set(k, (makes.get(k) || 0) + 1);
  }
  return n ? (makeable - Math.max(0, ...makes.values())) / n : 0;
}

// The highest card of `suit` this defender can't see (not in his hand or
// dummy's, not played), 0 if none.
function topUnseen(state, suit) {
  const dummy = partnerOf(state.declarer);
  const seen = new Set([...state.remaining[state.turn][suit], ...state.remaining[dummy][suit],
    ...(state.playHistory || []).filter(p => p.suit === suit).map(p => p.rank)]);
  return Math.max(0, ...RANKS.split('').filter(r => !seen.has(r)).map(r => RANK_VAL[r]));
}

function currentWinnerSeat(state) {
  let best = state.trick[0];
  for (const c of state.trick.slice(1)) if (beats(c, best, state.trick[0].suit, state.trump)) best = c;
  return best.seat;
}
function beats(c, best, led, trump) {
  if (c.suit === best.suit) return RANK_VAL[c.rank] > RANK_VAL[best.rank];
  return !!trump && c.suit === trump;
}
function beatsTrick(state, card) {
  let best = state.trick[0];
  for (const c of state.trick.slice(1)) if (beats(c, best, state.trick[0].suit, state.trump)) best = c;
  return beats(card, best, state.trick[0].suit, state.trump);
}

// The defender's card in Bridge Master mode: the book's defence while the play
// is on the book's path, else double dummy with natural choices (the deal
// itself does the adjusting).
function bridgeMasterDefend(dds, ctx, state) {
  if (!ctx.swapped) {
    const next = nextOnPath(dds, ctx, state);
    if (next) return next;
  }
  return ddDefenderCard(dds, state);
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

export { inBookSet, bookCard, bookPath, ddDefenderCard, loadBridgeMasterSpecs, findBridgeMasterSpec, createBridgeMaster, bridgeMasterStep, bridgeMasterDefend, fittingLayouts, parseHand, parseLine, fitsConstraints };
