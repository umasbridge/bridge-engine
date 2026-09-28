// game.js — cards, seats, trick rules and the play state.
// State: { remaining[seat][suit] = ranks, trick, tricks, turn, nsTricks, ewTricks, trump,
//          declarer, contractLevel, contractDoubled, carding, playHistory, … } (see initPlay).

const SUIT_ORDER = ['S', 'H', 'D', 'C'];
const RANK_VAL   = { A:14, K:13, Q:12, J:11, T:10, 9:9, 8:8, 7:7, 6:6, 5:5, 4:4, 3:3, 2:2 };
const NEXT_SEAT  = { N:'E', E:'S', S:'W', W:'N' };
const PREV_SEAT  = { N:'W', E:'N', S:'E', W:'S' };
const SUITS      = ['S','H','D','C'];
const IVAL       = [,,'2','3','4','5','6','7','8','9','T','J','Q','K','A'];
const TRUMP_IDX  = { S:0, H:1, D:2, C:3 };
const SEAT_IDX   = { N:0, E:1, S:2, W:3 };
const SUIT_IDX   = { S:0, H:1, D:2, C:3 };
const RANK_IDX   = { '2':2,'3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'9':9,T:10,J:11,Q:12,K:13,A:14 };
const CARD_ORDER = 'AKQJT98765432';

function sideOf(seat) { return seat === 'N' || seat === 'S' ? 'NS' : 'EW'; }
function partnerOf(seat) { return { N:'S', S:'N', E:'W', W:'E' }[seat]; }

function trickWinner(trick, trump) {
  let best = trick[0];
  for (let i = 1; i < 4; i++) {
    const c = trick[i];
    const bestIsTrump = trump && best.suit === trump;
    const cIsTrump    = trump && c.suit === trump;
    if      (cIsTrump && !bestIsTrump)                                           best = c;
    else if (cIsTrump && bestIsTrump && RANK_VAL[c.rank] > RANK_VAL[best.rank]) best = c;
    else if (!cIsTrump && !bestIsTrump && c.suit === trick[0].suit
             && RANK_VAL[c.rank] > RANK_VAL[best.rank])                         best = c;
  }
  return best.seat;
}

function initPlay({ hands, leader, trump, declarer, contractLevel, contractDoubled, carding }) {
  const remaining = {}, originalRemaining = {};
  for (const seat of ['N','E','S','W']) {
    remaining[seat] = {};
    originalRemaining[seat] = {};
    for (const su of SUIT_ORDER) {
      remaining[seat][su]         = [...(hands[seat][su] || [])];
      originalRemaining[seat][su] = [...(hands[seat][su] || [])];
    }
  }
  return {
    remaining, originalRemaining,
    trick: [], tricks: [],
    turn: leader,
    nsTricks: 0, ewTricks: 0,
    trump: trump ?? null,
    declarer,
    contractLevel:   contractLevel   ?? null,
    contractDoubled: contractDoubled ?? false,
    carding: carding ?? { NS: 'UDCA', EW: 'UDCA' },
    playHistory:  [],
    trickLeader:  leader,
    discardCount: {},
  };
}

function cloneState(state) {
  const remaining = {}, originalRemaining = {};
  for (const seat of ['N','E','S','W']) {
    remaining[seat] = {};
    originalRemaining[seat] = {};
    for (const su of SUIT_ORDER) {
      remaining[seat][su]         = [...state.remaining[seat][su]];
      originalRemaining[seat][su] = [...(state.originalRemaining?.[seat]?.[su] || [])];
    }
  }
  return {
    ...state,
    remaining,
    originalRemaining,
    trick:        state.trick.map(c => ({ ...c })),
    tricks:       state.tricks.map(t => ({ ...t, cards: t.cards.map(c => ({ ...c })) })),
    playHistory:  [...(state.playHistory  || [])],
    discardCount: { ...(state.discardCount || {}) },
  };
}

function applyCard(state, { suit, rank }) {
  const seat     = state.turn;
  const ledSuit  = state.trick.length > 0 ? state.trick[0].suit : null;
  const isDiscard = ledSuit !== null && suit !== ledSuit;
  const trickIndex = state.tricks.length;
  const position   = state.trick.length;
  const leader     = position === 0 ? seat : state.trick[0].seat;

  if (!state.playHistory) state.playHistory = [];
  state.playHistory.push({ seat, suit, rank, isDiscard, leader, trickIndex, position });

  if (isDiscard) {
    if (!state.discardCount) state.discardCount = {};
    state.discardCount[seat] = (state.discardCount[seat] || 0) + 1;
  }
  if (position === 0) state.trickLeader = seat;

  const h = state.remaining[seat][suit];
  h.splice(h.indexOf(rank), 1);
  state.trick.push({ seat, suit, rank });

  if (state.trick.length === 4) {
    const winner = trickWinner(state.trick, state.trump);
    state.tricks.push({ cards: [...state.trick], winner });
    state.trick   = [];
    state.trickLeader = winner;
    sideOf(winner) === 'NS' ? state.nsTricks++ : state.ewTricks++;
    state.turn = winner;
  } else {
    state.turn = NEXT_SEAT[seat];
  }
}

function legalMoves(state, seat) {
  const hand = state.remaining[seat];
  if (!state.trick.length)
    return SUIT_ORDER.flatMap(su => hand[su].map(rank => ({ suit: su, rank })));
  const led    = state.trick[0].suit;
  const follow = hand[led].map(rank => ({ suit: led, rank }));
  return follow.length ? follow : SUIT_ORDER.flatMap(su => hand[su].map(rank => ({ suit: su, rank })));
}

function isLegal(state, { suit, rank }, seat) {
  return legalMoves(state, seat).some(c => c.suit === suit && c.rank === rank);
}

function toDealPbn(state) {
  const handStr = seat => SUIT_ORDER.map(su => {
    const set = new Set(state.remaining[seat][su]);
    return CARD_ORDER.split('').filter(r => set.has(r)).join('');
  }).join('.');
  const ctSuits = [0, 0, 0], ctRanks = [0, 0, 0];
  for (let i = 0; i < Math.min(state.trick.length, 3); i++) {
    ctSuits[i] = SUIT_IDX[state.trick[i].suit];
    ctRanks[i] = RANK_IDX[state.trick[i].rank];
  }
  return {
    trump: state.trump != null ? TRUMP_IDX[state.trump] : 4,
    first: state.trick.length ? SEAT_IDX[state.trick[0].seat] : SEAT_IDX[state.turn],
    currentTrickSuit: ctSuits,
    currentTrickRank: ctRanks,
    remainCards: `N:${handStr('N')} ${handStr('E')} ${handStr('S')} ${handStr('W')}`,
  };
}

function cardsInHand(state, seat) {
  return SUIT_ORDER.flatMap(su => (state.remaining[seat]?.[su] || []).map(rank => ({ suit: su, rank })));
}

function isComplete(state) {
  return state.trick.length === 0 && cardsInHand(state, 'N').length === 0;
}

export {
  SUIT_ORDER, RANK_VAL, NEXT_SEAT, PREV_SEAT, SUITS, IVAL, TRUMP_IDX, SEAT_IDX, SUIT_IDX, RANK_IDX, CARD_ORDER,
  sideOf, partnerOf, trickWinner, initPlay, cloneState, applyCard, legalMoves, isLegal, isComplete,
  toDealPbn, cardsInHand,
};
