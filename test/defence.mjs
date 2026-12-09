// Double-dummy defenders (src/defence.js): positions from book declarer-play
// problems where the defender's card once went wrong. `node test/defence.mjs`.
import { parseDeal, initPlay, applyCard, loadSolver } from '../index.js';
import { ddDefenderCard } from '../src/defence.js';

const dds = await loadSolver();
const LHO = { N: 'E', E: 'S', S: 'W', W: 'N' };
const cases = [
  { name: 'Kantar TYBP 1.8: East ruffs the second club with the DQ',
    md: 'md|1SHKJDAKJ983CAJ987,S92HAQ5432D7C6542,S76543H86DT54CKQT,SAKQJT8HT97DQ62C3|', declarer: 'S', trump: 'D', level: 5,
    plays: 'W S9, N S3, E ST, S D3, S DA, W D7, N D4, E D2, S DK, W H2, N D5, E D6, S CA, W C2, N CT, E C3, S CJ, W C4, N CK', expect: ['DQ'] },
  { name: 'Kantar TYBP 1.27: East follows low under dummy\'s HA (and quickly)',
    md: 'md|3SAT8HDAQT8762CQ32,SK96HQJT742DJ5CK6,S742HA98DK93CAT54,SQJ53HK653D4CJ987|', declarer: 'S', trump: 'D', level: 5,
    plays: 'W HQ, N HA', expect: ['H3', 'H5', 'H6'], maxMs: 1000 },
  { name: 'Kantar TYBP 1.32: East ducks dummy\'s S2 (the SA gives declarer ten tricks)',
    md: 'md|3SKJ75HAQ765DA4CQ3,SQT93H2DK8652CK62,S42HKJT98DQTCAT84,SA86H43DJ973CJ975|', declarer: 'S', trump: 'H', level: 4,
    plays: 'W H2, N HT, E H3, S H5, N H8, E H4, S H6, W D2, N S2', expect: ['S6', 'S8'] },
  { name: 'Kantar TYBP 1.32: West, in with the SQ, returns a diamond (declarer must guess)',
    md: 'md|3SKJ75HAQ765DA4CQ3,SQT93H2DK8652CK62,S42HKJT98DQTCAT84,SA86H43DJ973CJ975|', declarer: 'S', trump: 'H', level: 4,
    plays: 'W H2, N HT, E H3, S H5, N H8, E H4, S H6, W D2, N S2, E S6, S SJ, W SQ', expect: ['D5', 'D6', 'D8'] },
  { name: 'Kantar TYBP 3.5: East, in with the SK, returns a spade, not the DA (sets up dummy\'s DK)',
    md: 'md|3SA72H97532DT3CA84,SJT96HQJ4DJ976CJ6,SQ3HAKT8DK4CKQ953,SK854H6DAQ852CT72|', declarer: 'S', trump: 'H', level: 4,
    plays: 'W SJ, N SQ, E SK, S S2', expect: ['S4', 'S5', 'S8'] },
];

let bad = 0;
for (const c of cases) {
  const st = initPlay({ hands: parseDeal(c.md).hands, leader: LHO[c.declarer], trump: c.trump, declarer: c.declarer, contractLevel: c.level });
  for (const p of c.plays.split(',').map(x => x.trim())) {
    const [seat, card] = p.split(' ');
    if (st.turn !== seat || !st.remaining[seat][card[0]].includes(card[1])) throw new Error(`${c.name}: ${p} not playable`);
    applyCard(st, { suit: card[0], rank: card[1] });
  }
  const t = Date.now();
  const got = ddDefenderCard(dds, st);
  const ms = Date.now() - t, key = got.suit + got.rank;
  const ok = c.expect.includes(key) && (!c.maxMs || ms <= c.maxMs);
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}: ${key} (${ms}ms)${ok ? '' : ` expected ${c.expect.join('/')}`}`);
}
if (bad) process.exit(1);
