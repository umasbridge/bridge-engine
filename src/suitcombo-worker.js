// Web Worker for bestPlayInWorker (suitcombo.js): one bestPlay call per message.
import { bestPlay } from './suitcombo.js';

onmessage = async ({ data }) => {
  try {
    postMessage({ result: await bestPlay(data) });
  } catch (e) {
    postMessage({
      error: e instanceof WebAssembly.RuntimeError
        ? 'The solver ran out of memory on this combination.'
        : (e?.message || String(e)),
    });
  }
};
