// defence.js — double-dummy defenders with natural card choices.
//
// ddDefenderCard(dds, state) returns the defender's card for state.turn: the
// double-dummy best; among equally good cards, the one that leaves declarer more
// to guess (declarerGuess), else the natural card (naturalDefenderCard). Used for
// the computer's defenders when the user plays declarer on a book problem.

import { SUITS, RANK_VAL, sideOf, partnerOf, cardsInHand, cloneState, applyCard, isComplete } from './game.js';
import { ddCardScores, ddSuggest } from './dd.js';

const RANKS = 'AKQJT98765432';

function defendersOf(declarer) {
  return [{ N: 'E', E: 'S', S: 'W', W: 'N' }[declarer], { N: 'W', E: 'N', S: 'E', W: 'S' }[declarer]];
}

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


// Layouts of the defenders' unplayed cards that fit the play so far (shown
// voids). Each layout: { [seat]: { S: [...], … } }. Biased toward uneven splits
// (a random suit gets a random split) so bad breaks are present.
function sampleLayouts(state, { count = 60, seed = 1 } = {}) {
  const [a, b] = defendersOf(state.declarer);
  const hist = { [a]: defenderHistory(state, a), [b]: defenderHistory(state, b) };
  const need = { [a]: cardsInHand(state, a).length, [b]: cardsInHand(state, b).length };
  const unseen = SUITS.flatMap(s => [...state.remaining[a][s], ...state.remaining[b][s]].map(r => ({ suit: s, rank: r })));
  const rand = mulberry32(seed);
  const out = new Map();

  const accept = layout => {
    for (const seat of [a, b]) {
      for (const s of hist[seat].voids) if (layout[seat][s].length) return;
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

  // The current deal first.
  accept({ [a]: structuredClone(state.remaining[a]), [b]: structuredClone(state.remaining[b]) });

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

// The defender's card, in three steps:
//  1. Double-dummy result. If some card beats the contract, only the cards that
//     beat it by most. If none does, every card: a made contract is made, and
//     saving an overtrick isn't worth handing declarer his tricks (TYBP 3.5:
//     East's DA, best double dummy by one overtrick, sets up dummy's DK).
//  2. Tree value (treeValue): how often declarer's side, trying each different
//     card at its next TREE_DEPTH decisions, goes down. The highest value is
//     the pick (New Millennium 10: East's SQ cover, 1.000 against 0.875 for a
//     duck, lost to the old 0.15 margin). Within TREE_GAP is a tie: a
//     difference that small is one odd declarer line among hundreds (New
//     Millennium 11: West's D3 over the S2 by 0.0005). A deeper tree is
//     noisier, not better (1.32's return went wrong at 6).
//  3. Among cards tied on the tree, the rules (ruleCard): the natural card
//     unless another leaves declarer clearly more to guess at his next card.
const TREE_DEPTH = 3, TREE_GAP = 0.02, HARDER_MARGIN = 0.1;
function ddDefenderCard(dds, state) {
  const natural = naturalDefenderCard(dds, state);
  if (sideOf(state.turn) === sideOf(state.declarer)) return natural;
  const scores = ddCardScores(dds, state, { level: state.contractLevel ?? 0 });
  if (scores.size < 2) return natural;
  const best = Math.min(...scores.values());
  const cards = [...scores.keys()].filter(k => best >= 0 || scores.get(k) === best).map(k => ({ suit: k[0], rank: k[1] }));
  const groups = mergeSpots(state, equalGroups(state, cards));
  if (groups.length < 2) return natural;
  // Third hand to a trick declarer's side already wins, declarer playing last:
  // his card only completes it, there's nothing here to make harder.
  if (state.trick.length === 2 && sideOf(currentWinnerSeat(state)) === sideOf(state.declarer)
      && groups.every(g => !beatsTrick(state, g[0]))) return natural;
  // Second hand to a spot card led: low (the natural card) when it is among the
  // best. The tree's declarer plays any card, so an honour here scores well
  // only because he might not cover it (TYBP 3.24: West's CQ from Q65 on the C3).
  // An honour led, partner void in the suit: a cover can't promote anything of
  // partner's and only unblocks the suit, so low too (New Millennium 12: East
  // ducks dummy's last club, the C10, cutting declarer off from his CA97).
  if (state.trick.length === 1
      && (RANK_VAL[state.trick[0].rank] < RANK_VAL.T || shownVoid(state, partnerOf(state.turn), state.trick[0].suit))
      && cards.some(c => c.suit === natural.suit && c.rank === natural.rank)) return natural;
  // Fourth hand when dummy's finesse wins (dummy still holds a higher card):
  // duck if that is as good double dummy. Winning tells declarer where the card
  // is and leaves him a simple line; ducking leaves him to guess how to go on
  // (New Millennium 15: East's CK under dummy's CJ from AQJ872).
  if (state.trick.length === 3) {
    const led = state.trick[0].suit, win = state.trick.find(c => c.seat === currentWinnerSeat(state));
    const dummy = partnerOf(state.declarer);
    if (win.seat === dummy && win.suit === led
        && state.remaining[dummy][led].some(r => RANK_VAL[r] > RANK_VAL[win.rank])) {
      const ducks = [...scores.keys()].filter(k => k[0] === led && scores.get(k) === best
        && RANK_VAL[k[1]] < RANK_VAL[win.rank]).map(k => ({ suit: k[0], rank: k[1] }));
      if (ducks.length && [...scores.keys()].some(k => k[0] === led && RANK_VAL[k[1]] > RANK_VAL[win.rank]))
        return ducks.sort((x, y) => RANK_VAL[x.rank] - RANK_VAL[y.rank])[0];
    }
  }
  const lead = !state.trick.length;
  // Notrump, on lead: keep setting up the suit the defence opened, when a card
  // of it is double-dummy best. The guess measure reshuffles the hidden cards,
  // so it can't see what a switch gives away (New Millennium 5: West's singleton
  // DJ, not a spade to knock out declarer's SA).
  const opened = (state.playHistory || [])[0];
  if (lead && !state.trump && opened && sideOf(opened.seat) === sideOf(state.turn)) {
    const ours = [...scores.keys()].filter(k => k[0] === opened.suit && scores.get(k) === best)
      .map(k => ({ suit: k[0], rank: k[1] }));
    if (ours.length) return ours.sort((x, y) => RANK_VAL[x.rank] - RANK_VAL[y.rank])[0];
  }
  // Top of a sequence to lead (low from spot cards), else lowest.
  const rep = g => lead && RANK_VAL[g[0].rank] >= RANK_VAL.T ? g[0] : g[g.length - 1];
  const rows = groups.map(g => ({ g, c: rep(g), v: treeValue(dds, state, rep(g)) }));
  const top = Math.max(...rows.map(r => r.v));
  const close = rows.filter(r => r.v >= top - TREE_GAP);
  if (close.length === 1) return close[0].c;
  return ruleCard(dds, state, close, natural, scores);
}

// After the defender's card, the share of declarer's tries that go down: at each
// of his side's next `depth` decisions he plays each different card (equal
// cards once), the defenders their natural double-dummy card. Forced plays
// don't count as decisions.
function treeValue(dds, state, card, depth = TREE_DEPTH) {
  const s = cloneState(state);
  applyCard(s, card);
  advanceDefenders(dds, s);
  return declarerFails(dds, s, depth);
}
function advanceDefenders(dds, s) {
  while (!isComplete(s) && sideOf(s.turn) !== sideOf(s.declarer)) applyCard(s, naturalDefenderCard(dds, s));
}
function declarerFails(dds, s, depth) {
  if (isComplete(s)) return 0;
  const scores = ddCardScores(dds, s, { level: s.contractLevel ?? 0 });
  const cards = [...scores.keys()].map(k => ({ suit: k[0], rank: k[1] }));
  const tries = equalGroups(s, cards).map(g => g[g.length - 1]);
  if (tries.length > 1 && depth === 0) return 0;
  let down = 0;
  for (const c of tries) {
    if (scores.get(c.suit + c.rank) < 0) { down++; continue; }
    const n = cloneState(s);
    applyCard(n, c);
    advanceDefenders(dds, n);
    down += declarerFails(dds, n, tries.length > 1 ? depth - 1 : depth);
  }
  return down / tries.length;
}

// Among the close cards: the natural card (or, if it isn't one of them, the
// close card best double dummy), unless another leaves declarer clearly more to
// guess at his next card, or any chance at all to go wrong where that card
// leaves him a sure line (1.32: West's diamond return after the SQ).
function ruleCard(dds, state, close, natural, scores) {
  const key = c => c.suit + c.rank;
  const own = close.find(r => r.g.some(c => key(c) === key(natural)));
  // No natural card among them: the best double dummy, then not the suit the
  // defence is setting up, then the lowest.
  const keep = keptSuit(state);
  const start = own || close.slice().sort((x, y) => scores.get(key(x.c)) - scores.get(key(y.c))
    || (x.c.suit === keep) - (y.c.suit === keep) || RANK_VAL[x.c.rank] - RANK_VAL[y.c.rank])[0];
  let pick = own ? natural : start.c, pickGuess = declarerGuess(dds, state, pick);
  for (const r of close) {
    if (r === start) continue;
    const g2 = declarerGuess(dds, state, r.c);
    if (g2 > pickGuess + HARDER_MARGIN || (pickGuess === 0 && g2 > 0)) { pick = r.c; pickGuess = g2; }
  }
  return pick;
}

// The spot cards (nine and below) of a suit are one choice when they can't
// beat the trick (following suit) or on lead (led low: fourth best is carding):
// which one is only carding, and each guess costs ~24 solves (TYBP 1.27:
// East's H6, H5 and H3 under dummy's HA took seconds).
function mergeSpots(state, groups) {
  const led = state.trick.length ? state.trick[0].suit : null, out = [], spots = {};
  for (const g of groups) {
    const s = g[0].suit;
    if (RANK_VAL[g[0].rank] < RANK_VAL.T && (led ? s === led && !beatsTrick(state, g[0]) : true)) {
      if (spots[s]) spots[s].push(...g); else out.push(spots[s] = [...g]);
    } else out.push(g);
  }
  for (const g of Object.values(spots)) g.sort((x, y) => RANK_VAL[y.rank] - RANK_VAL[x.rank]);
  return out;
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

// The natural card among the double-dummy best (ddDefenderCard's fallback):
//   lead          top of a sequence (the solver lists a group by its top card)
//   second hand   low
//   third hand    high against a hidden fourth hand (lowest of touching cards),
//                 unless partner's card is a sure winner; against dummy fourth,
//                 the cheapest card that beats the trick and dummy's cards
//   fourth hand   the cheapest card that wins
//   otherwise     low; a discard is the lowest non-honour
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
    // In notrump, keep the suit the defence is setting up (New Millennium 11:
    // West, with KT72 left, discards a diamond on dummy's CA, not the S2).
    const keep = keptSuit(state);
    const pool = cards.some(c => c.suit !== keep) ? cards.filter(c => c.suit !== keep) : cards;
    const spots = pool.filter(c => rv(c) < 10 && c.suit !== state.trump);
    return low(spots.length ? spots : pool);
  }
  const unseenTop = topUnseen(state, led);
  const beat = follow.filter(c => beatsTrick(state, c));
  if (pos === 1) {
    // Second hand low. These cards are all double-dummy best, so ducking costs
    // nothing, and taking a sure winner can hand declarer the rest (TYBP 1.32:
    // East's SA on dummy's S2 leaves declarer ten top tricks; ducking leaves
    // him to guess the K or the J, then the diamonds).
    return low(follow);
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
function declarerGuess(dds, state, card, count = 24) {
  const after = cloneState(state);
  applyCard(after, card);
  if (isComplete(after) || sideOf(after.turn) !== sideOf(after.declarer)) return 0;
  const makes = new Map();
  let n = 0, makeable = 0;
  for (const layout of sampleLayouts(after, { count, seed: 7 })) {
    const scores = ddCardScores(dds, withLayout(after, layout), { level: after.contractLevel ?? 0 });
    n++;
    if ([...scores.values()].some(v => v >= 0)) makeable++;
    for (const [k, v] of scores) if (v >= 0) makes.set(k, (makes.get(k) || 0) + 1);
  }
  return n ? (makeable - Math.max(0, ...makes.values())) / n : 0;
}

// Whether `seat` has failed to follow to `suit`.
function shownVoid(state, seat, suit) {
  const hist = state.playHistory || [];
  return hist.some(p => p.seat === seat && p.suit !== suit
    && (hist.find(q => q.trickIndex === p.trickIndex && q.position === 0) || {}).suit === suit);
}

// In notrump, the suit the defender's side opened: the one it is setting up.
function keptSuit(state) {
  const opened = (state.playHistory || [])[0];
  return !state.trump && opened && sideOf(opened.seat) === sideOf(state.turn) ? opened.suit : null;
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

export { ddDefenderCard, naturalDefenderCard, declarerGuess, treeValue };
