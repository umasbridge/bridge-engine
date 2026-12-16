// bestPlay (src/suitcombo.js) on combinations with known answers.
import assert from 'node:assert/strict';
import { bestPlay, resolveHoldings } from '../index.js';

const pct = (x) => Math.round(x * 1000) / 10;

// AJ52 opposite K76, 3 tricks: the solver's README gives 77.1%; it computes 77.05%
let r = await bestPlay({ north: 'AJ52', south: 'K76', tricks: 3 });
assert.ok(Math.abs(r.lines[0].probability - 0.7705) < 0.001);

// AQ10 32 opposite 654, 4 tricks: lead from South towards the AQ10
r = await bestPlay({ north: 'AQ1032', south: '654', tricks: 4 });
assert.equal(r.lines[0].firstCard.seat, 'South');
assert.equal(r.splits.reduce((a, s) => a + s.ways, 0), 32);          // 2^5 layouts
const three = r.splits.find((s) => s.west === 3);
assert.deepEqual(three.holdings.map((h) => [h.west, h.ways]).sort(), [['Jxx', 3], ['KJx', 3], ['Kxx', 3], ['xxx', 1]]);
for (const l of r.lines) assert.ok(Math.abs(r.splits.reduce((a, s) => a + s.made[r.lines.indexOf(l)], 0) - l.probability) < 1e-9);

// AQ9 opposite J32 makes 2 tricks always; KJ9753 opposite a void can't make 4
assert.equal((await bestPlay({ north: 'AQ9', south: 'J32', tricks: 2 })).lines[0].probability, 1);
assert.equal((await bestPlay({ north: 'KJ9753', south: '', tricks: 4 })).lines.length, 0);

// Bad input
await assert.rejects(bestPlay({ north: 'AQz', south: '32', tricks: 2 }), /Not a card: Z/);
await assert.rejects(bestPlay({ north: 'AKQJT98', south: 'xxxxxxx', tricks: 2 }), /More than 13/);

// x = small card: the lowest ranks neither hand names, North's x's lowest
assert.deepEqual(resolveHoldings('AQ10xx', 'xxx'), { north: 'AQT32', south: '654' });
assert.deepEqual(resolveHoldings('AQ10xx', '654'), { north: 'AQT32', south: '654' });
r = await bestPlay({ north: 'AQ10xx', south: '654', tricks: 5 });
assert.equal(r.north, 'AQT32');
assert.equal(r.maxTricks, 5);
await assert.rejects(bestPlay({ north: 'AQ', south: 'Q3', tricks: 2 }), /in both hands/);
await assert.rejects(bestPlay({ north: 'AQ', south: '32', tricks: 3 }), /1 to 2/);

console.log('suitcombo: ok');
