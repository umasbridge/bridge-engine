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
  { name: 'Kantar TYBP 3.24: West plays second hand low on the C3, not the CQ from Q65',
    md: 'md|3SQJ63HA543D6CA983,SAK92HJ98DJ87CQ65,S75HKQ2DAQT2CKJT4,ST84HT76DK9543C72|', declarer: 'S', trump: null, level: 3,
    plays: 'W S2, N S5, E ST, S SQ, S C3', expect: ['C5', 'C6'] },
  { name: 'New Millennium 5: West, in with the SJ, continues spades (dummy threw a diamond)',
    md: 'md|1SA92HA653DK98CA75,SJ87643HJ8DJCK982,SQHKQ9DQ76432CJT4,SKT5HT742DAT5CQ63|', declarer: 'S', trump: null, level: 3,
    plays: 'W S6, N SQ, E SK, S S2, E ST, S S9, W SJ, N D2', expect: ['S3', 'S4', 'S7', 'S8'] },
  { name: 'New Millennium 5: West switches to clubs when dummy threw a club (beats 3NT)',
    md: 'md|1SA92HA653DK98CA75,SJ87643HJ8DJCK982,SQHKQ9DQ76432CJT4,SKT5HT742DAT5CQ63|', declarer: 'S', trump: null, level: 3,
    plays: 'W S6, N SQ, E SK, S S2, E ST, S S9, W SJ, N C4', expect: ['C2', 'C8', 'C9', 'CK'] },
  { name: 'New Millennium 10: East covers dummy\'s SJ with the SQ',
    md: 'md|1SAKT7HKQ42DA2CJ86,S96HT873DKJ943C54,SJ52HAJ65DT75CKQ7,SQ843H9DQ86CAT932|', declarer: 'S', trump: null, level: 3,
    plays: 'W D4, N D5, E DQ, S D2, E D8, S DA, W D3, N D7, S HK, W H3, N H5, E H9, S HQ, W H7, N H6, E C2, S H2, W H8, N HJ, E C3, N SJ', expect: ['SQ'] },
  { name: 'New Millennium 11: West keeps its spades, discarding a diamond on dummy\'s CA',
    md: 'md|2SAQ3HT843DAK842C6,SKT742HA6DQT973C4,SJ86HKQD65CAKJT92,S95HJ9752DJCQ8753|', declarer: 'S', trump: null, level: 3,
    plays: 'W S4, N S6, E S9, S SQ, S C6, W C4, N CK, E C3, N CA, E C5, S SA', expect: ['D3', 'D7', 'D9'] },
  { name: 'New Millennium 12: East ducks dummy\'s C10 (West has shown out; covering unblocks the clubs)',
    md: 'md|2SQT4H932DJ2CA9742,SK9752HQ87DQT65C3,SAJ6HAJ5DA873CKQT,S83HKT64DK94CJ865|', declarer: 'S', trump: null, level: 3,
    plays: 'W S5, N SA, E S3, S S4, N CK, E C5, S C2, W C3, N CQ, E C6, S C4, W D5, N CT', expect: ['C8'] },
  { name: 'New Millennium 15: East ducks dummy\'s CJ finesse, holding CKT53',
    md: 'md|2SK763HAJ5DKQ964C6,SA982HQ862DT82C94,SJ5HT43DA3CAQJ872,SQT4HK97DJ75CKT53|', declarer: 'S', trump: null, level: 3,
    plays: 'W S2, N SJ, E SQ, S SK, S C6, W C4, N CJ', expect: ['C3', 'C5'] },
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
