// notes.js — per-problem engine notes: how the author expects the computer's seats to play.
//
// A book problem (bp_problems.engine_notes) can carry:
//   {
//     modes:  { declarer: 'dd'|'engine', partner: 'dd'|'engine', defenders: 'dd'|'engine' },
//     script: [ { when: { trick: 2, seat: 'S', trick_so_far: ['♥10'], history: [...] },
//                 play: '♥K', why: '…' } ],
//     …free-text fields (verified, author_assumes) are ignored here
//   }
// selectCard (engine.js) asks scriptCard first, then seatMode, then its own routing.
//
//   modes.declarer   declarer and dummy, when they are computer seats
//   modes.partner    the user's partner, when the user defends alone
//   modes.defenders  both defenders, when the user is declarer
//   'dd'      double dummy: ddDefenderCard for a defender, ddSuggest for declarer's side
//   'engine'  the card-selection engine (select*Card)
// Missing modes keep the old behaviour: defenders 'dd' when the caller passes ddDefence
// (book declarer problems), everything else 'engine'.

import { sideOf, partnerOf, legalMoves } from './game.js';

const SUIT_OF = { '♠': 'S', '♥': 'H', '♦': 'D', '♣': 'C', S: 'S', H: 'H', D: 'D', C: 'C' };
const MODES = new Set(['dd', 'engine']);

// '♥K', 'HK', '♦10', 'DT' → { suit: 'H', rank: 'K' }; anything else → null.
function parseNoteCard(card) {
  const m = String(card ?? '').trim().toUpperCase().match(/^([♠♥♦♣SHDC])\s*(10|[AKQJT2-9])$/u);
  if (!m) return null;
  return { suit: SUIT_OF[m[1]], rank: m[2] === '10' ? 'T' : m[2] };
}

const sameCard = (a, b) => a && b && a.suit === b.suit && a.rank === b.rank;

// Validates the notes and converts card strings. Bad rules are dropped (with a warning)
// rather than thrown, so one typo can't stop a problem from being played.
function normalizeNotes(notes) {
  if (!notes || typeof notes !== 'object') return null;
  const modes = {};
  for (const key of ['declarer', 'partner', 'defenders']) {
    const v = notes.modes?.[key];
    if (v == null) continue;
    if (MODES.has(v)) modes[key] = v;
    else console.warn(`[notes] ignoring modes.${key} = ${JSON.stringify(v)}`);
  }
  const script = [];
  for (const rule of Array.isArray(notes.script) ? notes.script : []) {
    const play = parseNoteCard(rule?.play);
    const w = rule?.when || {};
    const trickSoFar = (w.trick_so_far || []).map(parseNoteCard);
    const history = w.history ? w.history.map(parseNoteCard) : null;
    const seat = w.seat ? String(w.seat).toUpperCase() : null;
    if (!play || trickSoFar.includes(null) || (history && history.includes(null))
        || (seat && !'NESW'.includes(seat)) || (w.trick != null && !(w.trick >= 1 && w.trick <= 13))) {
      console.warn('[notes] ignoring malformed script rule', rule);
      continue;
    }
    script.push({ play, seat, trick: w.trick ?? null, trickSoFar: w.trick_so_far ? trickSoFar : null, history });
  }
  return { modes, script };
}

// The first script rule matching this position whose card is legal for state.turn, else null.
function scriptCard(state, notes) {
  const n = notes?.script ? notes : normalizeNotes(notes);
  if (!n?.script.length) return null;
  const trickNo = state.tricks.length + 1;
  const played = state.playHistory || [];
  const legal = legalMoves(state, state.turn);
  for (const r of n.script) {
    if (r.seat && r.seat !== state.turn) continue;
    if (r.trick != null && r.trick !== trickNo) continue;
    if (r.trickSoFar && (r.trickSoFar.length !== state.trick.length
        || !r.trickSoFar.every((c, i) => sameCard(c, state.trick[i])))) continue;
    if (r.history && (r.history.length > played.length
        || !r.history.every((c, i) => sameCard(c, played[i])))) continue;
    if (legal.some(c => sameCard(c, r.play))) return { suit: r.play.suit, rank: r.play.rank };
  }
  return null;
}

// 'dd' or 'engine' for the computer seat state.turn.
function seatMode(state, userSeats, declarer, notes, { ddDefence = false } = {}) {
  const n = notes?.modes ? notes : normalizeNotes(notes);
  const m = n?.modes || {};
  const turn = state.turn;
  const dummy = partnerOf(declarer);
  const userDeclares = userSeats.has(declarer) || userSeats.has(dummy);
  const turnDefends = sideOf(turn) !== sideOf(declarer);
  if (!turnDefends) return m.declarer || 'engine';
  if (userDeclares) return m.defenders || (ddDefence ? 'dd' : 'engine');
  const userIsPartner = userSeats.size === 1 && userSeats.has(partnerOf(turn));
  if (userIsPartner) return m.partner || 'engine';
  return m.defenders || 'engine';
}

export { normalizeNotes, scriptCard, seatMode, parseNoteCard };
