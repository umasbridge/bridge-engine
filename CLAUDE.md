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
| `src/adaptive.js` | **Bridge Master deals.** `bridgeMasterStep(dds, ctx, state, card)` before each declarer-side card. Only wrong lines the solution names move the cards (`spec.alternatives`): when the declarer side's cards so far are exactly an alternative's `line` pattern (`matchesLine`: `?` any card, `H*` any heart), and the card still makes double dummy on the deal as it stands, the defenders' unplayed cards move to the first of its `failsOn` layouts that fits the play so far (`layoutFromHands`) and where the card fails. A card that already fails as dealt moves nothing; any other line plays out on the deal as it stands. `findBridgeMasterSpec(problemId)` loads specs. Defenders in book declarer problems play the book's path (`bookPath`: the line played on the book deal against `ddDefenderCard`), then `ddDefenderCard`: double-dummy best; among equals the card that leaves declarer clearly more to guess at his next card (`declarerGuess`; or any chance at all to go wrong when the natural card leaves him a sure line: 1.32, West returns a diamond after the SQ), (skipped for carding choices: spot cards that can't beat the trick are one choice, and third hand needn't choose when declarer's side wins the trick and plays last), else the natural card (second hand low: ducking a double-dummy-equal sure winner can leave declarer guesses, 1.32; void: the cheapest winning ruff; third hand high; cheapest winner fourth hand; low discards). A card equal to the path's (S9 for S6 with S8 S7 in hand) stays on the path. An edited problem keeps its spec while the spec still fits (`specMismatch`); otherwise `ctx.off` and nothing moves. Book declarer problems don't use `selectCard`. Imported by path (`/bridge-engine/src/adaptive.js`), not via `index.js` |
| `data/bridge-master/*.json` | Bridge Master specs per book, keyed by `bp_problems.id`: type, the book's `line` (declarer-side cards on the book deal, through every key decision), `constraints` on the defenders' hands (from the auction and lead; `not` lists hands the auction rules out), `alternatives` (the wrong lines the solution names: `{ name, line, failsOn: [{ W, E, bookLine? }], why }`; each layout is plausible, fits the constraints, beats the alternative's last card double dummy, and the book's play on it, `bookLine` = the solution's branch for that layout, else `line`, makes; `why` is shown to the user after the hand), own-words note. `bookMakes` (older: where the book's line makes) is no longer used. Status: alternatives exist for batches 3 and 5 only; partial, unchecked agent output for batches 2 and 4 and the agents' brief and finder are in `data/bridge-master/wip/`. The app has Bridge Master switched off for every problem (bsd-problems `problem-player.js` `BRIDGE_MASTER_ON`) until this is revisited. Built from the solutions by subagents; no book prose |
| `index.js` | Re-exports everything |
| `test/smoke.mjs` | `npm test`: plays known deals and checks the engine's cards |
| `test/cases.mjs` | Regression positions where the engine once went wrong |
| `test/bridge-master.mjs` | `node test/bridge-master.mjs`: each Bridge Master spec's book line must make with the adaptive deal on and never move the cards; each alternative, played from the start, must move at its last card (or fail as dealt), and each `failsOn` layout must fit the constraints and the play, beat the card, and let the book's play make (`BM_FILTER=<num>`, `BM_FILE=`) |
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
