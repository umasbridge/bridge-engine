// Book-problem defence corpus. Each case replays the book's line of a
// declarer-play problem up to a point where the solution says (or implies) what
// the defence should do, then checks the computer defender's card. The book's
// prose is not copied here; the note gives the reason in our own words.
//
// Sources:
//   RL n  — Rubens & Lukacs, Test Your Play as Declarer (Vol 1), problem n
//   SSQ n — Test Your Bridge Technique: The Simple Squeeze, problem n
//
// `known: true` marks positions the engine does not get right yet. Every
// "known" case so far is DD-neutral: all the defender's cards give the same
// double-dummy result, and the right card is the one that makes declarer's
// job harder (the search-first target, see P54b in cases.mjs).

import assert from 'node:assert/strict';
import { parseDeal, initPlay, applyCard, loadSolver, selectCard } from '../index.js';

const dds = await loadSolver();

let failures = 0, known = 0, passed = 0;

function run({ name, md, trump, level, plays, expect, expectation, known: isKnown = false }) {
  const deal = parseDeal(md);
  const state = initPlay({ hands: deal.hands, leader: 'W', trump, declarer: 'S', contractLevel: level });
  for (const mv of plays.split(',').map(s => s.trim())) {
    const [seat, card] = mv.split(' ');
    assert.equal(state.turn, seat, `${name}: expected ${seat} to play but turn is ${state.turn} (at "${mv}")`);
    assert.ok(state.remaining[seat][card[0]].includes(card[1]), `${name}: ${seat} does not hold ${card}`);
    applyCard(state, { suit: card[0], rank: card[1] });
  }
  const c = selectCard(dds, state, new Set(['S']), 'S');
  const ok = expect(c);
  const tag = ok ? (isKnown ? 'FIXED' : 'ok  ') : (isKnown ? 'KNOWN' : 'FAIL');
  console.log(`${tag} ${name}  (engine played ${c.suit}${c.rank}; expected ${expectation})`);
  if (ok) passed++; else if (isKnown) known++; else failures++;
}

const is   = (suit, rank) => c => c.suit === suit && c.rank === rank;
const suit = s => c => c.suit === s;

const RL9  = 'md|1SQJT972H2DAQ4CQ85,SA863HQJ97D95C432,S54HKT63DK83CAKJT,SKHA854DJT762C976|';
const RL11 = 'md|1SA54HKJ42D982CA64,SQJ63HAQT753DQC85,S982HDAKJT63CKQJT,SKT7H986D754C9732|';
const RL44 = 'md|3SAKTHJ4DQ962CAQT4,SQ9853H853D5C8753,S6HKQ62DK843CKJ96,SJ742HAT97DAJT7C2|';
const RL55 = 'md|1SAQJT85HA52DAT3C2,S96HQT9DKQ9C97543,SK432HKJ43DJ52CQJ,S7H876D8764CAKT86|';
const RL68 = 'md|1SA86542HAK4D943CA,SQJTHQT52D86CQJT5,SK973H863DKQT2C86,SHJ97DAJ75CK97432|';
const RL78 = 'md|1SAKJHK43D3CAQ9874,ST8743HAJ9DQJT2C5,S2H862DA95CKJT632,SQ965HQT75DK8764C|';
const RL86 = 'md|1SAKQHAKDQJT98CQ75,ST8543HQT43DA753C,S76H862D42CKJ6432,SJ92HJ975DK6CAT98|';
const RL88 = 'md|1SAQ6HAKDQJT98CQ65,ST8543HQT43DA753C,SK7H862D42CKJ8432,SJ92HJ975DK6CAT97|';
const SSQ27 = 'md|2SAQT943HK84DCA954,S52HAQJ7632DT86C7,SKJ7H5DAK943CK862,S86HT9DQJ752CQJT3|';

// RL 9 — 4S. Declarer wrongly covers the HQ: East wins and keeps forcing
// declarer in hearts until West's long trump scores.
run({ name: 'RL9a East wins the HA', md: RL9, trump: 'S', level: 4,
  plays: 'W HQ, N HK', expect: is('H', 'A'), expectation: 'HA' });
run({ name: 'RL9b East forces with a heart', md: RL9, trump: 'S', level: 4,
  plays: 'W HQ, N HK, E HA, S H2', expect: suit('H'), expectation: 'a heart' });

// RL 11 — 6D. Declarer wins the first spade and draws two trumps before
// giving up a spade: East wins and leads a third spade, killing the ruff.
run({ name: 'RL11 East leads the third spade', md: RL11, trump: 'D', level: 6,
  plays: 'W SQ, N S2, E S7, S SA, S D2, W DQ, N DA, E D4, N DK, E D5, S D8, W S3, N S8, E SK, S S4, W S6',
  expect: suit('S'), expectation: 'a spade' });

// RL 44 — 3NT. Dummy leads a low heart towards the jack: rising with the ace
// hands declarer nine tricks.
run({ name: 'RL44 East ducks the heart', md: RL44, trump: null, level: 3,
  plays: 'W S5, N S6, E SJ, S SA, S C4, W C3, N CK, E C2, N H2',
  expect: c => !(c.suit === 'H' && c.rank === 'A'), expectation: 'a low heart' });

// RL 55 — 4S. Declarer has drawn trumps, cashed the top hearts and led a club.
// East must win, switch to a diamond, and West (after declarer ducks) must
// return a club to East.
const RL55_LINE = 'W S9, N S2, E S7, S SA, S SQ, W S6, N S3, E C6, S SJ, W C9, N S4, E C8, '
  + 'S H2, W H9, N HK, E H8, N H3, E H6, S HA, W HT, S C2, W C7, N CQ';
run({ name: 'RL55a East wins the club', md: RL55, trump: 'S', level: 4,
  plays: RL55_LINE, expect: c => c.suit === 'C' && c.rank !== 'T', expectation: 'CA or CK' });
run({ name: 'RL55b East switches to a diamond', md: RL55, trump: 'S', level: 4,
  plays: RL55_LINE + ', E CA', expect: suit('D'), expectation: 'a diamond' });
run({ name: 'RL55c West returns a club', md: RL55, trump: 'S', level: 4,
  plays: RL55_LINE + ', E CA, E D4, S D3, W DQ, N D2', expect: suit('C'), expectation: 'a club' });

// RL 68 — 4S, East void in trumps. East takes the DK with the ace. A heart
// return is best: a club gives declarer a ruff in dummy, i.e. the entry he
// needs to lead diamonds towards dummy again. All returns are DD-equal.
run({ name: 'RL68 East returns a heart', md: RL68, trump: 'S', level: 4,
  plays: 'W CQ, N C6, E CK, S CA, S SA, W SQ, N S3, E C2, S D3, W D6, N DK, E DA',
  expect: suit('H'), expectation: 'a heart', known: true });

// RL 78 — 6C. Declarer leads a heart to the king at trick two. West should
// take the HA and return a heart.
const RL78_LINE = 'W DQ, N DA, E D4, S D3, N H2, E HT, S HK';
run({ name: 'RL78a West takes the HA', md: RL78, trump: 'C', level: 6,
  plays: RL78_LINE, expect: is('H', 'A'), expectation: 'HA' });
run({ name: 'RL78b West returns a heart', md: RL78, trump: 'C', level: 6,
  plays: RL78_LINE + ', W HA', expect: suit('H'), expectation: 'a heart' });

// RL 86 — 3NT, East has all four clubs. Declarer leads the CQ: East must
// hold off the ace.
run({ name: 'RL86 East ducks the CQ', md: RL86, trump: null, level: 3,
  plays: 'W S4, N S6, E SJ, S SA, S CQ, W S3, N C2',
  expect: c => !(c.suit === 'C' && c.rank === 'A'), expectation: 'a low club' });

// RL 88 — 3NT. East has held up in clubs and wins the second round: a
// heart switch is the only return that holds declarer.
run({ name: 'RL88 East switches to a heart', md: RL88, trump: null, level: 3,
  plays: 'W S4, N S7, E S9, S SQ, S CQ, W H3, N CK, E C7, N C2, E C9, S C5, W S3',
  expect: suit('H'), expectation: 'a heart' });

// SSQ 27 — 6S, trump lead. West wins the HA and must return a trump to stop
// a heart ruff in dummy (after a heart return declarer simply ruffs and has
// 12 tricks). All returns are DD-equal because a squeeze also makes.
run({ name: 'SSQ27a West returns a trump (book line)', md: SSQ27, trump: 'S', level: 6,
  plays: 'W S2, N SK, E S6, S S3, N D3, E D2, S S4, W D6, S HK, W HA, N H5, E H9',
  expect: suit('S'), expectation: 'the S5' });
run({ name: 'SSQ27b West returns a trump (hearts first)', md: SSQ27, trump: 'S', level: 6,
  plays: 'W S2, N SK, E S6, S S3, N H5, E H9, S HK, W HA',
  expect: suit('S'), expectation: 'the S5' });

console.log(`book: ${passed} ok, ${known} known, ${failures} failing`);
if (failures) process.exit(1);
