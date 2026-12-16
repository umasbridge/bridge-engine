# bridge-engine

Bridge card-play engine: rules, play state, LIN parsing, the double-dummy solver and the
computer's card selection. Plain ESM JS with no DOM, no build step and no dependencies. It runs
in node and in the browser. The goal of this repo is to make the computer an expert card player.

## Layout

| Path | Role |
|------|------|
| `src/engine.js` | **Card selection.** `selectCard(dds, state, userSeats, declarer, opts?)` returns `{ suit, rank }` for `state.turn`. It is the only place a computer card is chosen, for declarer and defence problems alike. |
| `src/notes.js` | **Engine notes** for book problems (`bp_problems.engine_notes`): `normalizeNotes`, `scriptCard`, `seatMode`, `parseNoteCard` |
| `src/game.js` | Seats, ranks, `trickWinner`, `initPlay` (the state shape), `applyCard`, `legalMoves`, `cloneState`, `isComplete`, `toDealPbn` |
| `src/lin.js` | `parseDeal`, `parseAuction`, `parseContractOpt`, `parseLead`, `parseScriptCards` (BBO LIN) |
| `src/dd.js` | `loadSolver()` (lazy-loads `dds/`, returns a `Dds`), `ddSuggest`, `ddCardScores`, `calcDdTable` |
| `dds/` | Emscripten build of Bo Haglund's DDS (wasm embedded in `dds.js`). Don't edit. |
| `src/suitcombo.js` | **Suit combinations.** `bestPlay({ north, south, tricks, leadFrom?, top? })` → best lines (probability, headline, full line as a tree) and a West–East split table. `bestPlayInWorker(opts)` → `{ promise, cancel }` runs it in a Web Worker (`src/suitcombo-worker.js`). Also `normalizeHolding`, `holdingProblem`. |
| `suitcombo/` | Vendored jdh8/suit-combination solver (wasm-bindgen glue + wasm as base64 in `wasm.js`), Apache-2.0. Don't edit; see its README. |
| `index.js` | Re-exports everything |
| `test/suitcombo.mjs` | `bestPlay` on combinations with known answers (part of `npm test`) |
| `test/smoke.mjs` | `npm test`: plays known deals and checks the engine's cards |

## How selectCard decides

- **Notes first (`opts`).** `opts.notes` is a problem's `engine_notes`:
  `{ modes: { declarer, partner, defenders }: 'dd'|'engine', script: [{ when: { trick, seat, trick_so_far, history }, play }] }`.
  1. A matching **script** rule's card is played when it's legal. This is the author's line where a
     solver would play differently (Killing Defence 1.7: declarer rises with the ♥K).
  2. The seat's **mode**: `dd` → `ddDefenderCard` (src/defence.js) for a defender, `ddSuggest`
     for declarer's side; `engine` → the routing below. Missing modes keep the old behaviour:
     defenders `dd` when `opts.ddDefence` (book declarer problems), everything else `engine`.
  Calls without `opts` behave exactly as before. `test/notes.mjs` covers this.
- Routing: when the user defends alone, the user's partner uses `selectPartnerCard`, declarer and
  dummy use `selectDeclarerCard`; otherwise `selectAdversaryCard`. On an exception it logs
  `[IPS] practical search failed` and falls back to `ddSuggest`.
- Candidates come from DDS future-tricks scores (`dds.SolveBoardPBN`); mostly the DD-optimal cards,
  and each `select*Card` builds its own list. They're ranked by the sort in each `select*Card`:
  setting trick → side wins trick → hard penalties (the IPS rules: `promotesUserCard`,
  `playsUnnecessaryHonor`, `playsBelowThirdHandHigh`, `missesRequiredHonorCover`, …) → TTP gain
  → carding (`cardingPenalty`: UDCA/STD attitude, count, suit preference) → sampled-world belief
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
