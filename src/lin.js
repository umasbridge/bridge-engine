// lin.js — reading deals, auctions and recorded play from BBO LIN strings.

import { SUIT_ORDER, sideOf } from './game.js';

function parseDeal(lin) {
  const m = lin.match(/md\|(\d?)([^|]+)\|/);
  if (!m) return null;
  const dealer    = ['S','W','N','E'][(+m[1] - 1 + 4) % 4];
  const parts     = m[2].split(',').map(s => s.trim()).filter(Boolean);
  const seatOrder = ['S','W','N','E'];
  const hands     = {};
  for (let i = 0; i < 4; i++) {
    const seat = seatOrder[i], h = parts[i] || '';
    hands[seat] = {};
    for (const su of SUIT_ORDER) {
      const sm = h.match(new RegExp(su + '([AKQJT98765432]*)'));
      hands[seat][su] = sm ? sm[1].split('') : [];
    }
  }
  if (parts.length < 4) {
    const allRanks = 'AKQJT98765432'.split('');
    const missing  = seatOrder[3];
    hands[missing] = {};
    for (const su of SUIT_ORDER) {
      const used = new Set(seatOrder.slice(0, 3).flatMap(s => hands[s][su]));
      hands[missing][su] = allRanks.filter(r => !used.has(r));
    }
  }
  return { hands, dealer };
}

function parseLead(lin) {
  const m = lin.match(/pc\|([SHDC])([AKQJT98765432])\|/i);
  return m ? { suit: m[1].toUpperCase(), rank: m[2].toUpperCase() } : null;
}

function seatWithCard(hands, suit, rank) {
  return ['N','E','S','W'].find(seat => hands[seat]?.[suit]?.includes(rank)) ?? null;
}

function parseAuction(lin, dealer) {
  const mb = lin.match(/mb\|([^|]+)\|/g);
  if (!mb) return null;
  // Normalise calls: '1S!' (alerted) → '1S', '3NT' → '3N', 'D'/'R' → 'X'/'XX', 'PASS' → 'P'.
  const CALLS = { D: 'X', DBL: 'X', R: 'XX', RDBL: 'XX', PASS: 'P' };
  const bids = mb.map(m => {
    const call = m.slice(3, -1).trim().toUpperCase().replace(/!+$/, '').replace(/^([1-7])NT$/, '$1N');
    return CALLS[call] || call;
  });
  const seatOrder = ['N','E','S','W'];
  const dealerIdx = seatOrder.indexOf(dealer);
  const firstBidInDenom = {};
  let contractBid = null, doubled = '', lastBidder = null;
  for (let i = 0; i < bids.length; i++) {
    const bid  = bids[i].toUpperCase();
    const seat = seatOrder[(dealerIdx + i) % 4];
    if (bid === 'P' || bid === 'AP') continue;
    if (bid === 'X')  { doubled = 'X';  continue; }
    if (bid === 'XX') { doubled = 'XX'; continue; }
    const bm = bid.match(/^(\d)([SHDCN])$/);
    if (bm) {
      contractBid = bid; doubled = ''; lastBidder = seat;
      const denom = bm[2], side = sideOf(seat);
      if (!firstBidInDenom[denom]) firstBidInDenom[denom] = {};
      if (!firstBidInDenom[denom][side]) firstBidInDenom[denom][side] = seat;
    }
  }
  if (!contractBid) return null;
  const bm = contractBid.match(/^(\d)([SHDCN])$/);
  const level = +bm[1], denom = bm[2];
  const declarerSide = sideOf(lastBidder);
  const declarer = firstBidInDenom[denom]?.[declarerSide] ?? lastBidder;
  const trump = denom === 'N' ? null : denom;
  return { level, denom, doubled, declarer, trump };
}

// Fallback contract for LINs without an auction: '6D', '3NT', '4SX' + declarer seat.
function parseContractOpt(contract, declarer) {
  const m = String(contract || '').trim().toUpperCase().match(/^([1-7])(NT|N|S|H|D|C)(XX|X)?$/);
  if (!m) return null;
  const denom = m[2] === 'NT' ? 'N' : m[2];
  return { level: +m[1], denom, doubled: m[3] || '', declarer: declarer || null, trump: denom === 'N' ? null : denom };
}

function parseScriptCards(lin) {
  const cards = [];
  for (const m of lin.matchAll(/pc\|([SHDC])([AKQJT98765432])\|/gi))
    cards.push({ suit: m[1].toUpperCase(), rank: m[2].toUpperCase() });
  if (cards.length >= 2 && cards[0].suit === cards[1].suit && cards[0].rank === cards[1].rank)
    cards.shift();
  return cards;
}

export { parseDeal, parseLead, seatWithCard, parseAuction, parseContractOpt, parseScriptCards };
