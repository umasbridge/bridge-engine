// Smoke test: the engine plays the computer seats of a known deal.
// Kantar for the Defense Vol 2, Board 2: 6♠ by S, West (the user) leads ♣K.
// Book: dummy plays low, partner the ♣3, declarer the ♣Q.

import assert from 'node:assert/strict';
import { parseDeal, initPlay, applyCard, loadSolver, selectCard } from '../index.js';

const dds = await loadSolver();
const deal = parseDeal('md|1SAKQJT987HT76DACQ,S65HK83D8643CAKJT,S42HAJ5DKQJT9C742,S3HQ942D752C98653|');
const state = initPlay({ hands: deal.hands, leader: 'W', trump: 'S', declarer: 'S', contractLevel: 6 });
applyCard(state, { suit: 'C', rank: 'K' });

const played = [];
for (let i = 0; i < 3; i++) {
  const seat = state.turn;
  const card = selectCard(dds, state, new Set(['W']), 'S');
  played.push(`${seat}:${card.suit}${card.rank}`);
  applyCard(state, card);
}
console.log(played.join(' '));
assert.deepEqual(played, ['N:C2', 'E:C3', 'S:CQ']);
console.log('ok');
