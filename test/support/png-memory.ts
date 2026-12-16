// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders one PNG, read from the file named on the command line, as an image block with the default limits
// and prints, as JSON, the most memory the render held at once (`held`, in bytes): the JS heap in use plus
// the memory of all ArrayBuffers (every typed array and Buffer, so every image buffer), still live after a
// full collection, at the render's checkpoints, less the same amount just before the render. Also printed,
// so that the test can tell that the measurement ran: how often the render read the clock (`readings`), how
// many readings were followed by a collection (`collections`) and at which reading the peak was found
// (`peakAt`); and, for information only, the time the render took and the peak resident memory of the
// process. Run in a new process by the limits test, with the V8 flags it gives there; `--expose-gc` is
// required.
//
// The checkpoints are reached through the time limit: with `timeoutMs` set, the render reads the clock at
// every checkpoint (every piece and row of a conversion, every piece of pixels the writer compresses). The
// clock below is the real one with a measurement in front. A collection at every checkpoint would add
// seconds, so one is made only where the amount held before collecting, which is never less than what is
// live, exceeds the highest live amount so far by more than `SLACK`: the peak is exact to within `SLACK`,
// and no checkpoint where more is live is passed over. What is held only between two checkpoints, inside one
// synchronous call, is not seen.
import { readFileSync } from 'node:fs';
import { image, render } from '../../src/index.ts';
import type { DocumentNode } from '../../src/index.ts';
import { basicFixture } from './fixtures.ts';

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('png-memory.ts needs --expose-gc');
const file = process.argv[2];
if (!file) throw new Error('usage: png-memory.ts <file.png>');
const data = new Uint8Array(readFileSync(file));
const { fonts } = basicFixture();
const document = {
  meta: { title: 'Logo', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
  page: { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
  style: { font: 'Inter', size: 10 },
  content: [image({ asset: 'logo', maxWidth: 400, maxHeight: 400, alt: 'Logo' })],
} as DocumentNode;

const SLACK = 1024 * 1024;
/** Bytes held now, garbage included: the JS heap in use and the memory of all ArrayBuffers. */
const held = (): number => {
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
};
/** Bytes held after a full collection: what the process still references. */
const live = (): number => {
  gc();
  return held();
};

const clock = performance.now.bind(performance);
const before = live();
let peak = before;
let readings = 0;
let collections = 0;
let peakAt = 0;
performance.now = (): number => {
  readings += 1;
  if (held() > peak + SLACK) {
    collections += 1;
    const now = live();
    if (now > peak) {
      peak = now;
      peakAt = readings;
    }
  }
  return clock();
};
const started = clock();
// A time limit far beyond the render, only so that the clock is read at every checkpoint.
const result = await render(document, { fonts, assets: { logo: { type: 'png', data } }, timeoutMs: 3_600_000 });
const ms = clock() - started;
performance.now = clock;
// maxRSS is in kilobytes.
console.log(
  JSON.stringify({ held: peak - before, readings, collections, peakAt, ms, bytes: result.pdf.length, maxRSS: process.resourceUsage().maxRSS * 1024 }),
);
