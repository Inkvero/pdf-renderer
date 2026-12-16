// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Three limits of the glyph runs the layout keeps for the writer (`FontBook.keepForDrawing`, `keptRun`): the runs
// held until it is known whether they are drawn stay few, a line measured only for its natural width keeps nothing,
// and the writer never draws a kept run for a piece of a right-to-left paragraph.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { choices, paragraph } from '../src/index.ts';
import type { DocumentNode, FontInput } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import type { KeptRun } from '../src/fonts.ts';
import { createLayoutContext, naturalWidth } from '../src/layout/blocks.ts';
import { paginate } from '../src/layout/paginate.ts';
import { validateDocument } from '../src/validate.ts';
import { PdfkitWriter } from '../src/writer-pdfkit.ts';
import { withLevels } from './support/bidi-double.ts';
import { loadFont } from './support/fixtures.ts';
import { formFonts } from './support/form.ts';
import { bytesEqual } from './support/kept-runs.ts';

const SIZE = 10;

describe('the runs held until they are known to be drawn', () => {
  it('stay few: shaping a great deal of text that is never drawn leaves only the latest to be kept', () => {
    const book = new FontBook(formFonts());
    const face = book.face('Inter', 400, false);
    // 3000 distinct texts of 12 glyphs: 36,000 glyphs, many times what is held at once.
    const texts = Array.from({ length: 3000 }, (_, i) => `Posten ${String(i).padStart(5, '0')}`);
    for (const value of texts) book.measure(face, value, SIZE, []);
    // The oldest were let go: drawing them keeps nothing, and they are shaped by the writer.
    for (const value of texts.slice(0, 1500)) book.keepForDrawing(face, value, SIZE, []);
    expect(book.keptGlyphs).toBe(0);
    // The latest are still held, so the bound is not a refusal to hold anything.
    for (const value of texts.slice(-10)) book.keepForDrawing(face, value, SIZE, []);
    expect(book.keptGlyphs).toBeGreaterThanOrEqual(10 * 12);
    expect(book.keptRun(face, texts[0]!, SIZE, [])).toBeUndefined();
    expect(book.keptRun(face, texts[texts.length - 1]!, SIZE, [])).toBeDefined();
  });
});

describe('a line measured only for its natural width', () => {
  const document = (content: DocumentNode['content']): DocumentNode =>
    ({
      meta: { title: 'Natural', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 300, height: 400, margins: { top: 30, right: 25, bottom: 30, left: 25 } },
      style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
      content,
    }) as DocumentNode;

  it('keeps nothing, and the same blocks laid out for drawing keep their runs', () => {
    // The labels of choices are measured for their natural width, and are drawn as lines of their own.
    const labels = ['Romane', 'Sachbücher', 'Zeitschriften', 'Hörbücher'];
    const doc = validateDocument(structuredClone(document([choices({ items: labels.map((label) => ({ label: [label], checked: false })) })])));
    const natural = new FontBook(formFonts(), { fallbackFonts: ['Mono'] });
    const naturalCtx = createLayoutContext(doc, natural);
    for (const block of doc.content) naturalWidth(block, naturalCtx);
    expect(natural.keptGlyphs).toBe(0);
    const drawn = new FontBook(formFonts(), { fallbackFonts: ['Mono'] });
    paginate(doc, createLayoutContext(doc, drawn));
    expect(drawn.keptGlyphs).toBeGreaterThan(0);
  });
});

describe('the writer and a piece of a right-to-left paragraph', () => {
  let restore = (): void => {};
  beforeAll(() => {
    restore = withLevels();
  });
  afterAll(() => restore());

  const HEBREW = 'Noto Sans Hebrew';
  const fonts = (): FontInput[] => [...formFonts(), { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') }];
  const document = {
    meta: { title: 'Hebrew', author: 'Test', lang: 'he', creationDate: '2026-12-01' },
    page: { width: 300, height: 400, margins: { top: 30, right: 25, bottom: 30, left: 25 } },
    style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
    content: [paragraph(['שלום עולם שלום'])],
  } as DocumentNode;
  const info = { title: 't', author: 'a', lang: 'he', creationDate: '2026-12-01', producer: 'p' };

  it('never draws a kept run for it, even where a run is there for any query', async () => {
    const book = new FontBook(fonts(), { fallbackFonts: [HEBREW, 'Mono'] });
    const laidOut = paginate(validateDocument(structuredClone(document)), createLayoutContext(validateDocument(structuredClone(document)), book));
    const items = laidOut.pages.flatMap((page) => page.items).filter((item) => 'shaping' in item && item.shaping);
    expect(items.length).toBeGreaterThan(0);

    // A run of other glyphs: if the writer drew it for a Hebrew piece, the bytes would change.
    const latin = new FontBook(formFonts());
    const inter = latin.face('Inter', 400, false);
    latin.measure(inter, 'Rechnung', SIZE, []);
    latin.keepForDrawing(inter, 'Rechnung', SIZE, []);
    const decoy = latin.keptRun(inter, 'Rechnung', SIZE, []) as KeptRun;
    expect(decoy).toBeDefined();
    const queries: unknown[][] = [];
    const runs = {
      keptRun: (...args: unknown[]) => {
        queries.push(args);
        return decoy;
      },
    };
    const withRuns = await new PdfkitWriter({ runs }).write(laidOut, info);
    const without = await new PdfkitWriter().write(laidOut, info);
    expect(queries).toEqual([]);
    expect(bytesEqual(withRuns, without)).toBe(true);
  });
});
