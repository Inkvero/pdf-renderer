// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Reads the chain files and the deepest accepted drawing in a worker started with a small stack, and reports
// for each what the reader made of it: drawn, or the code and reason of the error (or the class of anything
// that is not a RenderError).

import { parentPort } from 'node:worker_threads';
import { RenderError } from '../../src/errors.ts';
import { readSvg } from '../../src/svg.ts';
import { CHAIN_KINDS, chain, deepest } from './chains.ts';

const results: { name: string; outcome: string }[] = [];
const read = (name: string, text: string): void => {
  try {
    readSvg(new TextEncoder().encode(text), 'logo');
    results.push({ name, outcome: 'drawn' });
  } catch (error) {
    results.push({ name, outcome: error instanceof RenderError ? `${error.code}: ${String(error.details.reason)}` : `not a RenderError: ${String(error)}` });
  }
};
for (const kind of CHAIN_KINDS) for (const links of [100, 5_000, 19_990]) for (const used of [true, false]) read(`${kind} ${links} ${used ? 'used' : 'unused'}`, chain(kind, links, used));
read('deepest', deepest());
read('deeper', deepest(1));
parentPort!.postMessage(results);
