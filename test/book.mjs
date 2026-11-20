// Book-problem defence corpus. Each case in book-cases.json replays a book
// problem's play up to a point where the solution says (or clearly implies)
// what a defender should play, and checks the computer defender's card.
// Cases hold deals, plays and a short note in our own words — no book prose.
//
// Sources: the bsd-problems `bp_problems` table (defence problems, and the
// defensive moments in declarer-play problems). All the books assume STANDARD
// attitude and count, so the cases run with STD carding for both sides (the
// engine's own default is UDCA).
//
// `ddClass` (recorded when the case was made) says what double-dummy thinks of
// the book's card on this exact deal:
//   dd-decisive  the book card is better DD — a miss here is a real bug
//   dd-equal     all cards are DD-equal; the book card makes declarer's life
//                harder (the practical / search-first target)
//   dd-contrary  the book card is worse DD on this deal (single-dummy reasoning)
// `known: true` marks cases the engine does not meet yet: reported (KNOWN, or
// FIXED once passing) but they do not fail the run.
//
// BOOK_FILTER=<text> runs only cases whose book or id contains <text>.
// BOOK_REFLAG=1 rewrites the known flags in book-cases.json from this run
// (after an engine change: promotes FIXED cases, never adds new FAILs silently
// — review the FAIL list before re-flagging).

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseDeal, initPlay, applyCard, loadSolver, selectCard } from '../index.js';

const dds = await loadSolver();
const cases = JSON.parse(readFileSync(new URL('./book-cases.json', import.meta.url)));
const filter = process.env.BOOK_FILTER;
const LHO = { N: 'E', E: 'S', S: 'W', W: 'N' };

function matches(expect, c) {
  const k = c.suit + c.rank;
  if (expect.cards) return expect.cards.includes(k);
  if (expect.suits) return expect.suits.includes(c.suit);
  if (expect.not) return !expect.not.includes(k) && !expect.not.includes(c.suit);
  throw new Error('bad expect ' + JSON.stringify(expect));
}

const tally = {};
let failures = 0;
for (const cs of cases) {
  if (filter && !`${cs.book} ${cs.id}`.includes(filter)) continue;
  const name = `${cs.book.slice(0, 28)} #${cs.num} ${cs.seat}`;
  const state = initPlay({
    hands: parseDeal(cs.md).hands, leader: LHO[cs.declarer], trump: cs.trump,
    declarer: cs.declarer, contractLevel: cs.level, carding: { NS: 'STD', EW: 'STD' },
  });
  for (const mv of cs.plays.split(',').map(s => s.trim()).filter(Boolean)) {
    const [seat, card] = mv.split(' ');
    assert.equal(state.turn, seat, `${name}: expected ${seat} to play but turn is ${state.turn} (at "${mv}")`);
    assert.ok(state.remaining[seat][card[0]].includes(card[1]), `${name}: ${seat} does not hold ${card}`);
    applyCard(state, { suit: card[0], rank: card[1] });
  }
  assert.equal(state.turn, cs.seat, `${name}: turn is ${state.turn}`);
  const c = selectCard(dds, state, new Set([cs.declarer]), cs.declarer);
  const ok = matches(cs.expect, c);
  const tag = ok ? (cs.known ? 'FIXED' : 'ok  ') : (cs.known ? 'KNOWN' : 'FAIL');
  const t = (tally[cs.ddClass || '?'] ??= { ok: 0, known: 0, fail: 0 });
  if (ok) t.ok++; else if (cs.known) t.known++; else { t.fail++; failures++; }
  if (process.env.BOOK_REFLAG) { if (ok) delete cs.known; else cs.known = true; }
  if (!ok || cs.known || process.env.BOOK_VERBOSE)
    console.log(`${tag} ${name}  engine ${c.suit}${c.rank}, book ${JSON.stringify(cs.expect)} [${cs.ddClass}] ${cs.note}`);
}

if (process.env.BOOK_REFLAG && !filter)
  writeFileSync(new URL('./book-cases.json', import.meta.url), JSON.stringify(cases, null, 1) + '\n');
for (const [k, v] of Object.entries(tally))
  console.log(`book ${k.padEnd(12)} ok ${v.ok}  known ${v.known}  failing ${v.fail}`);
if (failures) { console.log(`\n${failures} book case(s) failed`); process.exit(1); }
