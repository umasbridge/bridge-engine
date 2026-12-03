# Bridge Master: the solution's wrong lines (`alternatives`)

The app lets the user play declarer on Kantar problems ("Test Your Bridge Play"). When the user
plays one of the wrong lines the solution names (or clearly implies), the defenders' hidden cards
move to a layout where that line fails and the book's line makes. Lines the solution doesn't
name never move the cards. You record, per problem, those wrong lines and the layouts that beat
them.

Read `/Users/umajalapathy/bridge-engine/src/adaptive.js` (`bridgeMasterStep`, `matchesLine`,
`layoutFromHands`, `bookLineMakes`, `bookPath`) and `test/bridge-master.mjs`. Don't edit them or the
repo's data file.

## Input
- Your batch: `batch-N.json` in this folder: `[{ num, problemText, solution }]`. The solutions are
  often short notes ("cash AK clubs; if the Q doesn't fall, finesse the H10"); supply the bridge
  reasoning yourself.
- The specs: `specs.json` in this folder (find each by `num`): `md` (LIN order S,W,N,E), `declarer`,
  `trump`, `level`, `start` (cards already played), `line` (the book's declarer-side cards on the book
  deal), `constraints` (defenders' hands from the auction: every layout must fit them), `type`.

## Output: `out-N.json` in this folder
`[{ "num": "1.26", "line": <only if you changed it>, "alternatives": [ ... ], "notes": "short" }]`

Each alternative:
```
{ "name": "heart finesse before testing clubs",
  "line": "N SA, S ?, N H*, S ?, S H3, N HT",
  "failsOn": [ { "W": "SQ832H9742DJ98CQ5", "E": "SK76HJ65DQT32C986",
                 "bookLine": "N SA, S S4, N C7, S CA, S CK, N CJ, S HQ, N H8, S H3, N HA" } ],
  "why": "The club queen was doubleton: cashing the top clubs first made the heart finesse unnecessary." }
```
- `line`: the declarer side's cards (both declarer's and dummy's, every one, in play order) from
  the position after `start`, up to and including the card that commits to the wrong line. `?` =
  any card (follows that don't matter), `H*` = any heart. The move happens at the LAST card, when
  the user's cards so far are exactly this sequence. Write several alternatives for common orders of
  the same idea (e.g. finessing at trick 2 vs at trick 4) when the user could reasonably get there
  in different ways. Prefer exact cards where the defenders' replies depend on them.
- `failsOn`: 1-3 layouts, the defenders' full ORIGINAL 13-card hands, each:
  - plausible: normal splits, nothing the auction or the bidding/lead rules out; prefer the
    fewest changes from the book deal, and the layout the solution itself points to (the
    "if the Q doesn't fall" case);
  - consistent with every card the defenders have played by then (the finder prints them);
  - where the alternative's last card fails double dummy, and where the book's play makes:
    `bookLine` is how the solution plays on THIS layout (its branch: "if the Q drops, no finesse"),
    from the start; omit it when `spec.line` already is that play.
- `why`: one sentence in your own words, shown to the user after the hand: what about the layout
  beat their line and how the book's line handled it. No book prose.
- If the alternative's card already fails double dummy on the book deal, no move is needed (the
  user goes down anyway). Still record it only if a layout matters for a variant; usually skip it.
- The spec's `line` must cover the book's key decisions (a finesse, a ruff, a safety play). If it
  stops before one, the solver plays the rest perfectly and "the book makes" everywhere; extend it
  (give the new `line`) and make sure the book line still makes on the book deal.
- A problem whose solution names no wrong line and where none is clearly tempting: `alternatives: []`
  with a note. Typical count 1-4.

## Tools (run from `/Users/umajalapathy/bridge-engine`)
- Finder: `node <this folder>/find.mjs <your specs copy> <num> '<alternative line>' [count]`.
  It replays the pattern (prints each card, the defenders' as in the app), says whether the last
  card fails on the book deal, and lists sampled layouts where it fails and spec.line makes,
  nearest first, with suit splits. The sample is random: it misses specific layouts, and it judges
  the book by spec.line only. Often you'll construct the layout by hand from the bridge logic.
- Check: copy `specs.json` to your own `specs-N.json`, add your entries (and line changes), then
  `BM_FILE=<your copy> BM_FILTER=<num> node test/bridge-master.mjs`. It must print `ok` for each
  problem: the book line makes on the book deal and never moves; each alternative "moves at <card>"
  (or "fails as dealt"); every layout fits the constraints and the play, beats the card, and the
  book's play makes there.

Report back briefly: counts, problems with no alternatives and why, any line changes, doubts.
