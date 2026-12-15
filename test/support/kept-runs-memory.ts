// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders a large generated document three times in this process and prints, as JSON, the memory in use after each
// render (heap, after a full garbage collection) and the peak resident memory of the process so far, and whether
// anything is left of the glyph runs the layout kept for the writer once a further render has ended (at once, and after the process settled): the runs,
// their typed arrays of positions and the font book, held only weakly, while the fonts of the font memory
// (`rememberFonts`) are still held. The memory outside the heap (`arrayBuffers`) is read the same two ways. Run with
// `--expose-gc` in a new process by the kept-runs test, so that the numbers belong to these renders alone.

import { choices, heading, paragraph, render, text } from '../../src/index.ts';
import type { Block, DocumentNode } from '../../src/index.ts';
import { FontBook, fontMemory } from '../../src/fonts.ts';
import type { KeptRun } from '../../src/fonts.ts';
import { createLayoutContext } from '../../src/layout/blocks.ts';
import { paginate } from '../../src/layout/paginate.ts';
import { validateDocument } from '../../src/validate.ts';
import { PdfkitWriter } from '../../src/writer-pdfkit.ts';
import { formFonts, formWords } from './form.ts';
import { random } from './generated-text.ts';

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('run with --expose-gc');

/** `n` characters of words, cut at a space. */
const characters = (n: number, next: () => number): string => {
  let out = '';
  while (out.length < n) out += `${formWords(8, next)} `;
  return out.slice(0, n).trimEnd();
};

/** About 100 pages: a label, a paragraph of 200 characters, one of 2000 and a row of choices, over and over. */
const generated = (): DocumentNode => {
  const next = random(2026);
  const content: Block[] = [];
  for (let i = 0; i < 200; i += 1) {
    content.push(
      heading(2, [`${i + 1}. ${formWords(3, next)}`], { size: 12, weight: 700 }),
      paragraph([characters(200, next)], { hyphenate: true }),
      paragraph([characters(2000, next), text(` ${(i * 7.25).toFixed(2)} EUR`, { features: ['tnum'] }), ' ☐'], { hyphenate: i % 2 === 0 }),
      choices({ items: ['Romane', 'Sachbücher', 'Zeitschriften', 'Hörbücher', 'Filme', 'Sonstiges'].map((label, c) => ({ label: [`${label} ${i}`], checked: c === i % 6 })) }),
    );
  }
  return {
    meta: { title: 'Large', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
    page: { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
    style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
    content,
  } as DocumentNode;
};

const settle = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  gc();
  await new Promise((resolve) => setTimeout(resolve, 20));
  gc();
};

const document = generated();
/** Heap in use after each render: right after it resolved (immediately collected), and once the process settled. */
const heapNow: number[] = [];
const heap: number[] = [];
/** The same for the memory of array buffers, which lies outside the heap. */
const buffersNow: number[] = [];
const buffers: number[] = [];
const peak: number[] = [];
let pages = 0;
for (let i = 0; i < 3; i += 1) {
  const result = await render(document, { fonts: formFonts(), fallbackFonts: ['Mono'] });
  pages = result.pageCount;
  // Straight after the render resolved: no timer or other await in between, so whatever the document of the writer
  // still reaches while its output ends is still reachable.
  // Two collections, in the same turn: V8 frees the array buffers of what a collection finds dead on another thread,
  // so after one the figure still holds some that are dead.
  gc();
  gc();
  const now = process.memoryUsage();
  heapNow.push(now.heapUsed);
  buffersNow.push(now.arrayBuffers);
  await settle();
  const settled = process.memoryUsage();
  heap.push(settled.heapUsed);
  buffers.push(settled.arrayBuffers);
  // maxRSS is in kilobytes, and is the highest so far.
  peak.push(process.resourceUsage().maxRSS * 1024);
}

// One more render by the same steps `render` takes, with the runs and the book held weakly.
const refs: WeakRef<KeptRun>[] = [];
const positionRefs: WeakRef<KeptRun['positions']>[] = [];
const seen = new Set<KeptRun>();
let keptGlyphs = 0;
let bookRef!: WeakRef<FontBook>;
await (async (): Promise<void> => {
  const book = new FontBook(formFonts(), { fallbackFonts: ['Mono'], memory: fontMemory });
  // Made, and let go of by the engine's rule for a weak reference, in a turn of its own: one made in the turn that
  // is collected in would be held until the turn ends.
  bookRef = new WeakRef(book);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const doc = validateDocument(structuredClone(document));
  const laidOut = paginate(doc, createLayoutContext(doc, book));
  const runs = {
    keptRun: (...args: Parameters<FontBook['keptRun']>) => {
      const run = book.keptRun(...args);
      if (run && !seen.has(run)) {
        seen.add(run);
        refs.push(new WeakRef(run));
        positionRefs.push(new WeakRef(run.positions));
      }
      return run;
    },
  };
  await new PdfkitWriter({ runs }).write(laidOut, { title: 't', author: 'a', lang: 'de', creationDate: '2026-12-01', producer: 'p' });
  keptGlyphs = book.keptGlyphs;
})();
const keptRuns = refs.length;
seen.clear();
gc();
const bookAliveNow = bookRef.deref() !== undefined;
await settle();
console.log(
  JSON.stringify({
    pages,
    keptGlyphs,
    keptRuns,
    bookAliveNow,
    runsAlive: refs.filter((ref) => ref.deref() !== undefined).length,
    positionsKept: positionRefs.length,
    positionsAlive: positionRefs.filter((ref) => ref.deref() !== undefined).length,
    bookAlive: bookRef.deref() !== undefined,
    heapNow,
    heap,
    buffersNow,
    buffers,
    peak,
    fontsKept: fontMemory.size,
  }),
);
