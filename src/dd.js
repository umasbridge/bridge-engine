// dd.js — the double-dummy solver (../dds, emscripten build of Bo Haglund's DDS) and helpers.
// The solver is loaded on first use; loadSolver() resolves to a Dds instance.

import { SUIT_ORDER, SUITS, IVAL, sideOf, toDealPbn, isComplete } from './game.js';
import { parseDeal } from './lin.js';

let _solverPromise = null;
function loadSolver() {
  if (!_solverPromise)
    _solverPromise = import('../dds/dds-api.js').then(m => m.loadDds().then(mod => new m.Dds(mod)));
  return _solverPromise;
}

function ddSuggest(dds, state) {
  if (!dds) return null;
  const ft = dds.SolveBoardPBN(toDealPbn(state), -1, 3, 0);
  if (!ft || ft.cards === 0) return null;
  let best = -Infinity;
  for (let i = 0; i < ft.cards; i++) if (ft.score[i] > best) best = ft.score[i];
  for (let i = 0; i < ft.cards; i++) {
    if (ft.score[i] === best) return { suit: SUITS[ft.suit[i]], rank: IVAL[ft.rank[i]] };
  }
  return null;
}

// Declarer's final trick count relative to the contract (0 = makes exactly)
// for every legal card of the seat to play, keyed 'SA', 'H9', …
function ddCardScores(dds, state, contractData) {
  const scores = new Map();
  if (!dds || isComplete(state)) return scores;
  // mode=1: always search. mode=0 skips the search when there is only one
  // real choice and returns score -2 instead of a trick count.
  const ft = dds.SolveBoardPBN(toDealPbn(state), -1, 3, 1);
  const declSide = sideOf(state.declarer);
  const declWon  = declSide === 'NS' ? state.nsTricks : state.ewTricks;
  const defWon   = declSide === 'NS' ? state.ewTricks : state.nsTricks;
  const declTurn = sideOf(state.turn) === declSide;
  const target   = contractData?.level ? contractData.level + 6 : 0;
  for (let i = 0; i < ft.cards; i++) {
    const declTotal = declTurn ? declWon + ft.score[i] : 13 - (defWon + ft.score[i]);
    const suit = SUITS[ft.suit[i]];
    scores.set(suit + IVAL[ft.rank[i]], declTotal - target);
    for (let rank = 2; rank < ft.rank[i]; rank++)
      if ((ft.equals[i] >> rank) & 1) scores.set(suit + IVAL[rank], declTotal - target);
  }
  return scores;
}

// Double-dummy tricks table for the deal in a LIN: resTable[strain][seat],
// strain 0-4 = S,H,D,C,NT and seat 0-3 = N,E,S,W.
async function calcDdTable(lin) {
  const dds  = await loadSolver();
  const deal = parseDeal(lin);
  if (!deal?.hands) throw new Error('Could not parse deal from LIN.');
  const cards = 'N:' + ['N', 'E', 'S', 'W'].map(seat => SUIT_ORDER.map(su => deal.hands[seat][su].join('')).join('.')).join(' ');
  return dds.CalcDDTablePBN({ cards });
}

export { loadSolver, ddSuggest, ddCardScores, calcDdTable };
