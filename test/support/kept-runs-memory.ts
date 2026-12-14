// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders a large generated document three times in this process and prints, as JSON, the memory in use after each
// render (heap, after a full garbage collection) and the peak resident memory of the process so far, and whether
// anything is left of the glyph runs the layout kept for the writer once a further render has ended: the runs and
// the font book, held only weakly, while the fonts of the font memory (`rememberFonts`) are still held. Run with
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
const heap: number[] = [];
const peak: number[] = [];
let pages = 0;
for (let i = 0; i < 3; i += 1) {
  const result = await render(document, { fonts: formFonts(), fallbackFonts: ['Mono'] });
  pages = result.pageCount;
  await settle();
  heap.push(process.memoryUsage().heapUsed);
  // maxRSS is in kilobytes, and is the highest so far.
  peak.push(process.resourceUsage().maxRSS * 1024);
}

// One more render by the same steps `render` takes, with the runs and the book held weakly.
const refs: WeakRef<KeptRun>[] = [];
const seen = new Set<KeptRun>();
let keptGlyphs = 0;
const bookRef = await (async (): Promise<WeakRef<FontBook>> => {
  const book = new FontBook(formFonts(), { fallbackFonts: ['Mono'], memory: fontMemory });
  const doc = validateDocument(structuredClone(document));
  const laidOut = paginate(doc, createLayoutContext(doc, book));
  const runs = {
    keptRun: (...args: Parameters<FontBook['keptRun']>) => {
      const run = book.keptRun(...args);
      if (run && !seen.has(run)) {
        seen.add(run);
        refs.push(new WeakRef(run));
      }
      return run;
    },
  };
  await new PdfkitWriter({ runs }).write(laidOut, { title: 't', author: 'a', lang: 'de', creationDate: '2026-12-01', producer: 'p' });
  keptGlyphs = book.keptGlyphs;
  return new WeakRef(book);
})();
const keptRuns = refs.length;
seen.clear();
await settle();
console.log(
  JSON.stringify({
    pages,
    keptGlyphs,
    keptRuns,
    runsAlive: refs.filter((ref) => ref.deref() !== undefined).length,
    bookAlive: bookRef.deref() !== undefined,
    heap,
    peak,
    fontsKept: fontMemory.size,
  }),
);
