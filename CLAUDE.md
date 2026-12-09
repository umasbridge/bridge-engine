# bridge-engine

Bridge card-play engine: rules, play state, LIN parsing, the double-dummy solver and the
computer's card selection. Plain ESM JS with no DOM, no build step and no dependencies. It runs
in node and in the browser. The goal of this repo is to make the computer an expert card player.

## Layout

| Path | Role |
|------|------|
| `src/engine.js` | **Card selection.** `selectCard(dds, state, userSeats, declarer)` returns `{ suit, rank }` for `state.turn`. |
| `src/game.js` | Seats, ranks, `trickWinner`, `initPlay` (the state shape), `applyCard`, `legalMoves`, `cloneState`, `isComplete`, `toDealPbn` |
| `src/lin.js` | `parseDeal`, `parseAuction`, `parseContractOpt`, `parseLead`, `parseScriptCards` (BBO LIN) |
| `src/dd.js` | `loadSolver()` (lazy-loads `dds/`, returns a `Dds`), `ddSuggest`, `ddCardScores`, `calcDdTable` |
| `dds/` | Emscripten build of Bo Haglund's DDS (wasm embedded in `dds.js`). Don't edit. |
| `src/defence.js` | **Double-dummy defenders** for book declarer problems (the user plays declarer). `ddDefenderCard(dds, state)`, three steps: (1) double-dummy result: the cards that beat the contract by most; if none does, every card (a made contract is made: no cashing an ace that sets up dummy's king to save an overtrick, 3.5); (2) tree value (`treeValue`): how often declarer's side, trying each different card at its next 3 decisions (defenders natural DD), goes down. Cards more than 0.15 below the best are dropped, a clear winner is the pick (1.32: the SA on dummy's S2 is dropped). The values come from a declarer who plays any card, so only clear gaps count; deeper is noisier (6 broke 1.32); (3) among the close ones, the rules (`ruleCard`): the natural card (`naturalDefenderCard`: second hand low; void: the cheapest winning ruff; third hand high; cheapest winner fourth hand; low discards) unless another leaves declarer clearly more to guess at his next card (`declarerGuess`: sampled layouts, share where some card makes but his best single card fails), or any chance to go wrong where it leaves a sure line (1.32: West returns a diamond). Spot cards that can't beat the trick, or on lead, are one choice, and third hand needn't choose when declarer's side wins the trick and plays last (speed). Doesn't use `selectCard`. Imported by path (`/bridge-engine/src/defence.js`), not via `index.js` |
| `index.js` | Re-exports everything |
| `test/smoke.mjs` | `npm test`: plays known deals and checks the engine's cards |
| `test/cases.mjs` | Regression positions where the engine once went wrong |
| `test/defence.mjs` | Regression positions for `src/defence.js` (book declarer problems) |
| `test/book.mjs` + `test/book-cases.json` | `npm run test:book` (~80s). Book-problem defence corpus (~950 positions from bsd-problems' `bp_problems`: defence problems, plus defensive moments in declarer-play problems). Deals, plays and own-words notes only, no book prose. Runs with STD carding (the books' agreement). Results by `ddClass` (dd-decisive / dd-equal / dd-contrary); `known: true` = not solved yet. `BOOK_FILTER=…`, `BOOK_VERBOSE=1`, `BOOK_REFLAG=1` (rewrite known flags after an engine change; check the FAIL list first) |

## How selectCard decides

- Routing: when the user defends alone, the user's partner uses `selectPartnerCard`, declarer and
  dummy use `selectDeclarerCard`; otherwise `selectAdversaryCard`. On an exception it logs
  `[IPS] practical search failed` and falls back to `ddSuggest`.
- Candidates come from DDS future-tricks scores (`dds.SolveBoardPBN`); mostly the DD-optimal cards,
  and each `select*Card` builds its own list. They're ranked by the sort in each `select*Card`:
  setting trick → cash established winners (a suit our side led) when neither defender has an
  entry elsewhere (`cashesWinnersWithoutEntry`, DD-equal cards only) → no honour under a card it
  can't beat when a spot card would do (`wastesHonorUnderWinner`; second hand low does not apply to
  the cheapest card that beats every card the defender can't see, `isCheapestSureWinner`; `promotesUserCard` does not penalise third hand high
  over partner's winning card, which may win or only force declarer's honour) →
  declarer's chances (defender only, `declarerSuccessRate`: among DD-equal
  cards, the one after which the contract makes double-dummy in fewer of the layouts declarer
  must consider; when declarer's side must respond to a defender's lead, it plays one card for
  all those layouts, so its chance is that of its best single card) → hard penalties (the IPS rules: `promotesUserCard`, `playsUnnecessaryHonor`,
  `playsBelowThirdHandHigh`, `missesRequiredHonorCover`, …; the trap search only scores the
  lowest-penalty cards) → practical trap search (`evaluateUserDecision`; discards that decline an obvious winning
  ruff don't count as declarer mistakes; declarer's realistic follows are low, cheapest overtaker,
  cheapest sure winner and top card) → TTP gain
  → carding (`cardingPenalty`: UDCA/STD attitude, count, suit preference). Attitude to partner's
  lead comes from search (`attitudeAdvice`: encourage if partner continuing the suit beats his best
  switch, DD then declarer's chances), else the `likesPartnerLeadSuit` heuristic. Third hand who
  can't beat dummy's card, when dummy has nothing above the J in the suit, gives count instead.
  Suit preference instead of attitude when partner wins and continuing is useless (dummy holds
  the top card left or can ruff); a partner signal from that spot, or from a ruff, is read on the
  next lead (`requestedSuitFromLastRuff`). Returning partner's suit: fourth best of those left,
  lowest from three, higher from two (unless partner is void: then suit preference). Later
  discards, discards in a suit our side led, and following to partner's return of our suit show
  present count. Equal-DD spot cards of one suit share search/TTP values so the signal decides
  → sampled-world belief
  (`sampleHiddenWorlds` + `evaluateBeliefCandidates`; see `BELIEF_CONFIG`).
- Rules reach game functions through `P()` (the `BP` object). They were adapted from the old
  `~/ips` repo, which is no longer used; the `[IPS]` names are historical.
- `globalThis.BP_IPS_DEBUG = true` prints each decision's candidate table (`console.table`).

## Working on the engine

Test in node; no browser is needed. `test/smoke.mjs` shows the pattern:

```js
import { parseDeal, initPlay, applyCard, loadSolver, selectCard } from './index.js';
const dds = await loadSolver();
const deal = parseDeal('md|1<S>,<W>,<N>,<E>|');           // LIN md order: S, W, N, E
const state = initPlay({ hands: deal.hands, leader: 'W', trump: 'S', declarer: 'S', contractLevel: 6 });
applyCard(state, { suit: 'C', rank: 'K' });
selectCard(dds, state, new Set(['W']), 'S');               // the card for state.turn
```

When the engine gets a play wrong, add the position to `test/` with the expected card before
changing the rules, so improvements can't silently undo earlier ones.

## Consumers

bsd-app serves this repo at `/bridge-engine` (its `vite.config.js` `bridgeEnginePlugin`: uses
`../bridge-engine` when present, else `node_modules/bridge-engine`, and copies `index.js`, `src`
and `dds` into `dist/` on build). bsd-app's `/bridge-lib` tables import it by that URL:
BridgePlayer (computer play), bridge-common (rules/LIN/solver, re-exported to DealViewer),
DDPlay (solver). Through those, games-display and bsd-problems use it. So keep module imports
relative inside this repo, and keep the public API in `index.js` stable or update bridge-lib too.

## Gotchas

- `applyCard` plays the card for `state.turn` and does not check that the seat holds it. If the
  card is missing, `splice(-1, 1)` silently removes the seat's lowest card in that suit. Recorded
  LIN play that skips a card (e.g. book problems that omit dummy's play) corrupts the deal, and
  the computer then stalls.
- `bsd-app/bridge-lib/ddplay/DDPlay.js` still has its own copy of the play rules; only its solver
  comes from here.
