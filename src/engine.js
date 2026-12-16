// engine.js — card selection for the computer's seats.
// selectCard(dds, state, userSeats, declarer) picks the computer's card:
//   defending user → partner via selectPartnerCard, declarer/dummy via selectDeclarerCard;
//   otherwise selectAdversaryCard. Heuristic penalties (IPS rules) filter plausible
//   cards; sampled hidden-hand worlds (DD-solved) break ties. No DOM, no UI state.

import {
  SUIT_ORDER, RANK_VAL, IVAL, sideOf, partnerOf,
  cloneState, applyCard, legalMoves, isComplete, toDealPbn, cardsInHand,
} from './game.js';
import { ddSuggest } from './dd.js';
import { ddDefenderCard } from './defence.js';
import { normalizeNotes, scriptCard, seatMode } from './notes.js';

// ── BP interface ─────────────────────────────────────────────────────────────
// The rules (adapted from ips.js) reach the game engine through P().

const BP = {
  RVAL:    RANK_VAL,
  SUITS:   SUIT_ORDER,
  IVAL,
  SEATS:   ['N','E','S','W'],
  toDealPbn,
  cloneState,
  applyCard,
  sideOf,
  partner: partnerOf,
  cardsInHand,
  ddSuggest,
  legalMoves,
};

const P = () => BP;


  let defaultCarding = { NS: 'UDCA', EW: 'UDCA' };
  function normalizeAgreement(value) {
    return String(value || '').toUpperCase() === 'STD' ? 'STD' : 'UDCA';
  }
  function setCardingAgreements(agreements = {}) {
    defaultCarding = {
      NS: normalizeAgreement(agreements.NS ?? defaultCarding.NS),
      EW: normalizeAgreement(agreements.EW ?? defaultCarding.EW),
    };
    return { ...defaultCarding };
  }
  function getCardingAgreements() { return { ...defaultCarding }; }

  // ── IPS rules ─────────────────────────────────────────────────────────────

  function promotesUserCard(state, card, userSeats) {
    const RVAL = P().RVAL;
    const SEATS = P().SEATS;
    // Capturing with a card that wins the current trick is purposeful, not a
    // gratuitous promotion: taking declarer's played honor (and incidentally
    // promoting the next card down) is what winning the trick means. Without
    // this, 4th-hand DA over declarer's DQ is wrongly penalized and ducked.
    if (state.trick.length > 0 && winsCurrentTrick(state, card)) return false;
    // Third hand high on partner's lead: beating the card that is winning
    // either wins the trick or forces declarer's higher card; the defender
    // can't see which (Kantar Test Your Bridge Play 4.2: East's CQ over
    // dummy's C2 when partner may hold the CA).
    // Only while partner's card is winning: over dummy's honour it is a
    // cover, and holding up may be right (Martens VEC 1 board 120).
    if (state.trick.length === 2 && P().sideOf(state.trick[0].seat) === P().sideOf(state.turn)
        && !userSeats.has(state.trick[0].seat)
        && !overtakesCurrentWinner([state.trick[0]], state.trick[1], state.trump)
        && overtakesCurrentWinner(state.trick, card, state.trump)) return false;
    const cardRV = RVAL[card.rank];
    for (const uSeat of userSeats) {
      for (const uRank of state.remaining[uSeat][card.suit]) {
        const uRV = RVAL[uRank];
        if (cardRV <= uRV) continue;
        // Count ALL adversary remaining cards above uRV (cards already played this
        // trick have been removed from remaining by applyCard, so we don't double-count).
        // The card being played is still in remaining and will be the 1 we detect.
        let adversaryAbove = 0;
        for (const seat of SEATS) {
          if (userSeats.has(seat)) continue;
          for (const r of state.remaining[seat][card.suit])
            if (RVAL[r] > uRV) adversaryAbove++;
        }
        if (adversaryAbove === 1) return true;
      }
    }
    return false;
  }

  // Total improvement in declarer-side trick-taking potential caused by
  // removing this defender card. TTP is ordinal within a suit: A=1, K=2,
  // Q=3, and so on among cards still in play. Every user card below `card`
  // moves one place closer to becoming a winner when `card` is spent.
  function userTtpGain(state, card, userSeats) {
    const { RVAL } = P();
    const cardValue = RVAL[card.rank];
    let gain = 0;
    for (const seat of userSeats) {
      for (const rank of state.remaining?.[seat]?.[card.suit] || [])
        if (RVAL[rank] < cardValue) gain++;
    }
    return gain;
  }

  function discardsIntoDeclarerSuit(state, card, userSeats) {
    if (state.trick.length === 0) return false;
    const ledSuit = state.trick[0].suit;
    if (card.suit === ledSuit) return false;
    // Ruffing is not a suit-abandoning discard: these length/guard rules model
    // releasing a SIDE-suit stopper, which does not apply to playing a trump.
    if (state.trump && card.suit === state.trump) return false;
    const SEATS = P().SEATS;
    let userCount = 0, adversaryCount = 0;
    for (const seat of SEATS) {
      const n = state.remaining[seat][card.suit].length;
      if (userSeats.has(seat)) userCount += n; else adversaryCount += n;
    }
    return userCount > adversaryCount;
  }

  // True when a discard abandons a length guard immediately. If the user side
  // owns N consecutive top winners in this suit and also has lower cards, a
  // defender needs more than N cards to retain a stopper after those winners
  // are cashed. Discarding from N+1 cards down to N releases the suit now.
  // Example: user side has AKQxxx; East's Jxxx is a guard, but Jxx is not.
  function unguardsUserSuitOnDiscard(state, card, userSeats) {
    if (state.trick.length === 0) return false;
    const ledSuit = state.trick[0].suit;
    if (card.suit === ledSuit) return false;
    if (state.trump && card.suit === state.trump) return false; // ruffing, not unguarding

    const { RVAL, SEATS } = P();
    const suit = card.suit;
    const ordered = [];
    let userCount = 0;
    for (const seat of SEATS) {
      const isUser = userSeats.has(seat);
      for (const rank of state.remaining[seat][suit]) {
        ordered.push({ rank, isUser });
        if (isUser) userCount++;
      }
    }
    ordered.sort((a, b) => RVAL[b.rank] - RVAL[a.rank]);

    let topUserWinners = 0;
    for (const entry of ordered) {
      if (!entry.isUser) break;
      topUserWinners++;
    }
    if (topUserWinners === 0 || userCount <= topUserWinners) return false;

    const defenderLength = state.remaining[state.turn][suit].length;
    return defenderLength > topUserWinners
      && defenderLength - 1 <= topUserWinners;
  }

  // True when this defender is the only defender still matching the length of
  // a user hand in the discarded suit, and the discard breaks that parity.
  // This is the classic positional length guard in a squeeze: even if the
  // contract is eventually makeable, do not release the long card early when
  // another discard preserves resistance.
  function breaksUserLengthGuardOnDiscard(state, card, userSeats) {
    if (state.trick.length === 0) return false;
    const ledSuit = state.trick[0].suit;
    if (card.suit === ledSuit) return false;
    if (state.trump && card.suit === state.trump) return false; // ruffing, not unguarding
    const { SEATS } = P();
    const maxUserLength = Math.max(0, ...[...userSeats]
      .map(seat => (state.remaining?.[seat]?.[card.suit] || []).length));
    if (maxUserLength < 2) return false;

    const ownLength = (state.remaining?.[state.turn]?.[card.suit] || []).length;
    if (ownLength < maxUserLength || ownLength - 1 >= maxUserLength) return false;

    return SEATS.filter(seat => !userSeats.has(seat) && seat !== state.turn)
      .every(seat => (state.remaining?.[seat]?.[card.suit] || []).length < maxUserLength);
  }

  function overtakesPartnerWinner(state, card, userSeats) {
    if (state.trick.length === 0) return false;
    const RVAL = P().RVAL;
    const ledSuit = state.trick[0].suit;
    if (card.suit !== ledSuit) return false;
    const cardRV = RVAL[card.rank];
    let partnerBest = -1;
    for (const t of state.trick) {
      if (!userSeats.has(t.seat) && t.suit === ledSuit)
        partnerBest = Math.max(partnerBest, RVAL[t.rank]);
    }
    if (partnerBest < 0) return false;
    let userBest = -1;
    for (const t of state.trick) {
      if (userSeats.has(t.seat) && t.suit === ledSuit)
        userBest = Math.max(userBest, RVAL[t.rank]);
    }
    if (!(partnerBest > userBest && cardRV > partnerBest)) return false;

    // Do not protect a merely temporary winner. If a user-side hand still to
    // play can beat partner's card, overtaking is normal third-hand play.
    const playedSeats = new Set(state.trick.map(t => t.seat));
    for (const seat of userSeats) {
      if (playedSeats.has(seat)) continue;
      const hand = state.remaining[seat] || {};
      const legalRanks = (hand[ledSuit] || []).length
        ? (hand[ledSuit] || []).map(rank => ({ suit: ledSuit, rank }))
        : Object.entries(hand).flatMap(([suit, ranks]) => ranks.map(rank => ({ suit, rank })));
      if (legalRanks.some(userCard => overtakesCurrentWinner(state.trick, userCard, state.trump)))
        return false;
    }
    return true;
  }

  // ── Honor-avoidance rule ──────────────────────────────────────────────────

  const HONOR_RANKS = new Set(['A', 'K', 'Q', 'J', 'T']);
  const COVERABLE_HONORS = new Set(['K', 'Q', 'J', 'T']);

  function hasAdjacentBelow(handInSuit, rank) {
    const RVAL = P().RVAL;
    const rv = RVAL[rank];
    if (rv == null || !handInSuit || handInSuit.length === 0) return false;
    return handInSuit.some(r => RVAL[r] === rv - 1);
  }

  // True when the seat that played trick[0] is currently winning the partial trick.
  function partnerIsWinning(trick, partnerSeat, trump) {
    const RVAL = P().RVAL;
    let winner = trick[0];
    for (const t of trick.slice(1)) {
      const wT = trump && winner.suit === trump;
      const tT = trump && t.suit === trump;
      if ((tT && !wT) || (tT === wT && t.suit === winner.suit && RVAL[t.rank] > RVAL[winner.rank]))
        winner = t;
    }
    return winner.seat === partnerSeat;
  }

  // True when `card` would overtake the winner of the partial trick. This is
  // intentionally weaker than winsCurrentTrick: third hand may correctly
  // force fourth hand to spend a higher card even when it cannot win for sure.
  function overtakesCurrentWinner(trick, card, trump) {
    const RVAL = P().RVAL;
    let winner = trick[0];
    for (const t of trick.slice(1)) {
      const winnerIsTrump = !!(trump && winner.suit === trump);
      const tIsTrump = !!(trump && t.suit === trump);
      if ((tIsTrump && !winnerIsTrump)
          || (tIsTrump === winnerIsTrump
              && t.suit === winner.suit
              && RVAL[t.rank] > RVAL[winner.rank]))
        winner = t;
    }
    const winnerIsTrump = !!(trump && winner.suit === trump);
    const cardIsTrump = !!(trump && card.suit === trump);
    if (cardIsTrump !== winnerIsTrump) return cardIsTrump;
    return card.suit === winner.suit && RVAL[card.rank] > RVAL[winner.rank];
  }

  // True when playing an honor is unnecessary given the bridge situation.
  // Exceptions where an honor IS correct (returns false):
  //   • Leading top of a sequence (touching lower card still in hand)
  //   • 2nd hand covering an unsupported honor led by user side
  //   • 3rd hand when partner is NOT already winning (3rd-hand-high to try to win)
  // `suitHasNonHonorCand` pre-computed by selectAdversaryCard.
  // Following suit: `card` beats the trick so far and every card of the suit
  // the player to move can't see (not in his hand or dummy's, not played),
  // and no lower card of his does the same.
  function isCheapestSureWinner(state, card) {
    const { RVAL, partner } = P();
    if (!state.trick.length || card.suit !== state.trick[0].suit || state.trump === card.suit) return false;
    const seat = state.turn, dummy = partner(state.declarer);
    const seen = new Set([...(state.remaining[seat]?.[card.suit] || []),
      ...(seat === dummy ? [] : state.remaining[dummy]?.[card.suit] || []),
      ...(state.playHistory || []).filter(p => p.suit === card.suit).map(p => p.rank),
      ...state.trick.filter(c => c.suit === card.suit).map(c => c.rank)]);
    const unseenTop = Math.max(0, ...'AKQJT98765432'.split('')
      .filter(rank => !seen.has(rank)).map(rank => RVAL[rank]));
    const sure = rank => RVAL[rank] > unseenTop && overtakesCurrentWinner(state.trick, { suit: card.suit, rank }, state.trump);
    if (!sure(card.rank)) return false;
    return !(state.remaining[seat]?.[card.suit] || []).some(rank => RVAL[rank] < RVAL[card.rank] && sure(rank));
  }

  function playsUnnecessaryHonor(state, card, userSeats, suitHasNonHonorCand) {
    if (!HONOR_RANKS.has(card.rank)) return false;
    if (!suitHasNonHonorCand.has(card.suit)) return false;

    const trick = state.trick;
    const hand = (state.remaining || {})[state.turn] || {};
    const handInSuit = hand[card.suit] || [];

    // 1st hand: sequence lead is natural; isolated honor is not.
    if (trick.length === 0)
      return !hasAdjacentBelow(handInSuit, card.rank);

    // 2nd hand (user led): second-hand-low, except cover an unsupported honor.
    if (trick.length === 1 && state.trickLeader && userSeats.has(state.trickLeader)) {
      const ledCard = trick[0];
      if (COVERABLE_HONORS.has(ledCard.rank)) {
        const leaderHand = (state.remaining || {})[state.trickLeader] || {};
        const leaderInSuit = leaderHand[ledCard.suit] || [];
        if (!hasAdjacentBelow(leaderInSuit, ledCard.rank)
            && !promotesUserCard(state, card, userSeats)) return false; // unsupported → cover
      }
      // The cheapest card that beats every card this defender can't see
      // wins for certain: ducking would only let a lower card win (Kantar
      // Test Your Bridge Play 1.18: with KJ8 over dummy's lead and only the
      // D9 unseen, East wins with the DJ).
      if (isCheapestSureWinner(state, card)) return false;
      return true; // second-hand-low otherwise
    }

    // 3rd hand (adversary partner led):
    // Third-hand-high applies when the honor overtakes the current winner,
    // even if partner is temporarily in front: fourth hand may otherwise win
    // cheaply (for example, C5-C2-C6 lets C9 score). An honor that cannot
    // overtake the current winner is still wasted (for example CK under CA).
    if (trick.length === 2 && state.trickLeader && !userSeats.has(state.trickLeader))
      return !overtakesCurrentWinner(trick, card, state.trump);

    // Fourth hand: an honor that takes the trick is purposeful. Without this
    // exception Q was incorrectly penalized in D2-D9-DT-DQ, allowing D7 to
    // concede the trick instead.
    if (trick.length === 3)
      return !winsCurrentTrick(state, card);

    return true;
  }

  // Following suit with an honour (T or higher) that can't win the trick
  // while holding a lower card in the suit.
  function wastesHonorUnderWinner(state, card, suitHasNonHonorCand) {
    if (!state.trick.length || card.suit !== state.trick[0].suit) return false;
    if (!HONOR_RANKS.has(card.rank) || !suitHasNonHonorCand.has(card.suit)) return false;
    return !winsCurrentTrick(state, card) && !overtakesCurrentWinner(state.trick, card, state.trump);
  }

  // With touching honors third hand plays the lowest card that does the job:
  // from Q-J-T over partner's low card, play T rather than Q or J.
  function playsAboveBottomOfSequence(state, card, userSeats) {
    const trick = state.trick;
    if (trick.length !== 2 || !state.trickLeader || userSeats.has(state.trickLeader))
      return false;
    if (!overtakesCurrentWinner(trick, card, state.trump)) return false;
    const { RVAL } = P();
    const hand = state.remaining[state.turn]?.[card.suit] || [];
    const cardRV = RVAL[card.rank];
    return hand.some(rank => RVAL[rank] === cardRV - 1
      && overtakesCurrentWinner(trick, { suit: card.suit, rank }, state.trump));
  }

  function playsBelowThirdHandHigh(state, card, userSeats) {
    const trick = state.trick;
    if (trick.length !== 2 || !state.trickLeader || userSeats.has(state.trickLeader))
      return false;
    const ledSuit = trick[0].suit;
    if (card.suit !== ledSuit) return false;
    // Third-hand high is unnecessary when this low card still guarantees that
    // the partnership wins the trick. Preserve the honor and let partner's
    // existing winner hold.
    if (state.tricks && sideWinsCurrentTrick(state, card)) return false;
    const { RVAL } = P();
    const sufficientHonors = (state.remaining[state.turn]?.[ledSuit] || [])
      .filter(rank => RVAL[rank] >= RVAL.T
        && overtakesCurrentWinner(trick, { suit: ledSuit, rank }, state.trump))
      .sort((a, b) => RVAL[a] - RVAL[b]);
    if (!sufficientHonors.length || RVAL[card.rank] >= RVAL[sufficientHonors[0]]) return false;
    // When dummy plays fourth, third hand only needs to be as high as dummy
    // makes necessary: a lower card that overtakes, with no dummy card between
    // it and our top honour, does the same job (L&R Vol 1 #57: S9 from KJ9
    // under dummy's A4, not the SK).
    const fourth = { N: 'E', E: 'S', S: 'W', W: 'N' }[state.turn];
    if (fourth === P().partner(state.declarer)
        && overtakesCurrentWinner(trick, card, state.trump)) {
      const top = Math.max(...sufficientHonors.map(rank => RVAL[rank]));
      const dummyBetween = (state.remaining[fourth]?.[ledSuit] || [])
        .some(rank => RVAL[rank] > RVAL[card.rank] && RVAL[rank] < top);
      if (!dummyBetween) return false;
    }
    return true;
  }

  // Second hand should cover an unsupported honor when an available card can
  // overtake it. Merely exempting the covering card from honor avoidance is
  // insufficient: a low card could otherwise win on practical-tree traps.
  function missesRequiredHonorCover(state, card, userSeats) {
    const trick = state.trick;
    if (trick.length !== 1 || !state.trickLeader || !userSeats.has(state.trickLeader))
      return false;
    const ledCard = trick[0];
    if (!COVERABLE_HONORS.has(ledCard.rank)) return false;
    const leaderSuit = state.remaining[state.trickLeader]?.[ledCard.suit] || [];
    if (hasAdjacentBelow(leaderSuit, ledCard.rank)) return false;

    const { RVAL } = P();
    const hand = state.remaining[state.turn]?.[ledCard.suit] || [];
    const covering = hand
      .filter(rank => RVAL[rank] > RVAL[ledCard.rank])
      .sort((a, b) => RVAL[a] - RVAL[b]);
    if (!covering.length) return false;
    // Do not force a textbook cover when that cover immediately establishes
    // another visible declarer card. Problem 42: SQ over ST promotes SJ.
    if (promotesUserCard(state, { suit: ledCard.suit, rank: covering[0] }, userSeats))
      return false;
    return card.suit !== ledCard.suit || card.rank !== covering[0];
  }

  // True when leading this suit reveals which finesse to take, removing a declarer guess.
  // Patterns: declarer holds KJ (adversary has A), AQ (adversary has K), AJ (adversary has Q).
  // The leading seat itself must hold the resolving honor — partner holding it doesn't resolve it.
  function resolvesDeclarerGuess(state, card, userSeats, declarer) {
    if (state.trick.length !== 0) return false; // only applies to leads
    const { RVAL, SEATS, partner } = P();
    const dummy = partner(declarer);
    const suit = card.suit;

    // Combined honors held by declarer+dummy in this suit
    const decl = new Set(
      [...(state.remaining[declarer]?.[suit] || []), ...(state.remaining[dummy]?.[suit] || [])]
        .map(r => RVAL[r])
    );
    // Honors held specifically by the seat that is leading
    const leadHand = (state.remaining[state.turn]?.[suit] || []).map(r => RVAL[r]);

    const A = 14, K = 13, Q = 12, J = 11;
    const dHas = rv => decl.has(rv);
    const lHas = rv => leadHand.includes(rv);

    // Declarer has KJ without A — leading seat holds A → reveals which way to finesse
    if (dHas(K) && dHas(J) && !dHas(A) && lHas(A)) return true;
    // Declarer has AQ without K — leading seat holds K → resolves AQ finesse
    if (dHas(A) && dHas(Q) && !dHas(K) && lHas(K)) return true;
    // Declarer has AJ without K or Q — leading seat holds Q → resolves AJ guess
    if (dHas(A) && dHas(J) && !dHas(K) && !dHas(Q) && lHas(Q)) return true;

    return false;
  }

  // Avoid a passive lead into declarer's long, honor-rich suit when partner's
  // honor is surrounded by declarer-side honors. Such a lead often performs
  // declarer's finesse for them. This is only a tie-break among DD-equivalent
  // cards; tactical and setting plays remain protected by DDS.
  function leadsIntoUserLongTenace(state, card, userSeats) {
    if (state.trick.length !== 0) return false;
    const { RVAL, SEATS, partner } = P();
    const suit = card.suit;
    let userLength = 0, defenderLength = 0, userHonors = 0;
    const userRanks = new Set();
    for (const seat of SEATS) {
      for (const rank of state.remaining?.[seat]?.[suit] || []) {
        if (userSeats.has(seat)) {
          userLength++;
          userRanks.add(RVAL[rank]);
          if (RVAL[rank] >= RVAL.J) userHonors++;
        } else defenderLength++;
      }
    }
    if (userLength <= defenderLength || userHonors < 2) return false;

    // Only a tenace that plays after partner can capture his honour: the
    // leader's right-hand opponent must hold a higher card. A tenace in the
    // hand that plays before partner (dummy's KQT2 on West's lead, East's J
    // sitting over it: L&R Vol 1 #67) gives declarer nothing he lacked.
    const partnerSeat = partner(state.turn);
    const behind = { N: 'E', E: 'S', S: 'W', W: 'N' }[partnerSeat];
    const behindRanks = (state.remaining?.[behind]?.[suit] || []).map(rank => RVAL[rank]);
    return (state.remaining?.[partnerSeat]?.[suit] || []).some(rank => {
      const rv = RVAL[rank];
      return rv >= RVAL.T && behindRanks.some(value => value > rv)
        && [...userRanks].some(value => value < rv);
    });
  }

  function ipsPenalty(state, card, userSeats, declarer) {
    return (promotesUserCard(state, card, userSeats) ? 1 : 0)
         + (discardsIntoDeclarerSuit(state, card, userSeats) ? 1 : 0)
         + (unguardsUserSuitOnDiscard(state, card, userSeats) ? 1 : 0)
         + (breaksUserLengthGuardOnDiscard(state, card, userSeats) ? 1 : 0)
         + (overtakesPartnerWinner(state, card, userSeats) ? 1 : 0)
         + (resolvesDeclarerGuess(state, card, userSeats, declarer) ? 1 : 0)
         + (leadsIntoUserLongTenace(state, card, userSeats) ? 1 : 0);
  }

  // ── Partnership carding ──────────────────────────────────────────────────

  function agreementFor(state, seat) {
    const side = P().sideOf(seat);
    return normalizeAgreement(state.carding?.[side] ?? defaultCarding[side]);
  }

  function originalHolding(state, seat, suit) {
    return state.originalRemaining?.[seat]?.[suit]
      || state.remaining?.[seat]?.[suit]
      || [];
  }

  function likesSuit(state, seat, suit) {
    const hand = state.remaining?.[seat]?.[suit] || [];
    const { RVAL } = P();
    const hasProspectiveHonor = hand.some(rank => RVAL[rank] >= RVAL.T);
    const canRuffSoon = !!(state.trump && suit !== state.trump
      && (state.remaining?.[seat]?.[state.trump] || []).length > 0
      && originalHolding(state, seat, suit).length <= 2);
    return hasProspectiveHonor || canRuffSoon;
  }

  // Attitude to partner's honor lead is about a card that can actually help
  // cash the suit, not merely about holding some honor.  In particular, on an
  // ace lead Q/J/T do not justify encouragement: partner needs the king (or a
  // genuine ruffing prospect).  The same sequence logic applies to the other
  // standard honor leads.
  function likesPartnerLeadSuit(state, seat, suit) {
    const hand = state.remaining?.[seat]?.[suit] || [];
    const lead = state.trick?.[0];
    const requestedSupport = { A: 'K', K: 'Q', Q: 'J', J: 'T', T: '9' }[lead?.rank];
    const canRuffSoon = !!(state.trump && suit !== state.trump
      && (state.remaining?.[seat]?.[state.trump] || []).length > 0
      && originalHolding(state, seat, suit).length <= 2);
    return requestedSupport ? hand.includes(requestedSupport) || canRuffSoon
      : likesSuit(state, seat, suit);
  }

  function extremePenalty(card, peers, preferLow) {
    const sameSuit = peers.filter(peer => peer.suit === card.suit);
    if (sameSuit.length < 2) return 0;
    const target = preferLow
      ? Math.min(...sameSuit.map(peer => peer.rankVal))
      : Math.max(...sameSuit.map(peer => peer.rankVal));
    return card.rankVal === target ? 0 : 1;
  }

  function attitudePrefersLow(agreement, encourage) {
    return agreement === 'UDCA' ? encourage : !encourage;
  }

  function countPrefersLow(agreement, even) {
    return agreement === 'UDCA' ? even : !even;
  }

  function priorCountSignals(state, seat, suit, declarer) {
    const dummy = P().partner(declarer);
    return (state.playHistory || []).filter(play => play.seat === seat
      && play.suit === suit && !play.isDiscard
      && (play.leader === declarer || play.leader === dummy));
  }

  function preferredLeadRank(state, seat, suit) {
    const { RVAL } = P();
    const opening = (state.playHistory || []).length === 0;
    const holding = [...(state.remaining?.[seat]?.[suit] || [])]
      .sort((a, b) => RVAL[b] - RVAL[a]);
    if (!holding.length) return null;
    const has = rank => holding.includes(rank);
    const suitContract = !!state.trump;
    const highLevelOrDoubled = (state.contractLevel || 0) >= 5 || state.contractDoubled;

    // Honor leads and their card-request meanings.
    if (suitContract && has('A') && has('K')) {
      if (highLevelOrDoubled) return has('Q') ? 'Q' : 'K';
      return 'A';
    }
    if (!suitContract && has('A') && has('K')) return 'K';
    if (!suitContract && has('Q') && has('J')) return 'Q';
    if (opening && suitContract) {
      for (const rank of ['K', 'Q', 'J', 'T'])
        if (has(rank) && has(IVAL_OR_NULL(RVAL[rank] - 1))) return rank;
    }

    // Returning partner's suit (user's agreement): fourth best of the cards
    // left from four or more, the third (lowest) from three, the higher from
    // two (Kantar Defense #59: C2 from 832).
    if (!opening) {
      const partnerSeat = P().partner(seat);
      const partnerLedSuit = (state.playHistory || []).some(play =>
        play.seat === partnerSeat && play.position === 0 && play.suit === suit);
      // When partner is out of the suit the card is a ruff and suit
      // preference, not count (Kantar Defense #91).
      const partnerVoid = !(state.remaining?.[partnerSeat]?.[suit] || []).length;
      if (partnerLedSuit && !partnerVoid && holding.length >= 2)
        return holding[holding.length === 2 ? 0 : Math.min(3, holding.length - 1)];
    }

    const n = holding.length;
    const hasHonor = holding.some(rank => RVAL[rank] >= RVAL.T);
    if (!suitContract && n === 3)
      return hasHonor ? holding[n - 1] : holding[0]; // low from Hxx; top from 9xx or worse

    const useThirdFifth = suitContract || (state.contractLevel || 0) >= 4;
    const index = useThirdFifth
      ? (n % 2 === 1 ? Math.min(4, n - 1) : Math.min(2, n - 1))
      : (n % 2 === 1 ? Math.min(1, n - 1) : Math.min(3, n - 1));
    return holding[index];
  }

  function IVAL_OR_NULL(value) { return P().IVAL[value] || null; }

  const SUIT_PREFERENCE_ORDER = ['C', 'D', 'H', 'S'];

  // The suit partner asked for with his card in the last trick, which we won
  // and are now on lead after: either we ruffed his lead (his card was suit
  // preference), or we led and won a side suit where continuing was plainly
  // useless (dummy now holds the top card left, or is void and can ruff), so
  // his follow was suit preference (Kantar Defense #79: partner's C2 under
  // the CA, dummy void, asks for diamonds). A middle card is neutral.
  function requestedSuitFromLastRuff(state) {
    if (!state.trump || state.trick.length !== 0 || !state.tricks?.length) return null;
    const last = state.tricks[state.tricks.length - 1];
    if (last.winner !== state.turn || !last.cards?.length) return null;
    const ledSuit = last.cards[0].suit;
    const winningCard = last.cards.find(play => play.seat === last.winner);
    if (!winningCard || ledSuit === state.trump) return null;
    const { RVAL, partner, SEATS } = P();
    if (winningCard.suit !== state.trump) {
      if (last.cards[0].seat !== state.turn) return null;
      const dummySeat = partner(state.declarer);
      const dummyCards = state.remaining?.[dummySeat]?.[ledSuit] || [];
      const top = Math.max(0, ...SEATS.flatMap(seat => (state.remaining?.[seat]?.[ledSuit] || [])
        .map(rank => RVAL[rank])));
      const pointless = dummyCards.length
        ? dummyCards.some(rank => RVAL[rank] === top)
        : (state.remaining?.[dummySeat]?.[state.trump] || []).length > 0;
      if (!pointless) return null;
    }

    const partnerSeat = partner(state.turn);
    const signal = last.cards.find(play => play.seat === partnerSeat);
    if (!signal || signal.suit !== ledSuit && winningCard.suit !== state.trump) return null;
    // Cards that would have beaten our winner were not his to signal with.
    const beats = rank => signal.suit === winningCard.suit && RVAL[rank] > RVAL[winningCard.rank];
    const holdingAtSignal = [...(state.remaining?.[partnerSeat]?.[signal.suit] || []), signal.rank]
      .filter(rank => !beats(rank))
      .sort((a, b) => RVAL[a] - RVAL[b]);
    if (holdingAtSignal.length < 2) return null;
    const lowSignal = signal.rank === holdingAtSignal[0];
    const highSignal = signal.rank === holdingAtSignal[holdingAtSignal.length - 1];
    if (!lowSignal && !highSignal) return null;

    const sideSuits = SUIT_PREFERENCE_ORDER
      .filter(suit => suit !== state.trump && suit !== ledSuit);
    if (sideSuits.length < 2) return null;
    return lowSignal ? sideSuits[0] : sideSuits[sideSuits.length - 1];
  }

  function leadCardingPenalty(state, card) {
    const requestedSuit = requestedSuitFromLastRuff(state);
    const rankPenalty = card.rank === preferredLeadRank(state, state.turn, card.suit) ? 0 : 1;
    return requestedSuit ? (card.suit === requestedSuit ? rankPenalty : 2) : rankPenalty;
  }

  // True when the card is a lead of a side suit that partner is void in and
  // can ruff.
  function givesPartnerRuff(state, card) {
    if (!state.trump || state.trick.length || card.suit === state.trump) return false;
    const mate = P().partner(state.turn);
    return !(state.remaining?.[mate]?.[card.suit] || []).length
      && (state.remaining?.[mate]?.[state.trump] || []).length > 0;
  }

  // True when `seat` holds the highest card still out in `suit`.
  function holdsTopCard(state, seat, suit) {
    const { RVAL, SEATS } = P();
    const mine = state.remaining?.[seat]?.[suit] || [];
    if (!mine.length) return false;
    const myTop = Math.max(...mine.map(rank => RVAL[rank]));
    return SEATS.every(other => other === seat
      || (state.remaining?.[other]?.[suit] || []).every(rank => RVAL[rank] < myTop));
  }

  // Returns null when this is not a suit-preference situation. Otherwise low
  // asks for the lower-ranking remaining side suit and high for the higher,
  // independent of STD/UDCA.
  function suitPreferencePenalty(state, card, peers) {
    if (!state.trump) return null;
    const { partner } = P();
    const partnerSeat = partner(state.turn);
    if (state.trick.some(play => play.seat === partnerSeat)) return null;

    const signalSuit = state.trick.length ? state.trick[0].suit : card.suit;
    const partnerHand = state.remaining?.[partnerSeat] || {};
    if ((partnerHand[signalSuit] || []).length > 0
        || (partnerHand[state.trump] || []).length === 0) return null;

    const prefersLower = suitPreferenceLow(state, signalSuit);
    return prefersLower == null ? null : extremePenalty(card, peers, prefersLower);
  }

  // Which of the two side suits (not trumps, not `signalSuit`) the player to
  // move wants partner to lead: true = the lower, false = the higher, null =
  // no clear preference. A sure entry (the top card left in the suit) decides
  // first: it lets partner put us in (Kantar Defense #61: give the ruff with
  // the D7, asking for a heart to the HA). Then a suit we like.
  function suitPreferenceLow(state, signalSuit) {
    const sideSuits = SUIT_PREFERENCE_ORDER
      .filter(suit => suit !== state.trump && suit !== signalSuit);
    if (sideSuits.length !== 2) return null;
    const [lowerSuit, higherSuit] = sideSuits;
    const entryLower = holdsTopCard(state, state.turn, lowerSuit);
    const entryHigher = holdsTopCard(state, state.turn, higherSuit);
    if (entryLower !== entryHigher) return entryLower;
    const likesLower = likesSuit(state, state.turn, lowerSuit);
    const likesHigher = likesSuit(state, state.turn, higherSuit);
    return likesLower === likesHigher ? null : likesLower;
  }

  // Partner has led and wins this trick, and continuing the suit is plainly
  // useless to both defenders: after the trick dummy holds the top card left
  // in the suit, or dummy is void and can ruff. Then third hand's card is
  // suit preference, not attitude (Kantar Defense #62: S9 under the SA with
  // dummy's KQ103, asking for diamonds). Suit contracts only.
  function continuationPointless(state, declarer) {
    const { partner, RVAL, SEATS } = P();
    const trick = state.trick;
    if (!state.trump || !trick.length || trick[0].seat !== partner(state.turn)) return false;
    const ledSuit = trick[0].suit;
    if (ledSuit === state.trump) return false;
    const dummySeat = partner(declarer);
    const dummyPlayed = trick.some(play => play.seat === dummySeat);
    const dummyCards = state.remaining?.[dummySeat]?.[ledSuit] || [];
    const lead = trick[0];
    // Partner must be winning, and dummy (if still to play) unable to beat him.
    if (!partnerIsWinning(trick, lead.seat, state.trump)) return false;
    if (!dummyPlayed && (!dummyCards.length
        || dummyCards.some(rank => RVAL[rank] > RVAL[lead.rank]))) return false;
    const dummyAfter = dummyPlayed ? dummyCards.length : dummyCards.length - 1;
    const dummyTrumps = (state.remaining?.[dummySeat]?.[state.trump] || []).length;
    if (dummyAfter <= 0) return dummyTrumps > 0;
    const top = Math.max(...SEATS.flatMap(seat => (state.remaining?.[seat]?.[ledSuit] || [])
      .map(rank => RVAL[rank])));
    return dummyCards.some(rank => RVAL[rank] === top);
  }

  // Attitude by search: signal what we want partner to do next. Finish the
  // trick with a low card from us and DD-best play after; if partner then
  // wins, compare his best continuation of the led suit with his best switch.
  // Returns { encourage } when one is strictly better DD, else null (the
  // likesPartnerLeadSuit heuristic decides). Kantar Defense #85: discourage
  // spades holding the SK because a diamond ruff is better.
  function attitudeAdvice(dds, state, declarer) {
    const { cloneState, applyCard, partner, toDealPbn, SUITS, RVAL } = P();
    const trick = state.trick;
    if (!dds || !trick.length || trick[0].seat !== partner(state.turn)) return null;
    const ledSuit = trick[0].suit;
    const mine = state.remaining?.[state.turn]?.[ledSuit] || [];
    if (!mine.length) return null;
    const sim = cloneState(state);
    const low = mine.reduce((a, b) => RVAL[a] < RVAL[b] ? a : b);
    applyCard(sim, { suit: ledSuit, rank: low });
    while (sim.trick.length) {
      const card = ddSuggest(dds, sim);
      if (!card) return null;
      applyCard(sim, card);
    }
    if (sim.turn !== partner(state.turn) || isComplete(sim)) return null;
    const ft = dds.SolveBoardPBN(toDealPbn(sim), -1, 3, 1);
    if (!ft || !ft.cards) return null;
    let cont = -Infinity, other = -Infinity, contCard = null, otherCards = [];
    for (let i = 0; i < ft.cards; i++) {
      const card = { suit: SUITS[ft.suit[i]], rank: P().IVAL[ft.rank[i]] };
      if (card.suit === ledSuit) {
        if (ft.score[i] > cont) { cont = ft.score[i]; contCard = card; }
      } else if (ft.score[i] > other) { other = ft.score[i]; otherCards = [card]; }
      else if (ft.score[i] === other) otherCards.push(card);
    }
    if (cont === -Infinity || other === -Infinity) return null;
    if (cont !== other) return { encourage: cont > other };
    // DD tie: prefer what leaves declarer the worse chances from his view.
    if (sim.contractLevel == null) return null;
    const contRate = declarerSuccessRate(dds, sim, contCard, declarer);
    const otherRate = Math.min(...otherCards.map(card => declarerSuccessRate(dds, sim, card, declarer) ?? 1));
    if (contRate == null || contRate === otherRate) return null;
    return { encourage: contRate < otherRate };
  }

  // Present count (user's agreement): in a suit our side has already led,
  // high-low with an even number of cards left, lowest with an odd number.
  // Used for later discards and when partner returns our suit (Kantar Defense
  // #41: C3 discard from QJT53; #95: D8 from T876).
  function presentCountPenalty(state, card, peers) {
    const { RVAL } = P();
    const agreement = agreementFor(state, state.turn);
    const left = (state.remaining?.[state.turn]?.[card.suit] || []).length;
    const preferLow = countPrefersLow(agreement, left % 2 === 0);
    const spots = peers.filter(peer => peer.suit === card.suit && RVAL[peer.rank] < RVAL.T);
    const honorSignalPenalty = RVAL[card.rank] >= RVAL.T && spots.length ? 2 : 0;
    return honorSignalPenalty + extremePenalty(card, spots.length ? spots : peers, preferLow);
  }

  function sideLedSuit(state, seat, suit) {
    const mate = P().partner(seat);
    return (state.playHistory || []).some(play => play.position === 0 && play.suit === suit
      && (play.seat === seat || play.seat === mate));
  }

  function cardingPenalty(state, card, peers, declarer, advice = null) {
    const { sideOf, partner, RVAL } = P();
    if (sideOf(state.turn) === sideOf(declarer)) return 0;
    const agreement = agreementFor(state, state.turn);
    const trick = state.trick;

    const suitPreference = suitPreferencePenalty(state, card, peers);
    if (suitPreference != null) return suitPreference;

    if (trick.length === 0) return leadCardingPenalty(state, card);

    const ledSuit = trick[0].suit;
    const isDiscard = card.suit !== ledSuit;
    const partnerLed = state.trickLeader === partner(state.turn);
    const declarerLed = state.trickLeader === declarer || state.trickLeader === partner(declarer);

    // First discard is attitude. Prefer a suit with a real prospect, then use
    // the selected partnership's high/low encoding within that suit.
    if (isDiscard && ((state.discardCount?.[state.turn] || 0) > 0
        || sideLedSuit(state, state.turn, card.suit))) {
      // Later discards, and discards in a suit our side has led (its attitude
      // is known already), show present count. The suit choice is not a signal.
      return presentCountPenalty(state, card, peers);
    }
    if (isDiscard && (state.discardCount?.[state.turn] || 0) === 0) {
      const likedSuits = new Set(peers.filter(peer => likesSuit(state, state.turn, peer.suit))
        .map(peer => peer.suit));
      const encourage = likesSuit(state, state.turn, card.suit);
      const suitPenalty = likedSuits.size && !encourage ? 1 : 0;
      const sameSuitCount = peers.filter(peer => peer.suit === card.suit).length;
      const anotherSuitCanSignal = peers.some(peer => peer.suit !== card.suit
        && peers.filter(other => other.suit === peer.suit).length > 1);
      const clarityPenalty = sameSuitCount < 2 && anotherSuitCanSignal ? 1 : 0;
      const honorSignalPenalty = RVAL[card.rank] >= RVAL.T
        && peers.some(peer => RVAL[peer.rank] < RVAL.T) ? 2 : 0;
      return suitPenalty + clarityPenalty + honorSignalPenalty
        + extremePenalty(card, peers, attitudePrefersLow(agreement, encourage));
    }

    if (!isDiscard && partnerLed) {
      // Third hand who cannot beat dummy's card, when dummy has nothing above
      // the jack in the suit, gives count rather than attitude (Kantar TYP #40:
      // S7 from 73 under dummy's S9). Otherwise attitude.
      const dummySeat = partner(declarer);
      const dummyPlay = trick.length === 2 && trick[1].seat === dummySeat ? trick[1] : null;
      if (dummyPlay && dummyPlay.suit === ledSuit) {
        const mine = state.remaining?.[state.turn]?.[ledSuit] || [];
        const dummyHolding = [...(state.remaining?.[dummySeat]?.[ledSuit] || []), dummyPlay.rank];
        const dummyWinning = !partnerIsWinning(trick, partner(state.turn), state.trump);
        const cannotBeat = mine.every(rank => RVAL[rank] < RVAL[dummyPlay.rank]);
        const dummyNoHighHonor = dummyHolding.every(rank => RVAL[rank] <= RVAL.J);
        if (dummyWinning && cannotBeat && dummyNoHighHonor) {
          const even = originalHolding(state, state.turn, ledSuit).length % 2 === 0;
          const preferLow = countPrefersLow(agreement, even);
          const spots = peers.filter(peer => peer.suit === ledSuit && RVAL[peer.rank] < RVAL.T)
            .map(peer => peer.rankVal).sort((x, y) => y - x);
          if (!preferLow && even && spots.length >= 4)
            return card.rankVal === spots[1] ? 0 : 1;
          return extremePenalty(card, peers, preferLow);
        }
      }
      // In high-level contracts (4x doubled or 5+), K from AK or Q from AKQ
      // asks for count (user's agreement; matches preferredLeadRank).
      const lead = trick[0];
      const leaderHolding = [...(state.remaining?.[lead.seat]?.[ledSuit] || []), lead.rank];
      const highLevel = (state.contractLevel || 0) >= 5
        || ((state.contractLevel || 0) === 4 && state.contractDoubled);
      const asksCount = highLevel && !!state.trump
        && ((lead.rank === 'K' && leaderHolding.includes('A'))
          || (lead.rank === 'Q' && leaderHolding.includes('A') && leaderHolding.includes('K')));
      if (asksCount) {
        const even = originalHolding(state, state.turn, ledSuit).length % 2 === 0;
        const preferLow = countPrefersLow(agreement, even);
        const spots = peers.filter(peer => peer.suit === ledSuit && RVAL[peer.rank] < RVAL.T)
          .map(peer => peer.rankVal).sort((x, y) => y - x);
        if (!preferLow && even && spots.length >= 4)
          return card.rankVal === spots[1] ? 0 : 1;
        return extremePenalty(card, peers, preferLow);
      }
      // Partner returns the suit I led first: present count.
      const firstLeader = (state.playHistory || []).find(play => play.position === 0
        && play.suit === ledSuit)?.seat;
      if (firstLeader === state.turn && trick[0].seat !== state.turn)
        return presentCountPenalty(state, card, peers);
      if (continuationPointless(state, declarer)) {
        const prefersLower = suitPreferenceLow(state, ledSuit);
        if (prefersLower != null) {
          const honorSignalPenalty = RVAL[card.rank] >= RVAL.T
            && peers.some(peer => peer.suit === ledSuit && RVAL[peer.rank] < RVAL.T) ? 2 : 0;
          return honorSignalPenalty + extremePenalty(card,
            peers.filter(peer => RVAL[peer.rank] < RVAL.T || !honorSignalPenalty), prefersLower);
        }
      }
      const encourage = advice?.encourage ?? likesPartnerLeadSuit(state, state.turn, ledSuit);
      let penalty = extremePenalty(card, peers,
        attitudePrefersLow(agreement, encourage));
      // Do not spend an honor merely as an attitude signal when a spot card is
      // available. Honors required to overtake are genuine plays, not signals.
      if (RVAL[card.rank] >= RVAL.T
          && !overtakesCurrentWinner(trick, card, state.trump)
          && peers.some(peer => peer.suit === ledSuit && RVAL[peer.rank] < RVAL.T))
        penalty += 2;
      return penalty;
    }

    if (!isDiscard && declarerLed) {
      const even = originalHolding(state, state.turn, ledSuit).length % 2 === 0;
      const prior = priorCountSignals(state, state.turn, ledSuit, declarer).length;
      const preferLow = prior % 2 === 0
        ? countPrefersLow(agreement, even)
        : !countPrefersLow(agreement, even);
      const honorSignalPenalty = RVAL[card.rank] >= RVAL.T
        && peers.some(peer => peer.suit === ledSuit && RVAL[peer.rank] < RVAL.T)
        ? 2 : 0;
      // High-low from four or more spot cards starts with the second highest,
      // keeping the top spot (Kantar Defense #44: S5 from 9542).
      const spots = peers.filter(peer => peer.suit === ledSuit && RVAL[peer.rank] < RVAL.T)
        .map(peer => peer.rankVal).sort((x, y) => y - x);
      if (!preferLow && even && spots.length >= 4 && prior === 0)
        return honorSignalPenalty + (card.rankVal === spots[1] ? 0 : 1);
      return honorSignalPenalty + extremePenalty(card, peers, preferLow);
    }
    return 0;
  }

  // True when playing `card` wins the current trick for certain — no remaining player can beat it.
  // Considers must-follow-suit and ruff rules. No DDS call needed.
  function winsCurrentTrick(state, card) {
    const { RVAL, SEATS } = P();
    const trump = state.trump || null;
    const ledSuit = state.trick.length > 0 ? state.trick[0].suit : card.suit;
    const cardRV = RVAL[card.rank];
    const cardIsTrump = !!(trump && card.suit === trump);
    const cardInLedSuit = card.suit === ledSuit;

    // Check C beats all cards already in the trick
    for (const t of state.trick) {
      const tIsTrump = !!(trump && t.suit === trump);
      const tRV = RVAL[t.rank];
      if (!cardIsTrump && tIsTrump) return false;                               // trump already played beats C
      if (cardIsTrump && tIsTrump && tRV > cardRV) return false;               // higher trump beats C
      if (!cardIsTrump && !tIsTrump && t.suit === ledSuit && !cardInLedSuit) return false; // off-suit C loses to led suit
      if (!cardIsTrump && !tIsTrump && t.suit === ledSuit && cardInLedSuit && tRV > cardRV) return false; // higher led-suit card beats C
    }

    // Check no remaining player can beat C
    const playedSeats = new Set([...state.trick.map(t => t.seat), state.turn]);
    for (const seat of SEATS) {
      if (playedSeats.has(seat)) continue;
      const hand = state.remaining[seat] || {};
      const inLed = hand[ledSuit] || [];
      const inTrump = trump ? (hand[trump] || []) : [];

      if (inLed.length > 0) {
        // Must follow led suit
        if (cardInLedSuit && inLed.some(r => RVAL[r] > cardRV)) return false; // higher led-suit card
        if (!cardInLedSuit && !cardIsTrump) return false;                       // any led-suit card beats a discard
        // If C is trump: following led suit can't beat a trump — OK
      } else {
        // Void in led suit — can ruff or discard
        if (cardIsTrump && inTrump.some(r => RVAL[r] > cardRV)) return false;  // higher trump beats C
        if (!cardIsTrump && inTrump.length > 0) return false;                   // any ruff beats non-trump C
      }
    }
    return true;
  }

  function winsSettingTrick(state, card, declarer) {
    if (state.contractLevel == null || !winsCurrentTrick(state, card)) return false;
    const defenderTricks = P().sideOf(declarer) === 'NS' ? state.ewTricks : state.nsTricks;
    return defenderTricks + 1 >= 8 - state.contractLevel;
  }

  // A defender on lead with established winners and no other way back in
  // for either defender
  // cashes them: switching risks never regaining the lead (Martens VEC 1
  // board 6: South, with the SAQ good and no outside entry, runs the spades).
  // Only on a lead, in a suit our side has led, that declarer and dummy
  // can't ruff.
  function cashesWinnersWithoutEntry(state, card, declarer) {
    if (state.trick.length || P().sideOf(state.turn) === P().sideOf(declarer)) return false;
    const { RVAL, SEATS } = P();
    const seat = state.turn;
    const others = SEATS.filter(s => s !== seat);
    const isTop = (suit, rank) => others.every(s =>
      (state.remaining[s]?.[suit] || []).every(r => RVAL[r] < RVAL[rank]));
    if (card.suit === state.trump || !isTop(card.suit, card.rank)) return false;
    // Established: a suit our side has led before (set up by attack).
    if (!(state.playHistory || []).some(play => play.position === 0 && play.suit === card.suit
        && P().sideOf(play.seat) === P().sideOf(seat))) return false;
    if (state.trump) {
      const dummy = P().partner(declarer);
      for (const s of [declarer, dummy])
        if (!(state.remaining[s]?.[card.suit] || []).length) return false;
    }
    // No entry: neither defender holds a sure winner in another suit.
    const topIn = (holder, suit) => (state.remaining[holder]?.[suit] || []).some(rank =>
      SEATS.filter(s => s !== holder).every(s =>
        (state.remaining[s]?.[suit] || []).every(r => RVAL[r] < RVAL[rank])));
    return !['S', 'H', 'D', 'C'].some(suit => suit !== card.suit
      && (topIn(seat, suit) || topIn(P().partner(seat), suit)));
  }

  // True when this defender can win the current trick personally, retain the
  // lead, and then lead a side suit that partner can ruff for the setting
  // trick. This is different from merely guaranteeing that the partnership
  // wins the current trick: the entry may need to be in this particular hand.
  function winsThenGivesSettingRuff(state, card, declarer) {
    if (state.contractLevel == null || !state.trump || state.trick.length === 0
        || !winsCurrentTrick(state, card)) return false;

    const { cloneState, applyCard, legalMoves, partner, sideOf, RVAL, SEATS } = P();
    const winningSeat = state.turn;
    const defendingSide = sideOf(winningSeat);
    if (defendingSide === sideOf(declarer)) return false;
    const partnerSeat = partner(winningSeat);
    const defenderTricks = sideOf(declarer) === 'NS' ? state.ewTricks : state.nsTricks;
    const tricksToSet = 8 - state.contractLevel;
    if (defenderTricks + 2 < tricksToSet) return false;

    const afterCard = cloneState(state);
    applyCard(afterCard, { suit: card.suit, rank: card.rank });

    function hasCertainRuff(position) {
      const completed = position.tricks?.[position.tricks.length - 1];
      if (!completed || completed.winner !== winningSeat || position.turn !== winningSeat)
        return false;
      const partnerTrumps = position.remaining?.[partnerSeat]?.[position.trump] || [];
      if (!partnerTrumps.length) return false;
      const partnerTopTrump = Math.max(...partnerTrumps.map(rank => RVAL[rank]));

      return Object.keys(position.remaining[winningSeat] || {}).some(suit => {
        if (suit === position.trump || !(position.remaining[winningSeat]?.[suit] || []).length)
          return false;
        if ((position.remaining[partnerSeat]?.[suit] || []).length) return false;

        // Every opponent must either follow suit or be unable to overruff
        // partner's highest trump.
        return SEATS.filter(seat => sideOf(seat) !== defendingSide).every(seat => {
          if ((position.remaining?.[seat]?.[suit] || []).length) return true;
          return !(position.remaining?.[seat]?.[position.trump] || [])
            .some(rank => RVAL[rank] > partnerTopTrump);
        });
      });
    }

    function canArrange(position) {
      if (position.trick.length === 0) return hasCertainRuff(position);
      const moves = legalMoves(position, position.turn);
      if (!moves.length) return false;
      const results = moves.map(move => {
        const next = cloneState(position);
        applyCard(next, move);
        return canArrange(next);
      });
      return sideOf(position.turn) === defendingSide
        ? results.some(Boolean)
        : results.every(Boolean);
    }
    return canArrange(afterCard);
  }

  // Whether this play guarantees that the partnership—not necessarily this
  // particular card—wins the current trick against every legal continuation.
  // This avoids confusing "play an overtaking card" with "preserve the trick"
  // when partner is already winning.
  function sideWinsCurrentTrick(state, card) {
    if (state.trick.length === 0) return false;
    const { cloneState, applyCard, legalMoves, sideOf } = P();
    const targetSide = sideOf(state.turn);
    const clone = cloneState(state);
    applyCard(clone, { suit: card.suit, rank: card.rank });

    function everyContinuationWins(position) {
      if (position.trick.length === 0) {
        const completed = position.tricks[position.tricks.length - 1];
        return !!completed && sideOf(completed.winner) === targetSide;
      }
      const moves = legalMoves(position, position.turn);
      return moves.length > 0 && moves.every(move => {
        const next = cloneState(position);
        applyCard(next, move);
        return everyContinuationWins(next);
      });
    }
    return everyContinuationWins(clone);
  }

  // ── Adversary selection ───────────────────────────────────────────────────

  // DDS protects any line that can defeat the contract. If perfect defense
  // cannot set the contract, the practical search may also consider cards one
  // DD trick below best: conceding an overtrick can be worthwhile when it
  // creates a realistic chance for declarer to go down (a bridge "swindle").
  const PRACTICAL_CONFIG = Object.freeze({
    userDecisionDepth: 3,
    futureDiscount: 0.6,
    lossStepValue: 0.5,
    maxSolvesPerCandidate: 12,
    maxOptimalBranches: 2,
    maxDeepCandidates: 4,
    // Conceding a DD trick for a speculative declarer trap: disabled. In the
    // book corpus every such swindle was wrong (9 dd-decisive cases, e.g.
    // Kantar TYP #5: cash the CA rather than lead a spade), because the trap
    // search over-counts declarer "mistakes". Re-enable only with a trap
    // measure that models what a real declarer would do.
    maxSwindleDdLoss: 0,
  });

  // Small, deterministic imperfect-information sample. One DDS call scores
  // every candidate in a sampled world, so this is a world budget rather than
  // a candidates × worlds budget. The seed contains only information visible to
  // the acting player; changing the actual hidden split therefore cannot change
  // the generated sample.
  const BELIEF_CONFIG = Object.freeze({
    maxWorlds: 8,
    maxAttempts: 240,
  });

  function cardKey(card) { return card.suit + card.rank; }

  function visibleSeatsFor(state, actor) {
    const { partner } = P();
    const declarer = state.declarer;
    const dummy = state.dummy || partner(declarer);
    if (actor === declarer || actor === dummy) return new Set([declarer, dummy]);
    // Dummy is exposed only after the opening lead.
    return new Set((state.playHistory || []).length || state.trick.length
      ? [actor, dummy]
      : [actor]);
  }

  function publicVoids(state) {
    const voids = Object.fromEntries(P().SEATS.map(seat => [seat, new Set()]));
    for (const play of state.playHistory || []) {
      if (!play.isDiscard) continue;
      const trick = (state.tricks || [])[play.trickIndex];
      const ledSuit = trick?.cards?.[0]?.suit
        || (play.trickIndex === (state.tricks || []).length ? state.trick?.[0]?.suit : null);
      if (ledSuit) voids[play.seat].add(ledSuit);
    }
    return voids;
  }

  function beliefSeed(state, actor, visible, hidden, pool) {
    const visibleCards = [...visible].sort().map(seat =>
      seat + ':' + P().SUITS.map(suit => (state.remaining?.[seat]?.[suit] || []).join('')).join('.'));
    const publicPlay = (state.playHistory || []).map(p => p.seat + p.suit + p.rank).join('');
    const counts = hidden.map(seat => seat + P().cardsInHand(state, seat).length).join('');
    const text = [actor, state.turn, state.trump || 'N', publicPlay, counts,
      visibleCards.join('|'), [...pool].sort().join('')].join('#');
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function seededRandom(seed) {
    let value = seed >>> 0;
    return () => {
      value += 0x6D2B79F5;
      let t = value;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffled(items, random) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function sampleHiddenWorlds(state, actor, limit = BELIEF_CONFIG.maxWorlds) {
    const { SEATS, SUITS, cloneState, cardsInHand } = P();
    const visible = visibleSeatsFor(state, actor);
    const hidden = SEATS.filter(seat => !visible.has(seat));
    if (hidden.length < 2 || limit <= 0) return [cloneState(state)];

    const capacities = Object.fromEntries(hidden.map(seat => [seat, cardsInHand(state, seat).length]));
    const pool = hidden.flatMap(seat => cardsInHand(state, seat)
      .map(card => ({ suit: card.suit, rank: card.rank })))
      .sort((a, b) => cardKey(a).localeCompare(cardKey(b)));
    const voids = publicVoids(state);
    const random = seededRandom(beliefSeed(state, actor, visible, hidden,
      pool.map(cardKey)));
    const worlds = [];
    const seen = new Set();

    for (let attempt = 0; attempt < BELIEF_CONFIG.maxAttempts && worlds.length < limit; attempt++) {
      const allocation = Object.fromEntries(hidden.map(seat => [seat, []]));
      const remaining = { ...capacities };
      let failed = false;
      for (const card of shuffled(pool, random)) {
        const eligible = hidden.filter(seat => remaining[seat] > 0 && !voids[seat].has(card.suit));
        if (!eligible.length) { failed = true; break; }
        // Prefer the seat with most capacity left, randomizing exact ties.
        const maxLeft = Math.max(...eligible.map(seat => remaining[seat]));
        const choices = eligible.filter(seat => remaining[seat] === maxLeft);
        const seat = choices[Math.floor(random() * choices.length)];
        allocation[seat].push(card);
        remaining[seat]--;
      }
      if (failed || hidden.some(seat => remaining[seat] !== 0)) continue;

      const signature = hidden.map(seat => seat + ':' + allocation[seat]
        .map(cardKey).sort().join(',')).join('|');
      if (seen.has(signature)) continue;
      seen.add(signature);

      const world = cloneState(state);
      for (const seat of hidden) {
        world.remaining[seat] = Object.fromEntries(SUITS.map(suit => [suit,
          allocation[seat].filter(card => card.suit === suit).map(card => card.rank)
            .sort((a, b) => P().RVAL[b] - P().RVAL[a])
        ]));
      }
      worlds.push(world);
    }
    return worlds.length ? worlds : [cloneState(state)];
  }

  function scoreInFutureTricks(ft, card) {
    const { SUITS, RVAL } = P();
    const rv = RVAL[card.rank];
    for (let i = 0; i < ft.cards; i++) {
      if (SUITS[ft.suit[i]] !== card.suit) continue;
      if (ft.rank[i] === rv || ((ft.equals[i] >> rv) & 1)) return ft.score[i];
    }
    return null;
  }

  function evaluateBeliefCandidates(dds, state, candidates, actor = state.turn) {
    const worlds = sampleHiddenWorlds(state, actor);
    const values = new Map(candidates.map(card => [cardKey(card), []]));
    for (const world of worlds) {
      const ft = dds.SolveBoardPBN(P().toDealPbn(world), -1, 3, 0);
      for (const card of candidates) {
        const score = scoreInFutureTricks(ft, card);
        if (score != null) values.get(cardKey(card)).push(score);
      }
    }
    return new Map(candidates.map(card => {
      const scores = values.get(cardKey(card));
      return [cardKey(card), {
        expected: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : -Infinity,
        worst: scores.length ? Math.min(...scores) : -Infinity,
        scores,
        worlds: worlds.length,
      }];
    }));
  }

  // How easy does a defensive card leave declarer's task? After the card,
  // sample the hidden defender hands from DECLARER's point of view and count
  // the layouts where the contract still makes double-dummy. Declarer cannot
  // see the defenders' cards, so a card after which the contract makes in
  // every layout he must consider leaves him nothing to get wrong, while one
  // that makes only in some layouts forces him to guess or find a squeeze.
  // SSQ 27: after a heart return dummy ruffs and the slam makes everywhere;
  // after the trump return it makes only where the squeeze or a break works.
  const DECLARER_VIEW_CONFIG = Object.freeze({ worlds: 16 });

  function declarerSuccessRate(dds, state, card, declarer) {
    const { cloneState, applyCard, toDealPbn, sideOf } = P();
    const after = cloneState(state);
    applyCard(after, card);
    if (isComplete(after) || after.contractLevel == null) return null;
    const declSide = sideOf(declarer);
    const target = after.contractLevel + 6;
    const worlds = sampleHiddenWorlds(after, declarer, DECLARER_VIEW_CONFIG.worlds);
    // When the declaring side plays next it must pick one card for all the
    // layouts it cannot tell apart, so its chance is that of its best single
    // card across the worlds, not the DD-best card in each world (L&R Vol 1
    // #67: on a diamond into KQT2 dummy plays the same card wherever the DJ
    // is). Only on a trick a defender led: on its own lead the declaring
    // side has already chosen its line (dummy's DQ led toward A6 is meant to
    // run; Test Your Bridge Technique #33), so DD per world is used there,
    // as it is when a defender plays next.
    const declToMove = sideOf(after.turn) === declSide && after.trick.length > 0
      && sideOf(after.trick[0].seat) !== declSide;
    const makesByCard = new Map();
    let makes = 0, solved = 0;
    for (const world of worlds) {
      // mode 1: always search (mode 0 returns -2 when only one card is legal).
      const ft = dds.SolveBoardPBN(toDealPbn(world), -1, 3, 1);
      if (!ft || !ft.cards) continue;
      solved++;
      const declWon = declSide === 'NS' ? world.nsTricks : world.ewTricks;
      const defWon = declSide === 'NS' ? world.ewTricks : world.nsTricks;
      if (declToMove) {
        for (const option of expandFutureTricks(ft))
          if (declWon + option.score >= target) {
            const key = option.suit + option.rank;
            makesByCard.set(key, (makesByCard.get(key) || 0) + 1);
          }
        continue;
      }
      // Best score for the side to move, as a declarer trick total.
      let best = -Infinity;
      for (let i = 0; i < ft.cards; i++) if (ft.score[i] > best) best = ft.score[i];
      const total = sideOf(world.turn) === declSide ? declWon + best : 13 - (defWon + best);
      if (total >= target) makes++;
    }
    if (!solved) return null;
    if (declToMove) makes = Math.max(0, ...makesByCard.values());
    return makes / solved;
  }

  let lastDecision = null;

  function expandFutureTricks(ft) {
    const { SUITS, IVAL } = P();
    const cards = [];
    for (let i = 0; i < ft.cards; i++) {
      const suitIdx = ft.suit[i];
      cards.push({
        suit: SUITS[suitIdx], rank: IVAL[ft.rank[i]], rankVal: ft.rank[i],
        suitIdx, score: ft.score[i], classIndex: i,
      });
      for (let r = 2; r < ft.rank[i]; r++) {
        if ((ft.equals[i] >> r) & 1) {
          cards.push({
            suit: SUITS[suitIdx], rank: IVAL[r], rankVal: r,
            suitIdx, score: ft.score[i], classIndex: i,
          });
        }
      }
    }
    return cards;
  }

  function makeSearchContext(dds, userSeats) {
    const cache = new Map();
    return {
      dds,
      userSeats,
      cache,
      solves: 0,
      truncated: false,
      solve(state) {
        const deal = P().toDealPbn(state);
        const key = JSON.stringify(deal);
        if (cache.has(key)) return cache.get(key);
        if (this.solves >= PRACTICAL_CONFIG.maxSolvesPerCandidate) {
          this.truncated = true;
          return null;
        }
        const ft = dds.SolveBoardPBN(deal, -1, 3, 0);
        this.solves++;
        cache.set(key, ft);
        return ft;
      },
    };
  }

  function advanceToUser(ctx, state) {
    const { applyCard } = P();
    while (!isComplete(state) && !ctx.userSeats.has(state.turn)) {
      const ft = ctx.solve(state);
      if (!ft || !ft.cards) return false;
      const cards = expandFutureTricks(ft);
      const bestScore = Math.max(...cards.map(card => card.score));
      const card = cards
        .filter(candidate => candidate.score === bestScore)
        .sort((a, b) => a.rankVal - b.rankVal || a.suitIdx - b.suitIdx)[0];
      if (!card) return false;
      applyCard(state, card);
    }
    return !isComplete(state);
  }

  // Reduce legal cards to choices a human declarer might realistically make.
  // DDS still grades the result; this filter only prevents absurd plays from
  // inflating a line's trap score.
  function plausibleUserOptions(state, options) {
    if (!options.length || state.trick.length === 0) return options;
    const { RVAL } = P();
    const ledSuit = state.trick[0].suit;
    const followsSuit = (state.remaining[state.turn]?.[ledSuit] || []).length > 0;

    if (followsSuit) {
      const inSuit = options.filter(option => option.suit === ledSuit);
      if (!inSuit.length) return options;
      const low = inSuit.reduce((a, b) => a.rankVal < b.rankVal ? a : b);
      const overtakers = inSuit
        .filter(option => overtakesCurrentWinner(state.trick, option, state.trump))
        .sort((a, b) => a.rankVal - b.rankVal);
      const hasCompleteDeal = P().SEATS.every(seat => state.remaining?.[seat]);
      const certainWinners = inSuit
        .filter(option => hasCompleteDeal
          ? sideWinsCurrentTrick(state, option)
          : winsCurrentTrick(state, option))
        .sort((a, b) => a.rankVal - b.rankVal);
      // Keep the natural low play, the cheapest card that overtakes, and the
      // cheapest card that guarantees the trick. The latter is essential for
      // real finesse guesses: over a low spade, SJ may overtake but lose to a
      // hidden SK, while SA wins for certain. Those are distinct human choices.
      // Also keep going up with the top card (second hand's KQ102 on a low
      // lead: the K is the safe play, the T and 2 the losing finesses; L&R
      // Vol 1 #67). Without it a guess with no certain winner looks like no
      // guess at all.
      const high = inSuit.reduce((a, b) => a.rankVal > b.rankVal ? a : b);
      const realistic = [low, overtakers[0], certainWinners[0], high].filter(Boolean);
      return realistic.filter((option, index) => realistic.findIndex(other =>
        other.suit === option.suit && other.rank === option.rank) === index);
    }

    // If void in the led suit but able to ruff, trump ranks are materially
    // different choices (under-ruffing can be the whole trap), so retain them.
    const trumpOptions = state.trump
      ? options.filter(option => option.suit === state.trump)
      : [];
    let ruffs = [];
    let noRealisticDiscard = () => false;
    if (trumpOptions.length) {
      const lowRuff = trumpOptions.reduce((a, b) => a.rankVal < b.rankVal ? a : b);
      const safeRuffs = trumpOptions
        .filter(option => winsCurrentTrick(state, option))
        .sort((a, b) => a.rankVal - b.rankVal);
      ruffs = safeRuffs.length && safeRuffs[0] !== lowRuff
        ? [lowRuff, safeRuffs[0]]
        : [lowRuff];

      // Declining a winning ruff is not a realistic mistake when nobody else
      // on the side can take the trick: a human ruffs. Counting the discard as
      // a "trap" made returns that simply hand declarer a ruff look tricky
      // (SSQ 27: a heart return lets dummy ruff; RL 68: a club return gives
      // declarer a ruff and an entry). Discards stay plausible when partner is
      // already winning or can still ruff later in the trick.
      const { partner } = P();
      const mate = partner(state.turn);
      const mateWinning = partnerIsWinning(state.trick, mate, state.trump);
      const matePlaysLater = !state.trick.some(card => card.seat === mate);
      const mateCanRuff = matePlaysLater
        && !(state.remaining[mate]?.[ledSuit] || []).length
        && (state.remaining[mate]?.[state.trump] || []).length > 0;
      if (safeRuffs.length && !mateWinning && !mateCanRuff) {
        // Only the discards that do worse than ruffing are dropped: when a
        // discard is right (declining to overruff, P16) it stays a choice.
        const bestRuff = Math.max(...ruffs.map(option => option.score));
        noRealisticDiscard = option => option.score < bestRuff;
      }
    }

    // On an ordinary discard, represent each possible side suit by its lowest available card.
    // Thus HA from A62 or D8 from A843 is not counted as a realistic mistake
    // while H2 and D3 remain genuine suit-choice alternatives.
    const lowestBySuit = new Map();
    for (const option of options) {
      if (state.trump && option.suit === state.trump) continue;
      if (noRealisticDiscard(option)) continue;
      const prior = lowestBySuit.get(option.suit);
      if (!prior || option.rankVal < prior.rankVal) lowestBySuit.set(option.suit, option);
    }
    return [...ruffs, ...lowestBySuit.values()];
  }

  function evaluateUserDecision(ctx, state, depth) {
    const empty = {
      trapCount: 0, immediateValue: 0, futureValue: 0,
      practicalValue: 0, bestScore: null, options: [], truncated: false,
    };
    if (depth <= 0 || isComplete(state) || !ctx.userSeats.has(state.turn)) return empty;

    const ft = ctx.solve(state);
    if (!ft || !ft.cards) return { ...empty, truncated: ctx.truncated };
    const allOptions = expandFutureTricks(ft);
    if (!allOptions.length) return empty;
    const options = plausibleUserOptions(state, allOptions);

    // Following with the only legal card is not a decision and must not consume
    // search depth. This lets the tree see a later, genuine guess in the next
    // trick instead of stopping at a forced card from dummy.
    if (options.length === 1) {
      const clone = P().cloneState(state);
      P().applyCard(clone, options[0]);
      if (!advanceToUser(ctx, clone)) return empty;
      return evaluateUserDecision(ctx, clone, depth);
    }

    const bestScore = Math.max(...options.map(option => option.score));
    let trapCount = 0;
    let immediateValue = 0;
    const details = [];
    const optimal = [];

    for (const option of options) {
      const rawLoss = Math.max(0, bestScore - option.score);
      // Under a swindle, a "mistake" that merely returns the conceded trick
      // leaves the defense no better off than the safe line: not a trap.
      const loss = Math.max(0, rawLoss - (ctx.concession || 0));
      const trapValue = loss > 0
        ? 1 + (loss - 1) * PRACTICAL_CONFIG.lossStepValue
        : 0;
      if (loss > 0) {
        trapCount++;
        immediateValue += trapValue;
      } else if (rawLoss === 0) {
        optimal.push(option);
      }
      details.push({ card: option.suit + option.rank, ddScore: option.score, loss, trapValue });
    }

    let futureValue = 0;
    if (depth > 1 && optimal.length && !ctx.truncated) {
      const branches = optimal.slice(0, PRACTICAL_CONFIG.maxOptimalBranches);
      let total = 0;
      let evaluated = 0;
      for (const option of branches) {
        if (ctx.truncated) break;
        const clone = P().cloneState(state);
        P().applyCard(clone, option);
        if (!advanceToUser(ctx, clone)) continue;
        total += evaluateUserDecision(ctx, clone, depth - 1).practicalValue;
        evaluated++;
      }
      if (evaluated) futureValue = total / evaluated;
    }

    return {
      trapCount,
      immediateValue,
      futureValue,
      practicalValue: immediateValue + PRACTICAL_CONFIG.futureDiscount * futureValue,
      bestScore,
      options: details,
      truncated: ctx.truncated,
    };
  }

  function compareEvaluations(a, b, isDiscardTurn, trickInProgress) {
    // A swindle may choose a deceptive lead, but it must not throw away a DD
    // trick after the trick has begun.  At that point DDS can distinguish a
    // genuine duck from allowing an already available winner to disappear.
    if (trickInProgress && a.ddLoss !== b.ddLoss)
      return a.ddLoss - b.ddLoss;
    if (a.winsThenSettingRuff !== b.winsThenSettingRuff)
      return a.winsThenSettingRuff ? -1 : 1;
    if (a.winsSettingTrick !== b.winsSettingTrick)
      return a.winsSettingTrick ? -1 : 1;
    if (a.ddLoss === b.ddLoss && a.cashesWinners !== b.cashesWinners)
      return a.cashesWinners ? -1 : 1;
    // An honour that follows suit under a card it can't beat, when a spot
    // card would do, is never a signal and gives declarer's lower cards
    // their chance: it ranks above the sampled estimate of declarer's
    // chances (Kantar Test Your Bridge Play 1.21: West's DQ under South's
    // DK sets up the J10).
    if (a.honorPenalty !== b.honorPenalty) return a.honorPenalty - b.honorPenalty;
    // Among DD-equal cards, the one that leaves declarer the worse chances
    // from his own point of view wins (declarerSuccessRate).
    if (a.ddLoss === b.ddLoss && a.declarerRate != null && b.declarerRate != null
        && a.declarerRate !== b.declarerRate)
      return a.declarerRate - b.declarerRate;
    if (a.penalty !== b.penalty) return a.penalty - b.penalty;
    // Among DD-equal cards, prefer the one that gives the declaring side a
    // losing option (a "trap"). When DD says the same tricks are available
    // either way (the ddLoss check above already prevents surrendering a real
    // trick), the right card is the one that poses declarer a real problem in
    // the actual deal — not the one that merely scores best across sampled
    // belief worlds. This applies to leads too: returning a card into
    // declarer's winners (practicalValue 0) is worse than a lead that makes
    // declarer guess (board 17: leading H4 into AQ876 vs a diamond/club that
    // creates a losing option). So practical trap value ranks above belief,
    // "side wins this trick", and ttpGain here.
    // A decoded suit-preference return is mandatory only among equally DD-
    // effective cards. It outranks speculative trap value but never costs a
    // double-dummy trick.
    if (a.suitPreferenceReturn) {
      if (a.ddLoss !== b.ddLoss) return a.ddLoss - b.ddLoss;
      if (a.cardingPenalty !== b.cardingPenalty)
        return a.cardingPenalty - b.cardingPenalty;
    }
    if (a.ddLoss === b.ddLoss
        && a.practical.practicalValue !== b.practical.practicalValue)
      return b.practical.practicalValue - a.practical.practicalValue;
    if (a.ddLoss === b.ddLoss
        && a.practical.trapCount !== b.practical.trapCount)
      return b.practical.trapCount - a.practical.trapCount;
    if (trickInProgress && a.sideWinsTrick !== b.sideWinsTrick)
      return a.sideWinsTrick ? -1 : 1;
    // Once a trick has started, do not surrender a certain defensive trick for
    // a merely speculative declarer trap.  This is deliberately not applied
    // to leads: a passive lead may legitimately create a later losing choice
    // (for example the Problem 55 spade-return swindle).
    if (trickInProgress && a.winsTrick !== b.winsTrick)
      return a.winsTrick ? -1 : 1;
    // During a trick, preserving declarer's TTP outranks a count/attitude
    // signal. On lead, practical trap value remains more important.
    if (trickInProgress && a.ttpGain !== b.ttpGain)
      return a.ttpGain - b.ttpGain;
    // A swindle concedes a DD trick to manufacture a losing option for
    // declarer. That is only worth a trick when the safer lines offer no
    // practical chance of their own. If a lower-ddLoss card already gives
    // declarer a way to go wrong, never pay a trick for a flashier swindle —
    // in particular, never open declarer's tenace for nothing. Board 13:
    // leading a diamond into West's DAQJ concedes a trick while a safe spade
    // continuation keeps the chance alive at no cost.
    if (a.ddLoss !== b.ddLoss) {
      const safer = a.ddLoss < b.ddLoss ? a : b;
      if (safer.practical.practicalValue > 0)
        return safer === a ? -1 : 1;
    }
    // Compare equally DD-effective cards across layouts that are plausible from
    // the acting player's perspective. Never let imperfect-information scoring
    // excuse an actual-deal DD loss.
    if (a.ddLoss === b.ddLoss && a.belief.expected !== b.belief.expected)
      return b.belief.expected - a.belief.expected;
    if (a.ddLoss === b.ddLoss && a.belief.worst !== b.belief.worst)
      return b.belief.worst - a.belief.worst;
    if (a.practical.practicalValue !== b.practical.practicalValue)
      return b.practical.practicalValue - a.practical.practicalValue;
    if (a.practical.trapCount !== b.practical.trapCount)
      return b.practical.trapCount - a.practical.trapCount;
    if (a.ddLoss !== b.ddLoss) return a.ddLoss - b.ddLoss;
    if (a.cardingPenalty !== b.cardingPenalty)
      return a.cardingPenalty - b.cardingPenalty;
    if (a.ttpGain !== b.ttpGain) return a.ttpGain - b.ttpGain;
    if (a.winsTrick !== b.winsTrick) return a.winsTrick ? -1 : 1;
    if (a.card.rankVal !== b.card.rankVal)
      return isDiscardTurn
        ? a.card.rankVal - b.card.rankVal
        : b.card.rankVal - a.card.rankVal;
    return a.card.suitIdx - b.card.suitIdx;
  }

  function selectAdversaryCard(dds, state, userSeats, declarer) {
    const { SUITS, IVAL, toDealPbn, cloneState, applyCard, sideOf, partner } = P();

    // The computer is defending here, so the side to avoid helping (and to try
    // to trap) is the declaring side — declarer AND dummy. The caller's
    // `userSeats` is only the human's clickable seat(s) (e.g. just the declarer
    // in a Test Your Play problem), which omits dummy and would blind the guard
    // rules to dummy's holdings. Mirror selectPartnerCard's `declarerSeats`.
    const oppSeats = new Set([declarer, partner(declarer)]);

    const ft = dds.SolveBoardPBN(toDealPbn(state), -1, 3, 0);
    let bestScore = -Infinity;
    for (let i = 0; i < ft.cards; i++)
      if (ft.score[i] > bestScore) bestScore = ft.score[i];

    const contractLevel = state.contractLevel ?? null;
    const defenderTricks = sideOf(declarer) === 'NS' ? state.ewTricks : state.nsTricks;
    const tricksNeededToSet = contractLevel == null
      ? null
      : Math.max(0, (8 - contractLevel) - defenderTricks);
    const perfectDefenseCanSet = tricksNeededToSet != null && bestScore >= tricksNeededToSet;
    const allowedDdLoss = contractLevel != null && !perfectDefenseCanSet
      ? PRACTICAL_CONFIG.maxSwindleDdLoss
      : 0;

    const cands = [];
    for (let i = 0; i < ft.cards; i++) {
      if (ft.score[i] >= bestScore - allowedDdLoss) {
        const suitIdx = ft.suit[i], suit = SUITS[suitIdx];
        cands.push({
          suit, rank: IVAL[ft.rank[i]], rankVal: ft.rank[i], suitIdx,
          ddScore: ft.score[i], ddLoss: bestScore - ft.score[i], classIndex: i,
        });
        for (let r = 2; r < ft.rank[i]; r++)
          if ((ft.equals[i] >> r) & 1)
            cands.push({
              suit, rank: IVAL[r], rankVal: r, suitIdx,
              ddScore: ft.score[i], ddLoss: bestScore - ft.score[i], classIndex: i,
            });
      }
    }

    const ledSuit = state.trick.length > 0 ? state.trick[0].suit : null;
    const isDiscardTurn = ledSuit !== null && state.remaining[state.turn][ledSuit].length === 0;

    const suitHasNonHonorCand = new Set();
    for (const c of cands) if (!HONOR_RANKS.has(c.rank)) suitHasNonHonorCand.add(c.suit);
    const beliefByCard = evaluateBeliefCandidates(dds, state, cands, state.turn);
    const advice = attitudeAdvice(dds, state, declarer);

    const metadata = cands.map(cand => ({
      card: cand,
      ddLoss: cand.ddLoss,
      // Leading a suit for partner to ruff: the card's rank is a suit-
      // preference signal, not a play to the trick, so the honour/promotion
      // rules don't apply (A Great Deal 2.10: give the ruff with the HT).
      penalty: ipsPenalty(state, cand, oppSeats, declarer)
        + (playsUnnecessaryHonor(state, cand, oppSeats, suitHasNonHonorCand) ? 1 : 0)
        + (playsAboveBottomOfSequence(state, cand, oppSeats) ? 1 : 0)
        + (playsBelowThirdHandHigh(state, cand, oppSeats) ? 1 : 0)
        + (missesRequiredHonorCover(state, cand, oppSeats) ? 1 : 0),
      honorPenalty: wastesHonorUnderWinner(state, cand, suitHasNonHonorCand) ? 1 : 0,
      cardingPenalty: cardingPenalty(state, cand, cands, declarer, advice),
      suitPreferenceReturn: requestedSuitFromLastRuff(state),
      winsTrick: winsCurrentTrick(state, cand),
      sideWinsTrick: sideWinsCurrentTrick(state, cand),
      winsSettingTrick: winsSettingTrick(state, cand, declarer),
      winsThenSettingRuff: winsThenGivesSettingRuff(state, cand, declarer),
      cashesWinners: cashesWinnersWithoutEntry(state, cand, declarer),
      ttpGain: userTtpGain(state, cand, oppSeats),
      belief: beliefByCard.get(cardKey(cand)),
    }));
    // Leading a suit for partner to ruff: the card's rank is a suit-
    // preference signal, not a play to the trick, so all cards of that suit
    // carry the suit's lowest penalty (A Great Deal 2.10: give the ruff with
    // the HT). Comparisons with other suits are unchanged.
    const ruffSuitMin = new Map();
    for (const entry of metadata)
      if (givesPartnerRuff(state, entry.card))
        ruffSuitMin.set(entry.card.suit, Math.min(entry.penalty,
          ruffSuitMin.get(entry.card.suit) ?? Infinity));
    for (const entry of metadata)
      if (ruffSuitMin.has(entry.card.suit) && givesPartnerRuff(state, entry.card)) {
        entry.penalty = ruffSuitMin.get(entry.card.suit);
        entry.honorPenalty = 0;
      }

    // Declarer's single-dummy chances after each DD-best class (see
    // declarerSuccessRate). Only needed when DD says the contract makes:
    // otherwise the DD-best cards already beat it.
    if (contractLevel != null && !perfectDefenseCanSet) {
      const rateByClass = new Map();
      for (const entry of metadata) {
        if (entry.ddLoss !== 0) continue;
        const k = entry.card.classIndex;
        if (!rateByClass.has(k))
          rateByClass.set(k, declarerSuccessRate(dds, state, entry.card, declarer));
        entry.declarerRate = rateByClass.get(k);
      }
    }
    const minPenalty = Math.min(...metadata.map(entry => entry.penalty));
    const representatives = new Map();
    for (const entry of metadata) {
      if (entry.penalty === minPenalty && !representatives.has(entry.card.classIndex))
        representatives.set(entry.card.classIndex, entry.card);
    }

    function practicalFor(cand, depth) {
      const clone = cloneState(state);
      applyCard(clone, { suit: cand.suit, rank: cand.rank });
      // The trap search models mistakes by the declaring side (which plays
      // dummy too), so its decision seats are oppSeats, not just the human seat.
      const ctx = makeSearchContext(dds, oppSeats);
      // A swindle concedes ddLoss tricks up front; a later declarer mistake
      // only gains for the defense if it loses MORE than that (Problem 54).
      ctx.concession = cand.ddLoss;
      const hasUserDecision = advanceToUser(ctx, clone);
      const practical = hasUserDecision
        ? evaluateUserDecision(ctx, clone, depth)
        : { trapCount: 0, immediateValue: 0, futureValue: 0, practicalValue: 0, options: [] };
      return { practical, solves: ctx.solves, truncated: ctx.truncated, searchDepth: depth };
    }

    // First inspect the next genuine user choice for every unpenalized class.
    // If that already exposes a trap, deeper work cannot change which classes
    // offer an immediate mistake and is skipped for responsiveness.
    const searchByClass = new Map();
    for (const [classIndex, cand] of representatives)
      searchByClass.set(classIndex, practicalFor(cand, 1));
    const bestImmediate = Math.max(0, ...[...searchByClass.values()]
      .map(result => result.practical.immediateValue));

    if (bestImmediate === 0 && PRACTICAL_CONFIG.userDecisionDepth > 1) {
      const deep = [...representatives.entries()]
        .sort(([, a], [, b]) => b.ddLoss - a.ddLoss || b.rankVal - a.rankVal)
        .slice(0, PRACTICAL_CONFIG.maxDeepCandidates);
      for (const [classIndex, cand] of deep)
        searchByClass.set(classIndex, practicalFor(cand, PRACTICAL_CONFIG.userDecisionDepth));
    }

    const noPractical = {
      practical: { trapCount: 0, immediateValue: 0, futureValue: 0, practicalValue: 0, options: [] },
      solves: 0, truncated: false, searchDepth: 0,
    };
    const evaluations = metadata.map(entry => ({
      ...entry,
      ...(searchByClass.get(entry.card.classIndex) || noPractical),
    }));

    // Spot cards of one suit that DD rates the same are strategically alike:
    // the trap search and belief sampling differ between them only by noise,
    // so they share the group's best values and signals decide (A Great Deal
    // 4.9: return the H3 as suit preference, not the H9). declarerRate is kept
    // per card: it does see a spot card's rank matter (keeping an exit card).
    const spotGroups = new Map();
    for (const e of evaluations) {
      if (e.card.rankVal >= 10) continue;
      const key = e.card.suit + ':' + e.card.ddScore;
      if (!spotGroups.has(key)) spotGroups.set(key, []);
      spotGroups.get(key).push(e);
    }
    for (const group of spotGroups.values()) {
      if (group.length < 2) continue;
      const bestPractical = group.reduce((x, y) =>
        y.practical.practicalValue > x.practical.practicalValue
        || (y.practical.practicalValue === x.practical.practicalValue
            && y.practical.trapCount > x.practical.trapCount) ? y : x).practical;
      const bestBelief = group.reduce((x, y) =>
        y.belief.expected > x.belief.expected
        || (y.belief.expected === x.belief.expected && y.belief.worst > x.belief.worst) ? y : x).belief;
      // TTP between equal spots is a guess too; the signal is the real choice
      // (Kantar TYP #40: count with the S7 from 73).
      const minTtp = Math.min(...group.map(e => e.ttpGain));
      for (const e of group) { e.practical = bestPractical; e.belief = bestBelief; e.ttpGain = minTtp; }
    }

    evaluations.sort((a, b) => compareEvaluations(a, b, isDiscardTurn, state.trick.length > 0));
    const chosen = evaluations[0];
    lastDecision = {
      turn: state.turn,
      declarer,
      ddBestScore: bestScore,
      contractLevel,
      tricksNeededToSet,
      perfectDefenseCanSet,
      selected: chosen.card.suit + chosen.card.rank,
      config: { ...PRACTICAL_CONFIG },
      candidates: evaluations.map(e => ({
        card: e.card.suit + e.card.rank,
        ddScore: e.card.ddScore,
        ddLoss: e.ddLoss,
        swindleCandidate: e.ddLoss > 0,
        penalty: e.penalty,
        cardingPenalty: e.cardingPenalty,
        suitPreferenceReturn: e.suitPreferenceReturn,
        winsTrick: e.winsTrick,
        sideWinsTrick: e.sideWinsTrick,
        winsSettingTrick: e.winsSettingTrick,
        winsThenSettingRuff: e.winsThenSettingRuff,
        cashesWinners: e.cashesWinners,
        honorPenalty: e.honorPenalty,
        ttpGain: e.ttpGain,
        declarerRate: e.declarerRate,
        beliefExpected: e.belief.expected,
        beliefWorst: e.belief.worst,
        beliefScores: e.belief.scores,
        beliefWorlds: e.belief.worlds,
        trapCount: e.practical.trapCount,
        immediateValue: e.practical.immediateValue,
        futureValue: e.practical.futureValue,
        practicalValue: e.practical.practicalValue,
        solves: e.solves,
        searchDepth: e.searchDepth,
        truncated: e.truncated,
        userOptions: e.practical.options,
      })),
    };
    if (globalThis.BP_IPS_DEBUG) {
      console.log('[IPS] adversary decision', {
        turn: state.turn, declarer, dummy: partner(declarer),
        userSeats: [...userSeats], oppSeats: [...oppSeats],
        contractLevel, nsTricks: state.nsTricks, ewTricks: state.ewTricks,
        defenderTricks, ddBestScore: bestScore, tricksNeededToSet,
        perfectDefenseCanSet, allowedDdLoss,
        deal: toDealPbn(state).remainCards,
        trick: state.trick.map(c => `${c.seat}:${c.suit}${c.rank}`).join(' '),
        selected: chosen.card.suit + chosen.card.rank,
      });
      console.table(lastDecision.candidates);
    }
    return { suit: chosen.card.suit, rank: chosen.card.rank, score: chosen.card.ddScore };
  }

  // ── Partner selection ─────────────────────────────────────────────────────

  // Declarer and dummy need a different policy from the defenders. The
  // defensive practical search may consider a one-trick DD concession as a
  // swindle when perfect defense cannot set the contract. Applied to
  // declarer/dummy, that can surrender a makeable contract. Keep their root
  // choice strictly DD-optimal until a declarer-play evaluator is added.
  function selectDeclarerCard(dds, state) {
    const { SUITS, IVAL, toDealPbn } = P();
    const ft = dds.SolveBoardPBN(toDealPbn(state), -1, 3, 0);
    let bestScore = -Infinity;
    for (let i = 0; i < ft.cards; i++) bestScore = Math.max(bestScore, ft.score[i]);
    const optimal = [];
    for (let i = 0; i < ft.cards; i++) {
      if (ft.score[i] !== bestScore) continue;
      const suit = SUITS[ft.suit[i]], suitIdx = ft.suit[i];
      optimal.push({ suit, rank: IVAL[ft.rank[i]], rankVal: ft.rank[i], suitIdx });
      for (let r = 2; r < ft.rank[i]; r++)
        if ((ft.equals[i] >> r) & 1)
          optimal.push({ suit, rank: IVAL[r], rankVal: r, suitIdx });
    }
    if (!optimal.length) return null;
    const belief = evaluateBeliefCandidates(dds, state, optimal, state.turn);
    optimal.sort((a, b) => {
      const av = belief.get(cardKey(a)), bv = belief.get(cardKey(b));
      return bv.expected - av.expected || bv.worst - av.worst
        || a.rankVal - b.rankVal || a.suitIdx - b.suitIdx;
    });
    const chosen = optimal[0];
    lastDecision = {
      turn: state.turn,
      declarer: state.declarer,
      role: 'declarer',
      strictDd: true,
      selected: chosen.suit + chosen.rank,
      ddBestScore: bestScore,
      beliefWorlds: belief.get(cardKey(chosen)).worlds,
      candidates: optimal.map(card => ({
        card: cardKey(card),
        ddScore: bestScore,
        ddLoss: 0,
        beliefExpected: belief.get(cardKey(card)).expected,
        beliefWorst: belief.get(cardKey(card)).worst,
        beliefScores: belief.get(cardKey(card)).scores,
      })),
    };
    return { suit: chosen.suit, rank: chosen.rank, score: bestScore };
  }

  function selectPartnerCard(dds, state, userSeats, declarer) {
    const { SUITS, IVAL, toDealPbn } = P();

    const ft = dds.SolveBoardPBN(toDealPbn(state), -1, 3, 0);
    let bestScore = -Infinity;
    for (let i = 0; i < ft.cards; i++) if (ft.score[i] > bestScore) bestScore = ft.score[i];

    const optimal = [];
    for (let i = 0; i < ft.cards; i++) {
      if (ft.score[i] === bestScore) {
        const suit = SUITS[ft.suit[i]], suitIdx = ft.suit[i];
        optimal.push({ suit, rank: IVAL[ft.rank[i]], rankVal: ft.rank[i], suitIdx });
        for (let r = 2; r < ft.rank[i]; r++)
          if ((ft.equals[i] >> r) & 1)
            optimal.push({ suit, rank: IVAL[r], rankVal: r, suitIdx });
      }
    }
    if (optimal.length === 1) return { suit: optimal[0].suit, rank: optimal[0].rank, score: bestScore };
    const declarerSeats = new Set([declarer, P().partner(declarer)]);
    const suitHasNonHonorCand = new Set();
    for (const card of optimal) if (!HONOR_RANKS.has(card.rank)) suitHasNonHonorCand.add(card.suit);
    const beliefByCard = evaluateBeliefCandidates(dds, state, optimal, state.turn);
    const advice = attitudeAdvice(dds, state, declarer);
    const evaluated = optimal.map(card => ({
      card,
      winsSettingTrick: winsSettingTrick(state, card, declarer),
      winsThenSettingRuff: winsThenGivesSettingRuff(state, card, declarer),
      ttpGain: userTtpGain(state, card, declarerSeats),
      winsTrick: winsCurrentTrick(state, card),
      sideWinsTrick: sideWinsCurrentTrick(state, card),
      hardPenalty: ipsPenalty(state, card, declarerSeats, declarer)
        + (playsUnnecessaryHonor(state, card, declarerSeats, suitHasNonHonorCand) ? 1 : 0)
        + (playsAboveBottomOfSequence(state, card, declarerSeats) ? 1 : 0)
        + (playsBelowThirdHandHigh(state, card, declarerSeats) ? 1 : 0)
        + (missesRequiredHonorCover(state, card, declarerSeats) ? 1 : 0),
      cardingPenalty: cardingPenalty(state, card, optimal, declarer, advice),
      belief: beliefByCard.get(cardKey(card)),
    }));
    evaluated.sort((a, b) =>
      (a.winsSettingTrick !== b.winsSettingTrick ? (a.winsSettingTrick ? -1 : 1) : 0)
      || (a.winsThenSettingRuff !== b.winsThenSettingRuff ? (a.winsThenSettingRuff ? -1 : 1) : 0)
      || (a.sideWinsTrick !== b.sideWinsTrick ? (a.sideWinsTrick ? -1 : 1) : 0)
      || a.hardPenalty - b.hardPenalty
      || (a.winsTrick !== b.winsTrick ? (a.winsTrick ? -1 : 1) : 0)
      || a.ttpGain - b.ttpGain
      // Once safety and promotion costs are equal, send the honest signal
      // before using sampled-world estimates as a speculative tie-breaker.
      || a.cardingPenalty - b.cardingPenalty
      || b.belief.expected - a.belief.expected
      || b.belief.worst - a.belief.worst
      || a.card.rankVal - b.card.rankVal || a.card.suitIdx - b.card.suitIdx);
    const chosen = evaluated[0].card;
    return { suit: chosen.suit, rank: chosen.rank, score: bestScore };
  }

  // ── Public API ────────────────────────────────────────────────────────────

  // opts (optional):
  //   notes      per-problem engine notes (src/notes.js): a script of the author's cards and
  //              a mode ('dd' | 'engine') per computer seat
  //   ddDefence  book declarer problem: the defenders default to double dummy
  // Order: the script's card, then the seat's mode, then the routing below.
  function selectCard(dds, state, userSeats, declarer, opts = {}) {
    try {
      const notes = opts.notes ? normalizeNotes(opts.notes) : null;
      const scripted = notes && scriptCard(state, notes);
      if (scripted) {
        lastDecision = { turn: state.turn, declarer, scripted: true, selected: scripted.suit + scripted.rank, candidates: [] };
        return scripted;
      }
      if (seatMode(state, userSeats, declarer, notes, opts) === 'dd') {
        const dd = sideOf(state.turn) === sideOf(declarer) ? ddSuggest(dds, state) : ddDefenderCard(dds, state);
        if (dd) return dd;
      }
      const { partner } = P();
      const dummy = partner(declarer);
      const isDefending = userSeats.size === 1
        && !userSeats.has(declarer)
        && !userSeats.has(dummy);
      if (isDefending) {
        const partnerSeat = partner([...userSeats][0]);
        if (state.turn === partnerSeat)
          return selectPartnerCard(dds, state, userSeats, declarer);
        if (state.turn === declarer || state.turn === dummy)
          return selectDeclarerCard(dds, state);
      }
      return selectAdversaryCard(dds, state, userSeats, declarer);
    } catch (error) {
      // Never strand the UI in "Solver playing…" if practical evaluation fails.
      console.error('[IPS] practical search failed; using DD fallback', error);
      const fallback = P().ddSuggest(dds, state);
      lastDecision = {
        turn: state.turn,
        declarer,
        fallback: true,
        error: error instanceof Error ? error.message : String(error),
        selected: fallback ? fallback.suit + fallback.rank : null,
        candidates: [],
      };
      if (fallback) return fallback;
      throw error;
    }
  }


export { selectCard, setCardingAgreements, getCardingAgreements };
