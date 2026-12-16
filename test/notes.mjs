// Engine notes (src/notes.js): the author's script and per-seat modes, routed by selectCard.
import assert from 'node:assert/strict';
import { parseDeal, initPlay, applyCard, loadSolver, selectCard, seatMode, normalizeNotes, parseNoteCard } from '../index.js';

const dds = await loadSolver();
const card = c => c && c.suit + c.rank;
let failures = 0;
function check(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (e) { failures++; console.log('FAIL', name, '\n     ', e.message); }
}
function position(md, { leader, trump, declarer, level, play }) {
  const { hands } = parseDeal(`md|${md}|`);
  const state = initPlay({ hands, leader, trump, declarer, contractLevel: level });
  for (const c of play) applyCard(state, parseNoteCard(c));
  return state;
}

// Killing Defence 1.7 (Kelsey p.24): 6♣ by South. West leads ♦3, dummy ♦6, East wins ♦A
// and switches to the ♥10 (Kelsey's line). West has ♥A. Double dummy, declarer plays the ♥J
// and makes; Kelsey hopes he "may suspect you of the wrong subterfuge and go up with the king".
const KD17 = '1SJHKJ72D9CAKQ8742,SQ63HA8543D108432C,SA1098742HDJ76CJ106,SK5HQT96DAKQ5C953'
  .replace(/10/g, 'T');
const kd17 = () => position(KD17, { leader: 'W', trump: 'C', declarer: 'S', level: 6,
  play: ['♦3', '♦6', '♦A', '♦9', '♥10'] });
const user = new Set(['E']);

check('parse note cards', () => {
  assert.deepEqual(parseNoteCard('♥10'), { suit: 'H', rank: 'T' });
  assert.deepEqual(parseNoteCard('dq'), { suit: 'D', rank: 'Q' });
  assert.equal(parseNoteCard('♥1'), null);
});

check('malformed rules are dropped, not thrown', () => {
  const n = normalizeNotes({ modes: { partner: 'magic' }, script: [{ when: { seat: 'S' }, play: 'zz' }] });
  assert.deepEqual(n, { modes: {}, script: [] });
});

check('KD 1.7 script: declarer goes up with the ♥K', () => {
  const notes = { script: [{ when: { trick: 2, seat: 'S', trick_so_far: ['♥10'] }, play: '♥K' }] };
  assert.equal(card(selectCard(dds, kd17(), user, 'S', { notes })), 'HK');
});

check('KD 1.7 declarer mode dd: double-dummy declarer plays the ♥J', () => {
  assert.equal(card(selectCard(dds, kd17(), user, 'S', { notes: { modes: { declarer: 'dd' } } })), 'HJ');
});

check('script that does not match falls through to the mode', () => {
  const notes = { modes: { declarer: 'dd' }, script: [{ when: { trick: 3, seat: 'S' }, play: '♥K' }] };
  assert.equal(card(selectCard(dds, kd17(), user, 'S', { notes })), 'HJ');
});

check('an illegal script card is skipped', () => {
  const notes = { modes: { declarer: 'dd' }, script: [{ when: { seat: 'S' }, play: '♠J' }] }; // must follow hearts
  assert.equal(card(selectCard(dds, kd17(), user, 'S', { notes })), 'HJ');
});

// Killing Defence 1.2 (p.19): 4♥ by South; East (user) won ♣A at trick 1.
const KD12 = '1SAJ8HQJT73DAK2CT6,SKT63H542DJT874C3,SQ94HA96D3CKQJ872,S752HK8DQ965CA954';
check('no opts behaves exactly as before', () => {
  const s = () => { const st = position(KD12, { leader: 'W', trump: 'H', declarer: 'S', level: 4,
    play: ['♣3', '♣2', '♣A', '♣10', '♠2'] }); return st; };          // East switches to a spade; South to play
  assert.equal(card(selectCard(dds, s(), user, 'S')), card(selectCard(dds, s(), user, 'S', {})));
});

check('seat modes and defaults', () => {
  const st = kd17();                                                   // South (declarer) to play
  assert.equal(seatMode(st, user, 'S', null, {}), 'engine');
  assert.equal(seatMode(st, user, 'S', normalizeNotes({ modes: { declarer: 'dd' } }), {}), 'dd');
  const west = { ...st, turn: 'W' };
  assert.equal(seatMode(west, user, 'S', normalizeNotes({ modes: { partner: 'dd' } }), {}), 'dd');
  assert.equal(seatMode(west, user, 'S', null, {}), 'engine');
  assert.equal(seatMode(west, new Set(['S', 'N']), 'S', null, { ddDefence: true }), 'dd');   // declarer problem
  assert.equal(seatMode(west, new Set(['S', 'N']), 'S', null, {}), 'engine');               // games
  assert.equal(seatMode(west, new Set(['S', 'N']), 'S', normalizeNotes({ modes: { defenders: 'engine' } }), { ddDefence: true }), 'engine');
});

if (failures) { console.log(`${failures} notes test(s) failed`); process.exit(1); }
console.log('notes: ok');
process.exit(0);
