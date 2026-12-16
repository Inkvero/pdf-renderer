// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders a document in steps (layout, then the writer) with a font book of the test's own, so that the glyph
// runs the layout keeps for the writer can be limited, observed or left out, and documents for the tests of
// those runs.

import type { FontBook, FontMemory, KeptRun } from '../../src/fonts.ts';
import { FontBook as Book } from '../../src/fonts.ts';
import { choices, grid, heading, paragraph, spacer, table, text } from '../../src/index.ts';
import type { Block, DocumentNode } from '../../src/index.ts';
import type { Face, FontInput } from '../../src/fonts.ts';
import { createLayoutContext } from '../../src/layout/blocks.ts';
import type { LaidOut } from '../../src/layout/items.ts';
import { paginate } from '../../src/layout/paginate.ts';
import { validateDocument } from '../../src/validate.ts';
import { PdfkitWriter } from '../../src/writer-pdfkit.ts';
import { formFonts, formWords } from './form.ts';
import { random } from './generated-text.ts';

/** One look-up of the writer for a kept run, and whether it found one. */
export interface Lookup {
  face: Face;
  text: string;
  size: number;
  features: readonly string[];
  script: string | undefined;
  run: KeptRun | undefined;
}

export interface Rendered {
  pdf: Uint8Array;
  book: FontBook;
  laidOut: LaidOut;
  /** Every look-up the writer made; empty without runs. */
  lookups: Lookup[];
}

export interface PipelineOptions {
  /** `false`: the writer gets no runs and shapes every text itself. Default `true`. */
  runs?: boolean;
  /** The cap on the glyphs kept (`FontBook`'s `maxKeptGlyphs`); default the library's. */
  maxKeptGlyphs?: number;
  /** The fonts of the document; default Inter and DejaVu Sans Mono (`formFonts`). */
  fonts?: FontInput[];
  /** The fallback families; default `['Mono']`. */
  fallbackFonts?: string[];
  /** Fonts remembered across renders, as `rememberFonts` does. */
  memory?: FontMemory;
  /** Called with the kept run of every look-up that found one. */
  onRun?: (run: KeptRun) => void;
}

/** Lays `document` out and writes it, as `render` does, in Inter and DejaVu Sans Mono (the fallback). */
export async function pipeline(document: DocumentNode, options: PipelineOptions = {}): Promise<Rendered> {
  const book = new Book(options.fonts ?? formFonts(), {
    fallbackFonts: options.fallbackFonts ?? ['Mono'],
    ...(options.maxKeptGlyphs !== undefined ? { maxKeptGlyphs: options.maxKeptGlyphs } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
  });
  const doc = validateDocument(structuredClone(document));
  const laidOut = paginate(doc, createLayoutContext(doc, book));
  const lookups: Lookup[] = [];
  const runs = {
    keptRun: (...args: Parameters<FontBook['keptRun']>) => {
      const run = book.keptRun(...args);
      lookups.push({ face: args[0], text: args[1], size: args[2], features: args[3], script: args[5], run });
      if (run) options.onRun?.(run);
      return run;
    },
  };
  const pdf = await new PdfkitWriter(options.runs === false ? {} : { runs }).write(laidOut, {
    title: 'Kept runs',
    author: 'Test',
    lang: 'de',
    creationDate: '2026-12-01',
    producer: 'test',
  });
  return { pdf, book, laidOut, lookups };
}

export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

const page = { width: 300, height: 400, margins: { top: 30, right: 25, bottom: 30, left: 25 } };

const documentOf = (content: Block[], style: Record<string, unknown> = {}): DocumentNode =>
  ({
    meta: { title: 'Kept runs', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
    page,
    style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4, ...style },
    content,
  }) as DocumentNode;

/**
 * Several pages of mixed text: bold and semi-bold, a feature (`tnum`), a Greek date between Latin words, a
 * character only the fallback font has, a hyphenated paragraph, a table and choices. Narrow, so that it wraps.
 */
export function mixedDocument(rounds = 6, style: Record<string, unknown> = {}): DocumentNode {
  const next = random(169);
  const content: Block[] = [];
  for (let i = 0; i < rounds; i += 1) {
    content.push(
      heading(2, [`${i + 1}. ${formWords(3, next)}`], { weight: 700, size: 12 }),
      paragraph([
        `${formWords(14, next)} `,
        text('Fällig bis ', { weight: 600 }),
        text('17 Ιανουαρίου 2026', {}),
        ` vom ${formWords(10, next)} `,
        text(`${(i * 12.5 + 1000).toFixed(2)} EUR`, { features: ['tnum'] }),
        ` ${formWords(12, next)} ☐ ${formWords(6, next)} ✔ ${formWords(8, next)}`,
      ]),
      paragraph([`Donaudampfschifffahrtsgesellschaft Betriebskostenabrechnung Wohnungseigentümerinnen ${formWords(40, next)}`], { hyphenate: true, align: 'left' }),
      paragraph([`${formWords(30, next)}`, text(' kursiv und fett', { italic: true })], { hyphenate: true }),
      table({
        columns: [{ auto: true }, { fr: 1 }, { width: 55, align: 'right' }],
        rows: [0, 1, 2].map((r) => [
          paragraph([`${r + 1}`]),
          paragraph([formWords(5, next)]),
          paragraph([text(`${(r * 13.37 + i).toFixed(2)}`, { features: ['tnum'] })]),
        ]),
      }),
      choices({ items: ['Romane', 'Sachbücher', 'Zeitschriften', 'Sonstiges'].map((label, c) => ({ label: [`${label} ${i}`], checked: c === i % 4 })) }),
      grid({
        columns: [{ width: 70 }, { fr: 1 }],
        cells: [[paragraph([`${formWords(2, next)}:`], { weight: 600 }), paragraph([formWords(16, next)])]],
      }),
      spacer(6),
    );
  }
  return documentOf(content, style);
}
