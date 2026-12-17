// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Measures the memory held at once while a PNG, read from the file named on the command line, is converted
// (`convert`: `readPng` alone) or rendered as an image block with the default limits (`render`), and prints it
// as JSON. Run in a new process by the limits test, with the V8 flags it gives there; `--expose-gc` is
// required. Usage: png-memory.ts convert|render <file.png>
//
// What is measured: the JS heap in use plus the memory of all ArrayBuffers (every typed array and Buffer, so
// every image buffer), still live after a full collection, at each checkpoint of the work, less the same amount
// just before it (`held`, in bytes). Native memory outside ArrayBuffers (zlib's state, WebAssembly memory) is
// not counted, nor is anything held only between two checkpoints, inside one synchronous call.
//
// Where it is measured: `convert` passes its own checkpoint to `readPng`, which calls it for every chunk, every
// piece decompressed and every row converted. `render` reaches the render's checkpoints through the time
// limit: with `timeoutMs` set, the render reads the clock at every checkpoint, and the clock below is the real
// one with a measurement in front. `render` also reports apart the readings from the moment pdfkit opens the
// image (`PDFDocument.prototype.openImage`, which every image the writer embeds goes through) to the end:
// the embedding, where the writer decodes the pixels again and compresses them in pieces.
//
// How: a collection at every checkpoint would add seconds, so one is made only where the amount held before
// collecting, which is never less than what is live, exceeds the highest live amount found so far by more than
// `SLACK`. So the peak found is at most `SLACK` below the peak over all checkpoints, and which checkpoints are
// collected, and so the value to within `SLACK`, follows this schedule of collections and nothing else. Each
// line also gives the number of checkpoints (`readings`), of collections and the checkpoint of the peak
// (`peakAt`), so that the test can tell that the measurement ran.
import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { image, render } from '../../src/index.ts';
import type { DocumentNode } from '../../src/index.ts';
import { readPng } from '../../src/png.ts';
import { basicFixture } from './fixtures.ts';

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('png-memory.ts needs --expose-gc');
const [mode, file] = process.argv.slice(2);
if ((mode !== 'convert' && mode !== 'render') || !file) throw new Error('usage: png-memory.ts convert|render <file.png>');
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

/** The checkpoints of one stretch of work and the most found live at them. */
interface Stretch {
  peak: number;
  peakAt: number;
  readings: number;
  collections: number;
}
const before = live();
const stretch = (): Stretch => ({ peak: before, peakAt: 0, readings: 0, collections: 0 });
const whole = stretch();
let embedding: Stretch | undefined;
/** One checkpoint, counted in `whole` and, once pdfkit has opened the image, in `embedding`. */
const reached = (): void => {
  whole.readings += 1;
  if (embedding) embedding.readings += 1;
  // The lower of the two peaks decides: a collection there serves both.
  const lowest = embedding ? embedding.peak : whole.peak;
  if (held() <= lowest + SLACK) return;
  const now = live();
  for (const s of embedding ? [whole, embedding] : [whole]) {
    s.collections += 1;
    if (now > s.peak) {
      s.peak = now;
      s.peakAt = whole.readings;
    }
  }
};
const report = (s: Stretch): Record<string, number> => ({ held: s.peak - before, readings: s.readings, collections: s.collections, peakAt: s.peakAt });

const clock = performance.now.bind(performance);
const started = clock();
let out: Record<string, unknown>;
if (mode === 'convert') {
  const converted = await readPng(data, 'logo', reached);
  out = { ...report(whole), bytes: converted.data.length };
} else {
  const open = PDFDocument.prototype.openImage;
  PDFDocument.prototype.openImage = function (this: PDFDocument, src) {
    embedding ??= { ...stretch(), peakAt: whole.readings };
    return open.call(this, src);
  };
  performance.now = (): number => {
    reached();
    return clock();
  };
  // A time limit far beyond the render, only so that the clock is read at every checkpoint.
  const result = await render(document, { fonts, assets: { logo: { type: 'png', data } }, timeoutMs: 3_600_000 });
  performance.now = clock;
  PDFDocument.prototype.openImage = open;
  out = { ...report(whole), embedding: embedding ? report(embedding) : null, bytes: result.pdf.length };
}
// For information only: the time taken, and the peak resident memory of the process (maxRSS is in kilobytes).
console.log(JSON.stringify({ mode, ...out, ms: clock() - started, maxRSS: process.resourceUsage().maxRSS * 1024 }));
