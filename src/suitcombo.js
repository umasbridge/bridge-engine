// suitcombo.js — best play of a single suit combination ("AQ1032 opposite 654, 4 tricks").
//
// Built on the vendored jdh8/suit-combination solver (../suitcombo, Apache-2.0). No
// dependencies, no DOM: runs in node and the browser. The wasm is embedded, so it loads
// anywhere; it's only loaded on the first call.
//
//   import { bestPlay } from 'bridge-engine';           // or '/bridge-engine/index.js'
//   const r = await bestPlay({ north: 'AQ1032', south: '654', tricks: 4 });
//   r.lines[0].probability   // 0.6557…
//
// Model (the solver's, as in Pavlicek's tables and SuitPlay): unlimited entries to both hands,
// only tricks in this suit count, the defenders see all the cards and defend as well as
// possible, missing cards split by vacant places with no other information.
//
// The solver finds the single best line. Alternatives: along the best line's main path (the
// defenders following with their smallest cards), each of declarer's decisions in the first
// three tricks is tried with every other card, the rest played as well as possible from there
// (Solver::deviate, our patch to the solver: exact, against the defenders' best answer to the
// whole line). Then the same once more from the best few of those. Lines that make on exactly
// the same holdings are the same line; the top `top` distinct ones are returned.

const RANKS = '23456789TJQKA'; // index + 2 = the solver's rank value
const rankOf = (c) => RANKS.indexOf(c) + 2;
const cardText = (c) => (c === 'T' ? '10' : c);
const cardsText = (cards) => [...cards].map(cardText).join('/');
const rankText = (r) => (r === null ? '–' : cardText(RANKS[r - 2]));

// ---------------------------------------------------------------------------------------
// Input

// Cards in raw text: ranks as 'A'…'2' ('10' or 'T' for the ten), 'X' for a small card
const tokens = (text) => String(text ?? '').toUpperCase().replace(/10/g, 'T').match(/[2-9TJQKAX]/g) || [];

const smallCards = (text) => tokens(text).filter((c) => c === 'X').length;

/** "aq1032", "A Q 10 3 2", "AQT32" -> "AQT32": the named ranks, descending, duplicates and x's dropped. */
export function normalizeHolding(text) {
  return [...new Set(tokens(text).filter((c) => c !== 'X'))].sort((a, b) => rankOf(b) - rankOf(a)).join('');
}

/**
 * Both hands with each x ("small card") made the lowest rank neither hand names (North's x's get the lowest):
 * AQ10xx opposite xxx -> { north: 'AQT32', south: '654' }.
 */
export function resolveHoldings(north, south) {
  const n = normalizeHolding(north);
  const s = normalizeHolding(south);
  const free = [...RANKS].filter((c) => !n.includes(c) && !s.includes(c));
  const take = (k) => free.splice(0, k).join('');
  const sort = (h) => [...h].sort((a, b) => rankOf(b) - rankOf(a)).join('');
  const north2 = sort(n + take(smallCards(north)));
  const south2 = sort(s + take(smallCards(south)));
  return { north: north2, south: south2 };
}

/** Why `north`/`south` (raw text, x = small card) can't be analyzed, or '' if they can. */
export function holdingProblem(north, south) {
  const bad = (String(north ?? '') + ' ' + String(south ?? '')).toUpperCase()
    .replace(/10/g, '').replace(/[\s,\-]/g, '').replace(/[2-9TJQKAX]/g, '');
  if (bad) return `Not a card: ${[...new Set(bad)].join(' ')}. Use A K Q J 10 (or T) 9 … 2, or x for a small card.`;
  const n = normalizeHolding(north);
  const s = normalizeHolding(south);
  const both = [...n].filter((c) => s.includes(c));
  if (both.length) return `${both.map(cardText).join(', ')} in both hands.`;
  const count = n.length + s.length + smallCards(north) + smallCards(south);
  if (!count) return 'Enter the North and South cards.';
  if (count > 13) return 'More than 13 cards in the suit.';
  if (count === 13) return 'The defenders hold no cards in this suit.';
  return '';
}

// ---------------------------------------------------------------------------------------
// Solver loading

let _trainer = null;
async function loadTrainer() {
  if (!_trainer) {
    _trainer = Promise.all([import('../suitcombo/solver.js'), import('../suitcombo/wasm.js')]).then(([m, w]) => {
      const bin = atob(w.default);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      m.initSync({ module: bytes });
      return m.Trainer;
    });
  }
  return _trainer;
}

const parse = (json) => {
  const v = JSON.parse(json);
  if (v && v.interrupted) throw new Error('The search ran out of time or memory for this combination.');
  return v;
};

const choose = (n, k) => {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
};

// ---------------------------------------------------------------------------------------
// The analysis

/**
 * Best lines for making `tricks` tricks with `north` opposite `south`.
 *
 * @param {object} o
 * @param {string} o.north, o.south   cards in the suit, any format ("AQ1032", "a q t x x"; x = small card); "" = void
 * @param {number} o.tricks           tricks needed
 * @param {'either'|'North'|'South'} [o.leadFrom='either']  hand the first card must come from
 * @param {number} [o.top=3]          most lines to return
 * @param {number} [o.timeLimitMs=20000]  per solver search; past it the call throws
 * @returns {Promise<{
 *   north: string, south: string, tricks: number, leadFrom: string, maxTricks: number,
 *   lines: { probability: number, headline: string, steps: object[],
 *            firstCard: {seat, cards}, makes: boolean[] }[],
 *   splits: { west: number, east: number, ways: number, probability: number,
 *             made: number[],   // per line: probability of this split AND the line making
 *             madeWays: number[], // per line: how many of the split's `ways` it makes on
 *             holdings: { west: string, east: string, ways: number, probability: number, makes: boolean[] }[] }[],
 * }>}
 * `lines` is empty when no line can make the target. `steps` is the full line as a tree (see
 * planTree). Holdings show the lowest group of equal small cards as x's and a group held in
 * part as "(1 of 1098)". Throws Error with a readable message on bad input.
 */
export async function bestPlay(options) {
  try {
    return await analyzeCombination(options);
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e)); // the solver throws strings
  }
}

async function analyzeCombination({ north, south, tricks, leadFrom = 'either', top = 3, timeLimitMs = 20000 }) {
  const problem = holdingProblem(north, south);
  if (problem) throw new Error(problem);
  const { north: n, south: s } = resolveHoldings(north, south);
  const maxTricks = Math.max(n.length, s.length);
  if (!Number.isInteger(tricks) || tricks < 1 || tricks > maxTricks) throw new Error(`Tricks needed must be 1 to ${maxTricks}.`);
  if (!['either', 'North', 'South'].includes(leadFrom)) throw new Error(`leadFrom must be 'either', 'North' or 'South'.`);

  const Trainer = await loadTrainer();
  const t = new Trainer(n, s, null);
  let layouts, best, found;
  try {
    t.set_budget(timeLimitMs);
    best = parse(t.best_line(tricks));
    layouts = JSON.parse(t.layouts());
    const total = best.analysis.total;
    const score = (g) => g.reduce((a, x, i) => a + (x >= tricks ? layouts[i].weight : 0), 0);
    found = new Map(); // which layouts make -> line (the first found: the simplest change)
    const add = (l) => {
      const key = l.makes.map(Number).join('');
      if (!found.has(key)) found.set(key, l);
    };
    const line = (id, plan, guarantee) => ({ id, plan, makes: guarantee.map((x) => x >= tricks), score: score(guarantee), total });
    // Every other card at each of the line's main decisions, each played on as well as possible
    const deviations = (l) => {
      for (const { plays, alts } of decisions(l.plan, n, s)) {
        for (const r of alts) {
          try {
            const d = JSON.parse(t.deviate(l.id, JSON.stringify(plays), r, tricks));
            add(line(d.id, d.plan, d.tricks));
          } catch { /* not declarer's card to play there, or out of time */ }
        }
      }
    };
    const fromSeat = (l) => leadFrom === 'either' || l.plan.seat === leadFrom;
    const ranked = () => [...found.values()].filter((l) => l.score > 0 && fromSeat(l)).sort((a, b) => b.score - a.score);
    const first = line(best.id, best.analysis.plan, best.analysis.guarantee);
    add(first);
    deviations(first);
    for (const l of ranked().filter((x) => x !== first).slice(0, top)) deviations(l);
    found = ranked().slice(0, top);
  } finally {
    t.free();
  }
  if (!found.length && leadFrom !== 'either' && !(leadFrom === 'North' ? n : s)) throw new Error(`${leadFrom} has no cards to lead.`);
  const lines = found.map((l) => ({
    probability: l.score / l.total,
    headline: headline(l.plan, n, s),
    steps: planTree(l.plan, n, s),
    firstCard: { seat: l.plan.seat, cards: l.plan.cards },
    makes: l.makes,
  }));
  return { north: n, south: s, tricks, leadFrom, maxTricks, lines, splits: splitTable(lines, layouts, best.analysis.total) };
}

// Declarer's decisions along `plan`'s main path (the defenders' smallest cards, following
// suit when they can) in the first `tricks` tricks: the cards played before each, as the
// solver's ranks (null = a discard or showing out), and the other cards declarer could play
// there (any card of either hand to lead, else a card of the hand to play)
function decisions(plan, north, south, tricks = 3) {
  const hands = { North: new Set([...north].map(rankOf)), South: new Set([...south].map(rankOf)) };
  const out = [];
  const plays = [];
  let pos = 0;
  for (let node = plan, done = 0; node && done < tricks;) {
    if (node.kind === 'declarer') {
      const own = new Set([...(node.cards || '')].map(rankOf));
      const pool = pos === 0 ? [...hands.North, ...hands.South] : [...hands[node.seat]];
      const alts = pool.filter((r) => !own.has(r));
      if (alts.length) out.push({ plays: [...plays], alts });
      const card = own.size ? Math.max(...own) : null;
      if (card) hands[node.seat].delete(card);
      plays.push(card);
      node = node.then;
    } else if (node.kind === 'defender') {
      const [labels, sub] = [...node.branches].sort((a, b) => (pick(a[0]) ?? 99) - (pick(b[0]) ?? 99))[0];
      plays.push(pick(labels));
      node = sub;
    } else {
      break;
    }
    pos = (pos + 1) % 4;
    if (pos === 0) done++;
  }
  return out;
}

// One defender's share of each group of equal cards
function holdingText(classes, counts, lowest) {
  const parts = [];
  classes.forEach(([cards], i) => {
    const k = counts[i];
    if (!k) return;
    const t = cards.replace(/T/g, '10');
    if (i === lowest) parts.push('x'.repeat(k));
    else if (k === cards.length) parts.push(t);
    else parts.push(` (${k} of ${t}) `);
  });
  return parts.join('').replace(/\s+/g, ' ').trim() || '—';
}

// Rows per West–East split (West's length, longest first), each with its grouped holdings
function splitTable(lines, layouts, total) {
  if (!layouts.length) return [];
  const w0 = layouts[0].west;
  const order = w0.map((_, i) => i).sort((a, b) => rankOf(w0[b][0][0]) - rankOf(w0[a][0][0]));
  const classes = order.map((i) => w0[i]);
  const sizes = classes.map(([cards]) => cards.length);
  const last = classes.length - 1;
  const lowest = last >= 0 && sizes[last] > 1 ? last : -1;
  const missing = sizes.reduce((a, k) => a + k, 0);

  const bySplit = new Map();
  layouts.forEach((lay, idx) => {
    if (!lay.weight) return;
    const w = order.map((i) => lay.west[i][1]);
    const e = w.map((k, i) => sizes[i] - k);
    const wl = w.reduce((a, k) => a + k, 0);
    if (!bySplit.has(wl)) bySplit.set(wl, { west: wl, east: missing - wl, ways: 0, probability: 0, made: lines.map(() => 0), madeWays: lines.map(() => 0), holdings: [] });
    const row = bySplit.get(wl);
    const ways = w.reduce((p, k, i) => p * choose(sizes[i], k), 1);
    const p = lay.weight / total;
    row.ways += ways;
    row.probability += p;
    lines.forEach((l, j) => { if (l.makes[idx]) { row.made[j] += p; row.madeWays[j] += ways; } });
    row.holdings.push({ west: holdingText(classes, w, lowest), east: holdingText(classes, e, lowest), ways, probability: p, makes: lines.map((l) => l.makes[idx]) });
  });
  return [...bySplit.values()]
    .sort((a, b) => b.west - a.west)
    .map((r) => ({ ...r, holdings: r.holdings.sort((a, b) => b.probability - a.probability) }));
}

// ---------------------------------------------------------------------------------------
// Telling a plan in bridge language. Adapted from jdh8/suit-combination web/render.js
// (Apache-2.0), with small cards told as "low" (declarer) and "x" (defenders), and a
// short summary ("Low to the Q; then low to the 10.").

const missingRanks = (north, south) =>
  new Set([...RANKS].filter((c) => !north.includes(c) && !south.includes(c)).map(rankOf));

// Highest rank that counts as a small card: the top of the defenders' lowest group of equal
// cards when it has more than one card (so the holdings show it as x's), else just below
// their lowest card. Declarer's cards at or under it are small too: they can't beat an x.
function lowTop(north, south) {
  const out = missingRanks(north, south);
  const lowest = Math.min(...out);
  let top = lowest;
  while (top < 14 && out.has(top + 1)) top++;
  return top > lowest ? top : lowest - 1;
}

// Defenders never lead, so declarer plays first and third to each trick.
const advance = (trick, card) => (trick.length === 3 ? [] : [...trick, card]);

// The card standing for a defender's branch: its lowest, else showing out
const pick = (labels) => labels.filter((l) => l !== null).sort((a, b) => a - b)[0] ?? null;

// Declarer's step: its text, the card it adds to the trick, and what the summary needs
function describeStep(node, trick, ctx) {
  const seat = node.seat;
  if (node.kind === 'ruff') return { text: `${seat} ruffs`, card: 'ruff' };
  if (!node.cards) return { text: `${seat} discards`, card: null };
  const card = Math.max(...[...node.cards].map(rankOf));
  const low = card <= ctx.low;
  // Equal cards: any will do, so name the highest
  const c = low ? 'low' : `the ${cardText(RANKS[card - 2])}`;
  const tops = (r) => [...ctx.out].every((o) => o < r);
  if (trick.length === 0) {
    return { text: low ? `${seat} leads low` : tops(card) ? `${seat} cashes ${c}` : `${seat} leads ${c}`, card, low, top: tops(card) };
  }
  const [lead, lho] = trick;
  if (trick.includes('ruff')) return { text: `${seat} plays ${c}`, card, low };
  const led = lead ?? 0;
  if (card > Math.max(led, lho ?? 0) && !low) {
    return { text: tops(card) ? `${seat} wins with ${c}` : `${seat} finesses ${c}`, card, low, top: tops(card), wins: true };
  }
  if ((lho ?? 0) > led) return { text: `${seat} plays ${c}`, card, low };
  const ledText = led <= ctx.low ? 'x' : rankText(led);
  return { text: tops(led) || led <= ctx.low ? `${seat} plays ${c}` : `${seat} plays ${c}, letting the ${ledText} run`, card, low };
}

// A defender's cards: "x" for small ones, each told once ("plays x/J")
function labelText(labels, ctx) {
  if (labels.length === 1 && labels[0] === null) return 'shows out';
  const names = [...new Set(labels.map((l) => (l === null ? 'nothing' : l <= ctx.low ? 'x' : rankText(l))))];
  return `plays ${names.join('/')}`;
}

/**
 * A solver plan as a tree: a list of `{ text }` (declarer's step), `{ made: true }`,
 * `{ hopeless: true }` (can't be made from here) or `{ branch, steps }` (a defender's
 * choice and what follows it).
 */
function planTree(plan, north, south) {
  return planItems(plan, [], { out: missingRanks(north, south), low: lowTop(north, south) });
}

function planItems(plan, trick, ctx) {
  switch (plan?.kind) {
    case 'made':
      return [{ made: true }];
    case 'hopeless':
      return [{ hopeless: true }];
    case 'declarer':
    case 'ruff': {
      // The defenders are out of cards: the rest are winners
      if (!ctx.out.size && trick.length === 0) return [{ text: 'Cash the remaining winners' }, ...planEnd(plan)];
      const { text, card } = describeStep(plan, trick, ctx);
      const rest = planItems(plan.then, advance(trick, card), ctx);
      return text.endsWith(' discards') ? rest : [{ text }, ...rest]; // a void hand's non-play
    }
    case 'defender': {
      const follow = (labels, sub) => {
        const card = pick(labels);
        const out = new Set(ctx.out);
        out.delete(card);
        return planItems(sub, advance(trick, card), { ...ctx, out });
      };
      if (plan.branches.length === 1 && !plan.ruff) return follow(...plan.branches[0]);
      // Branches told alike ("plays x" twice when two x's lead different ways) are kept apart
      const list = plan.branches.map(([labels, sub]) => ({ branch: `${plan.seat} ${labelText(labels, ctx)}`, steps: follow(labels, sub) }));
      if (plan.ruff) list.push({ branch: `${plan.seat} ruffs`, steps: planItems(plan.ruff, advance(trick, 'ruff'), ctx) });
      return list;
    }
    default:
      return [];
  }
}

// How a plan ends (made or not), when nothing but winners is left to play
function planEnd(plan) {
  while (plan && plan.kind !== 'made' && plan.kind !== 'hopeless') {
    plan = plan.then ?? plan.branches?.[0]?.[1];
  }
  return plan ? [{ [plan.kind]: true }] : [];
}

// The line in short, trick by trick along the defenders' smallest cards, up to 3 tricks:
// "Low to the 10; then cash the A; then low to the Q."
function headline(plan, north, south) {
  const ctx = { out: missingRanks(north, south), low: lowTop(north, south) };
  const tricks = [];
  let trick = [];
  let steps = []; // declarer's two steps of the current trick
  for (let node = plan; node && tricks.length < 3;) {
    if (node.kind === 'declarer' || node.kind === 'ruff') {
      const d = describeStep(node, trick, ctx);
      steps.push(d);
      trick = advance(trick, d.card);
      node = node.then;
    } else if (node.kind === 'defender') {
      const [labels, sub] = [...node.branches].sort((a, b) => (pick(a[0]) ?? 99) - (pick(b[0]) ?? 99))[0];
      const card = pick(labels);
      ctx.out.delete(card);
      trick = advance(trick, card);
      node = sub;
    } else {
      break;
    }
    if (steps.length === 2 && trick.length === 0) {
      tricks.push(trickText(steps));
      steps = [];
    }
  }
  if (steps.length) tricks.push(trickText(steps));
  // Cashing winners at the end goes without saying
  while (tricks.length > 1 && tricks.at(-1).startsWith('cash')) tricks.pop();
  const text = tricks.join('; then ');
  return text ? `${text[0].toUpperCase()}${text.slice(1)}.` : '';
}

// One trick from declarer's two cards: "low to the Q", "cash the A", "lead the 10", "duck"
function trickText([lead, third]) {
  const name = (d) => `the ${cardText(RANKS[d.card - 2])}`;
  if (third?.wins && lead.top) return `${name(lead)}, overtaken by ${name(third)}`;
  if (third?.wins && !lead.low) return `${name(lead)} to ${name(third)}`;
  if (third?.wins) return `low to ${name(third)}`;
  if (lead.low) return third ? 'duck' : 'lead low';
  return `${lead.top ? 'cash' : 'lead'} ${name(lead)}`;
}

// ---------------------------------------------------------------------------------------
// Off the main thread (browser)

/**
 * bestPlay in a Web Worker, so a hard search never freezes the page.
 * Returns { promise, cancel }; cancel() stops the search and rejects the promise.
 */
export function bestPlayInWorker(options) {
  const w = new Worker(new URL('./suitcombo-worker.js', import.meta.url), { type: 'module' });
  let reject;
  const promise = new Promise((res, rej) => {
    reject = rej;
    w.onmessage = ({ data }) => {
      w.terminate();
      if (data.error) rej(new Error(data.error));
      else res(data.result);
    };
    w.onerror = (e) => {
      w.terminate();
      rej(new Error(e.message || 'The suit-combination solver failed to start.'));
    };
  });
  w.postMessage(options);
  return {
    promise,
    cancel() {
      w.terminate();
      reject(Object.assign(new Error('Cancelled'), { cancelled: true }));
    },
  };
}
