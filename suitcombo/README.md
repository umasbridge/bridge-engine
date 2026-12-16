# Vendored suit-combination solver

`solver.js` (wasm-bindgen glue, generated) and `wasm.js` (the wasm binary as base64, so it loads
anywhere without a fetch or bundler) are a wasm-pack build of
[jdh8/suit-combination](https://github.com/jdh8/suit-combination) (its `web/` crate) at commit
`ed338dd`, with `deviate.patch` applied. Apache-2.0 (see LICENSE). Used by `src/suitcombo.js`.

`deviate.patch` adds `Solver::deviate` (a line played until some cards, then a different
declarer card, then the best way on; with its exact tricks per layout against best defence) and
the wasm `Trainer.best_line` / `Trainer.deviate` bindings that keep lines by id. The rest of the
solver is unchanged.

## Rebuild

```sh
git clone https://github.com/jdh8/suit-combination && cd suit-combination
git checkout ed338dd && git apply /path/to/bridge-engine/suitcombo/deviate.patch
cd web && wasm-pack build --release --target web    # needs rustup + wasm32-unknown-unknown + wasm-pack
cp pkg/suit_combination_web.js /path/to/bridge-engine/suitcombo/solver.js
node -e "const fs=require('fs');fs.writeFileSync('/path/to/bridge-engine/suitcombo/wasm.js','// The solver\'s wasm binary (suit_combination_web_bg.wasm), base64. Generated; don\'t edit.\nexport default \"'+fs.readFileSync('pkg/suit_combination_web_bg.wasm').toString('base64')+'\";\n')"
```
