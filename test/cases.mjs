// Regression positions: specific deals where the computer once chose a wrong
// or suboptimal card. Each case replays a known auction/play up to a decision
// point and asserts the engine's card. Add a case BEFORE changing a rule so an
// improvement cannot silently undo an earlier one (see CLAUDE.md).

import assert from 'node:assert/strict';
import { parseDeal, initPlay, applyCard, loadSolver, selectCard } from '../index.js';

const dds = await loadSolver();

// Build a play state, replay `plays` (each "SEAT SUIT RANK"), and return it
// positioned at the next seat to act.
function setup({ hands, leader, trump, declarer, contractLevel, contractDoubled, plays }) {
  const state = initPlay({ hands, leader, trump, declarer, contractLevel, contractDoubled });
  for (const mv of plays) {
    const [seat, suit, rank] = mv.split(' ');
    assert.equal(state.turn, seat, `expected ${seat} to play but turn is ${state.turn} (at "${mv}")`);
    applyCard(state, { suit, rank });
  }
  return state;
}

let failures = 0;
// `known: true` marks a target the engine does not meet yet: it is reported
// (KNOWN, or FIXED once it passes) but does not fail the run.
function check(name, actual, predicate, expectation, { known = false } = {}) {
  const ok = predicate(actual);
  const got = `${actual.suit}${actual.rank}`;
  const tag = ok ? (known ? 'FIXED' : 'ok  ') : (known ? 'KNOWN' : 'FAIL');
  console.log(`${tag} ${name}  (engine played ${got}; expected ${expectation})`);
  if (!ok && !known) failures++;
}

// ── Problem 21 — The Bridge World, Test Your Play (Rubens & Lukacs) ──────────
// 6S by South, West leads D8. Declarer runs trumps for a squeeze. East holds
// HJT84, the sole guard stopping dummy's HA963 (NS have HAK9632). East must NOT
// discard a heart — doing so hands declarer the 12th trick immediately. A
// diamond discard (from QJT96) is safe. The app passes userSeats=[direction],
// i.e. just the declarer seat; the defender guard rules must still see dummy.
{
  const hands = {
    N: { S:['K','8','7','6'], H:['A','9','6','3'], D:['A','K','3'],         C:['A','7'] },
    E: { S:['4'],             H:['J','T','8','4'], D:['Q','J','T','9','6'], C:['Q','9','4'] },
    S: { S:['A','Q','J','T','9','3'], H:['K','2'], D:['7','5','4'],         C:['8','6'] },
    W: { S:['5','2'],         H:['Q','7','5'],     D:['8','2'],             C:['K','J','T','5','3','2'] },
  };
  const state = setup({
    hands, leader: 'W', trump: 'S', declarer: 'S', contractLevel: 6, contractDoubled: false,
    plays: [
      'W D 8', 'N D A', 'E D 6', 'S D 4',   // T1 diamond to dummy's ace
      'N S 6', 'E S 4', 'S S A', 'W S 5',   // T2 trumps
      'S S Q', 'W S 2', 'N S 7', 'E C 4',   // T3 trumps, East sheds a club
      'S S 3', 'W C 2', 'N S K', 'E C 9',   // T4 dummy wins last defender trump
      'N S 8',                              // T5 squeeze card led; East to discard
    ],
  });
  // The app calls selectCard with just the declarer's seat.
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('P21 East must not bare the heart guard', card, c => c.suit !== 'H', 'a non-heart (diamond)');
}

// ── Problem 10 — The Bridge World, Test Your Play (board 10/114) ─────────────
// 4S by West. Dummy (East) leads S2 at trick 2; South is SECOND hand holding
// SA98. All three spades are DD-equal (contract makes either way), but ducking
// low leaves West a losing guess — only SK drops North's singleton SQ; SJ or a
// low spade lets the contract fail. Rising with SA removes the guess. So South
// must duck: among DD-equal cards, prefer the one that gives declarer a losing
// option. (The sideWinsTrick tiebreak must not grab a trick the Ace wins
// anyway at the cost of that trap.)
{
  const hands = {
    N: { S:['Q'],              H:['K','Q','J','8','7'], D:['Q','J','9'],     C:['Q','T','9','5'] },
    E: { S:['T','7','3','2'],  H:['A','6','5'],         D:['A','7','5','3'], C:['K','8'] },
    S: { S:['A','9','8'],      H:['2'],                 D:['T','8','6','4'], C:['7','6','4','3','2'] },
    W: { S:['K','J','6','5','4'], H:['T','9','4','3'],   D:['K','2'],        C:['A','J'] },
  };
  const state = setup({
    hands, leader: 'N', trump: 'S', declarer: 'W', contractLevel: 4, contractDoubled: false,
    plays: [
      'N H K', 'E H A', 'S H 2', 'W H 3',   // T1 HK lead, dummy's ace wins
      'E S 2',                              // T2 dummy leads S2; South 2nd hand
    ],
  });
  const card = selectCard(dds, state, new Set(['W']), 'W');
  check('P10 South must duck, not rise with SA (2nd hand)', card,
    c => c.suit === 'S' && c.rank !== 'A', 'a low spade (S9/S8)');
}

// ── Problem 13 — The Bridge World, Test Your Play (board 13/114) ─────────────
// 3NT by West (cold DD). North leads SJ, West ducks (S5), North wins trick 1
// and is on lead at trick 2. The contract can't be set with best defense, so
// the engine is willing to "swindle" (concede a DD trick to create a chance).
// But leading a diamond (D8) opens West's DAQJ tenace — it concedes a trick
// (ddLoss 1) while safe non-diamond continuations already keep a practical
// chance. A conceding swindle is only justified when the safe lines offer no
// chance of their own, so North must not break diamonds here.
{
  const hands = {
    N: { S:['K','J','T','9','2'], H:['7'],                 D:['K','8','5','3'], C:['K','6','5'] },
    E: { S:['8','6'],             H:['A','K','J','4','3'], D:['6','4','2'],     C:['J','T','4'] },
    S: { S:['7','4','3'],         H:['Q','8','6','2'],     D:['T','9','7'],     C:['Q','8','7'] },
    W: { S:['A','Q','5'],         H:['T','9','5'],         D:['A','Q','J'],     C:['A','9','3','2'] },
  };
  const state = setup({
    hands, leader: 'N', trump: null, declarer: 'W', contractLevel: 3, contractDoubled: false,
    plays: [ 'N S J', 'E S 6', 'S S 3', 'W S 5' ],   // T1: SJ lead, West ducks, North wins
  });
  const card = selectCard(dds, state, new Set(['W']), 'W');
  check('P13 North must not break diamonds into DAQJ (bad swindle)', card,
    c => c.suit !== 'D', 'a non-diamond (spade continuation)');
}

// ── Problem 16 — The Bridge World, Test Your Play (board 16/114) ─────────────
// 4D by West (makes double-dummy). Trick 9, East leads CJ; South is void in
// clubs holding T7 / A / T6. All plays are DD-equal, but ruffing low (D6) is a
// trump-promotion try: West must find the non-overruff to make it, so ruffing
// gives declarer more chances to go wrong than discarding the HA. The engine
// once treated the trump ruff as a suit-abandoning "discard" and penalised it;
// a trump ruff must not trip the length/guard discard rules. South must ruff,
// not discard its ace. (Live deal captured from the engine's [IPS] debug line.)
{
  const hands = {
    N: { S:['A','J','9','4'], H:['Q'], D:[],         C:[] },
    E: { S:['K','8','3','2'], H:[],    D:[],         C:['J'] },  // CJ led at trick 9
    S: { S:['T','7'],         H:['A'], D:['T','6'],  C:[] },
    W: { S:['Q','6','5'],     H:[],    D:['J','4'],  C:[] },
  };
  const state = setup({
    hands, leader: 'E', trump: 'D', declarer: 'W', contractLevel: 4, contractDoubled: false,
    plays: [ 'E C J' ],
  });
  state.nsTricks = 1; state.ewTricks = 7;   // Decl 7 / Def 1 as in the live game
  const card = selectCard(dds, state, new Set(['W','E']), 'W');
  check('P16 South must ruff the CJ, not discard the HA', card,
    c => c.suit === 'D', 'a diamond ruff (D6)');
}

// ── Problem 17 — The Bridge World, Test Your Play (board 17/114) ─────────────
// 4H by West. On a diamond trick (W leads D7, N D3, dummy East plays DQ) South
// is 4th hand with DA1042 and must WIN the queen with the ace — ducking lets
// declarer's DQ score. All plays are DD-equal, but capturing the honor is the
// practical play. The engine once penalised DA via promotesUserCard (the ace
// "promotes" declarer's DK), which excluded it from the practical search and
// made South duck. Capturing a trick-winning honor is purposeful, not a
// gratuitous promotion. (Live deal from the engine's [IPS] debug line.)
{
  const hands = {
    N: { S:['Q','J','8','6','2'], H:['3'],             D:['J','9','3'],     C:['Q'] },
    E: { S:['9'],                 H:['K','T','2'],      D:['Q','6','5'],     C:['7','6','4'] },
    S: { S:['T'],                 H:['J','9','4'],      D:['A','T','4','2'], C:['K','J'] },
    W: { S:['A','4'],             H:['A','Q','8','7','6'], D:['K','8','7'],  C:[] },
  };
  const state = setup({
    hands, leader: 'W', trump: 'H', declarer: 'W', contractLevel: 4, contractDoubled: false,
    plays: [ 'W D 7', 'N D 3', 'E D Q' ],   // dummy plays the queen; South to play 4th
  });
  state.nsTricks = 1; state.ewTricks = 3;
  const card = selectCard(dds, state, new Set(['W','E']), 'W');
  check('P17 South must win dummy\'s DQ with the DA', card,
    c => c.suit === 'D' && c.rank === 'A', 'the DA');
}

// ── Problem 17b — same board, later: South on lead ──────────────────────────
// 4H by West. After winning the DA, South (HJ94 / DT4 / CKJ) is on lead. All
// leads are DD-equal, but "returning" a heart (H4) runs into West's AQ876 and
// gives declarer the trick with no counterplay, while a diamond/club lead poses
// declarer a real problem. The engine once preferred H4 because sampled-world
// belief outranked the practical trap on LEADS (the trap preference was gated
// to mid-trick only). Among DD-equal cards, a lead that makes declarer guess
// beats one that concedes — on leads as well as during a trick.
{
  const hands = {
    N: { S:['Q','J','8'], H:['3'],               D:['J','9'], C:['Q'] },
    E: { S:[],            H:['K','T','2'],        D:['6'],     C:['7','6','4'] },
    S: { S:[],            H:['J','9','4'],        D:['T','4'], C:['K','J'] },
    W: { S:[],            H:['A','Q','8','7','6'],D:['K','8'], C:[] },
  };
  const state = setup({
    hands, leader: 'S', trump: 'H', declarer: 'W', contractLevel: 4, contractDoubled: false,
    plays: [],
  });
  state.nsTricks = 3; state.ewTricks = 3;
  const card = selectCard(dds, state, new Set(['W','E']), 'W');
  check('P17b South must not return a heart into AQ876 on lead', card,
    c => c.suit !== 'H', 'a non-heart lead (D4/CK/CJ)');
}

// ── Problem 54 — 4S by South, West leads S9 ─────────────────────────────────
// Declarer draws trumps and leads a club; West wins the C9 and must return.
// The contract is cold with best play, and every lead keeps it cold. But a
// diamond (into DA103 opposite DQ5) also concedes an extra DD trick. Its only
// "trap" (dummy rising with DQ) just wins that trick back, so it is a swindle
// that can never gain. The book's defense is a second club (a diamond resolves
// declarer's diamond problem; a heart sets up dummy's heart for a discard).
{
  const hands = {
    N: { S:['K','4','3','2'], H:['K','J','4','3'], D:['Q','5','2'],     C:['8','6'] },
    E: { S:['7','6'],         H:['Q','T','9','7'], D:['K','6','4'],     C:['A','Q','T','7'] },
    S: { S:['A','Q','J','T','8','5'], H:['A','5','2'], D:['A','T','3'], C:['2'] },
    W: { S:['9'],             H:['8','6'],         D:['J','9','8','7'], C:['K','J','9','5','4','3'] },
  };
  const state = setup({
    hands, leader: 'W', trump: 'S', declarer: 'S', contractLevel: 4, contractDoubled: false,
    plays: [
      'W S 9', 'N S 2', 'E S 7', 'S S A',   // T1 trump lead
      'S S Q', 'W C 3', 'N S 3', 'E S 6',   // T2 trumps drawn
      'S C 2', 'W C 9', 'N C 6', 'E C 7',   // T3 club; West wins and must return
    ],
  });
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('P54 West must return a club, not break diamonds', card,
    c => c.suit === 'C', 'a club');
}

// ── Problem 54b — same deal: East third hand on West's D8 ───────────────────
// If West does lead D8 (dummy D2), all of East's diamonds are DD-equal. Third
// hand high (DK) is the expected card; ducking lets declarer score the DT
// cheaply. KNOWN failure: the engine plays D4 (the DK "promotes" dummy's DQ,
// the duck breaks third-hand-high, and ttpGain breaks the tie). Target of the
// search-first ranking (search → rules → signals) being built on a branch.
{
  const hands = {
    N: { S:['K','4','3','2'], H:['K','J','4','3'], D:['Q','5','2'],     C:['8','6'] },
    E: { S:['7','6'],         H:['Q','T','9','7'], D:['K','6','4'],     C:['A','Q','T','7'] },
    S: { S:['A','Q','J','T','8','5'], H:['A','5','2'], D:['A','T','3'], C:['2'] },
    W: { S:['9'],             H:['8','6'],         D:['J','9','8','7'], C:['K','J','9','5','4','3'] },
  };
  const state = setup({
    hands, leader: 'W', trump: 'S', declarer: 'S', contractLevel: 4, contractDoubled: false,
    plays: [
      'W S 9', 'N S 2', 'E S 7', 'S S A',
      'S S Q', 'W C 3', 'N S 3', 'E S 6',
      'S C 2', 'W C 9', 'N C 6', 'E C 7',
      'W D 8', 'N D 2',                     // East third hand
    ],
  });
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('P54b East plays third hand high (DK) on the D8', card,
    c => c.suit === 'D' && c.rank === 'K', 'the DK', { known: true });
}

// ── High-level honour lead asks for count (agreement) ───────────────────────
// In 4x doubled or 5+ contracts, K from AK (or Q from AKQ) asks third hand for
// count, not attitude. Books use standard carding: high-low = even.
// 5D by South, West leads the CK from AKJT9x; dummy plays low.
for (const [east, west, want, label] of [
  [['8', '2'],      ['A','K','J','T','9','7','4'], 'C8', 'doubleton: high (C8)'],
  // With CQ82 attitude would encourage (C8); count from three says low.
  [['Q', '8', '2'], ['A','K','J','T','9','7'],     'C2', 'three incl. the Q: low (C2), not attitude'],
]) {
  const eHearts = east.length === 2 ? ['J','9','8','7'] : ['J','9','8'];
  const wHearts = east.length === 2 ? ['T','4','3'] : ['T','7','4','3'];
  const hands = {
    N: { S:['A','Q','2'], H:['K','Q','2'], D:['K','Q','3','2'], C:['6','5','3'] },
    E: { S:['J','9','8','7','6'], H:eHearts, D:['5','4'], C:east },
    S: { S:['K','3'], H:['A','6','5'], D:['A','J','T','9','8','7','6'], C:[east.includes('Q') ? '4' : 'Q'] },
    W: { S:['T','5','4'], H:wHearts, D:[], C:west },
  };
  const state = setup({
    hands, leader: 'W', trump: 'D', declarer: 'S', contractLevel: 5,
    plays: [ 'W C K', 'N C 3' ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check(`High-level K lead asks count, ${label}`, card,
    c => c.suit + c.rank === want, want);
}

// ── Present count on a later discard (agreement) ────────────────────────────
// 3NT by South; dummy runs diamonds. West's first discard was the C7; on the
// second, clubs 98 are left (even), so STD present count plays the high C9.
{
  const h = s => Object.fromEntries(s.split(' ').map((x, i) => [['S','H','D','C'][i], x.split('')]));
  const hands = { N: h('A2 AK2 AKQJT9 32'), S: h('643 Q543 32 AKQ4'),
    W: h('KQJ753 J9 87 987'), E: h('98 T876 654 JT65') };
  const state = setup({
    hands, leader: 'W', trump: null, declarer: 'S', contractLevel: 3,
    plays: [
      'W S K', 'N S 2', 'E S 8', 'S S 3',  'W S Q', 'N S A', 'E S 9', 'S S 4',
      'N D A', 'E D 4', 'S D 2', 'W D 7',  'N D K', 'E D 5', 'S D 3', 'W D 8',
      'N D Q', 'E D 6', 'S H 3', 'W C 7',  'N D J', 'E H 6', 'S H 4',
    ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('Present count: second discard from C98 is the C9', card,
    c => c.suit + c.rank === 'C9', 'C9');
}

// ── L&R Vol 1 #57 — third hand only as high as dummy makes necessary ───────
// 3NT by South. W leads S7, dummy S3, E SQ wins and returns the S8, S S6.
// Dummy (A4) plays fourth, so West's S9 does what the SK would: play the 9.
{
  const h = s => Object.fromEntries(s.split(' ').map((x, i) => [['S','H','D','C'][i], x === '-' ? [] : x.split('')]));
  const hands = { N: h('A43 Q96 AQ8 T862'), E: h('Q85 AJ54 T9 J974'),
    S: h('T62 KT KJ4 AKQ53'), W: h('KJ97 8732 76532 -') };
  const state = setup({
    hands, leader: 'W', trump: null, declarer: 'S', contractLevel: 3,
    plays: [ 'W S 7', 'N S 3', 'E S Q', 'S S 2', 'E S 8', 'S S 6' ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('L&R #57 West plays the S9, not the SK, before dummy\'s A4', card,
    c => c.suit + c.rank === 'S9', 'S9');
}

// ── L&R Vol 1 #67 — exit into dummy's tenace, not a ruff-and-discard ─────
// 4S by South. West wins the HQ with only hearts, clubs (both ruff-and-
// discard) and diamonds left. A diamond into dummy's KQT2 sets declarer a
// guess (the T or 2 loses; the K wins); a heart or club gives the contract.
{
  const state = setup({
    hands: parseDeal('md|1SAT8642HAK9D543CA,SHQT542D86CQJT543,SKJ93H863DKQT2C86,SQ75HJ7DAJ97CK972|').hands,
    leader: 'W', trump: 'S', declarer: 'S', contractLevel: 4,
    plays: [
      'W C Q', 'N C 6', 'E C 2', 'S C A',  'S S A', 'W C 3', 'N S 3', 'E S 5',
      'S S 2', 'W C 4', 'N S K', 'E S 7',  'N C 8', 'E C 7', 'S S 4', 'W C 5',
      'S H A', 'W H 2', 'N H 3', 'E H 7',  'S H K', 'W H 4', 'N H 6', 'E H J',
      'S H 9', 'W H Q', 'N H 8', 'E C 9',
    ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('L&R #67 West exits with a diamond, not a ruff-and-discard', card,
    c => c.suit === 'D', 'a diamond');
}

// ── Martens VEC Vol 1 board 6 — cash established winners without an entry ─
// 3NT by West; South opened 1S. N leads SJ (ducked), ST to West's K, West
// gives up a spade to South's 9. South, with SAQ good and no outside entry,
// runs the spades (all cards are DD-equal) rather than switching.
{
  const state = setup({
    hands: parseDeal('md|3SAQ952HJ82DQJ4CQT,SK84HA543DA8CK652,SJT6HT976DT92CJ87,S73HKQDK7653CA943|').hands,
    leader: 'N', trump: null, declarer: 'W', contractLevel: 3,
    plays: [ 'N S J', 'E S 3', 'S S 2', 'W S 4', 'N S T', 'E S 7', 'S S 5', 'W S K',
      'W S 8', 'N S 6', 'E D 3', 'S S 9' ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['W']), 'W');
  check('VEC board 6 South cashes the spades', card, c => c.suit === 'S', 'a spade');
}

// ── Kantar Test Your Bridge Play 1.21 — no honour under declarer's honour ──
// 5C by South. W leads S3, dummy SJ, E SK, E switches D2 to South's DK.
// West's DQ would set up South's J10 for nothing: play a low diamond.
{
  const state = setup({
    hands: parseDeal('md|4ST7HJ2DKJTCAKJT54,SQ8532HKT43DQ854C,SJHAQ876D76CQ9832,SAK964H95DA932C76|').hands,
    leader: 'W', trump: 'C', declarer: 'S', contractLevel: 5,
    plays: [ 'W S 3', 'N S J', 'E S K', 'S S 7', 'E D 2', 'S D K' ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('TYBP 1.21 West plays low under the DK, not the DQ', card,
    c => c.suit === 'D' && c.rank !== 'Q', 'a low diamond');
}

// ── Kantar Test Your Bridge Play 1.18 — second hand wins with a sure winner ─
// 6H by South. After SA, HK and D5 to dummy's DA, dummy leads the D4. East
// (KJ8 2 left) can see every diamond but the 9, so the DJ wins for certain:
// ducking only lets the D9 win.
{
  const state = setup({
    hands: parseDeal('md|3SA96HKQJT96D95C95,SKQJT8H2D3CQT8732,S4HA8754DAQT64CA4,S7532H3DKJ872CKJ6|').hands,
    leader: 'W', trump: 'H', declarer: 'S', contractLevel: 6,
    plays: [ 'W S K', 'N S 4', 'E S 2', 'S S A', 'S H K', 'W H 2', 'N H 4', 'E H 3',
      'S D 5', 'W D 3', 'N D A', 'E D 7', 'N D 4' ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('TYBP 1.18 East wins with the DJ, not ducking to the D9', card,
    c => c.suit + c.rank === 'DJ', 'DJ');
}

// ── Kantar Test Your Bridge Play 4.2 — third hand high on partner's lead ───
// 4H by South. West cashes HK, HA, leads S9 (dummy's SA, spade ruffed), wins
// the DK and leads the C4; dummy (KJ2) plays the 2. East plays the CQ: it
// wins if partner has the CA, and only forces the ace if South has it.
{
  const state = setup({
    hands: parseDeal('md|1STHQT9876DAQTCA93,S92HAKDKJ9876CT54,SAQ7643HJ32D4CKJ2,SKJ85H54D532CQ876|').hands,
    leader: 'W', trump: 'H', declarer: 'S', contractLevel: 4,
    plays: [ 'W H K', 'N H 2', 'E H 4', 'S H 6', 'W H A', 'N H 3', 'E H 5', 'S H 7',
      'W S 9', 'N S A', 'E S 5', 'S S T', 'N S 3', 'E S 8', 'S H 8', 'W S 2',
      'S D Q', 'W D K', 'N D 4', 'E D 2', 'W C 4', 'N C 2' ],
  });
  state.carding = { NS: 'STD', EW: 'STD' };
  const card = selectCard(dds, state, new Set(['S']), 'S');
  check('TYBP 4.2 East plays the CQ third hand', card, c => c.suit + c.rank === 'CQ', 'CQ');
}

console.log(failures ? `\n${failures} case(s) failed` : '\nall cases ok');
process.exit(failures ? 1 : 0);
