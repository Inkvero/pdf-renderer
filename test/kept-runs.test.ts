// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The writer draws the glyphs the layout shaped for each drawn text (`FontBook.keepForDrawing`, `keptRun`) instead
// of shaping the text again. A kept run is the run of one text only: of that face, size, features, script and
// direction, and exactly that text. It is kept for the time of one render and within a bound, and the bytes of
// the PDF are those the writer makes when it shapes every text itself.

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { choices, paragraph, text } from '../src/index.ts';
import type { Block, DocumentNode } from '../src/index.ts';
import { FontBook, MAX_KEPT_GLYPHS, NEVER_DRAWN } from '../src/fonts.ts';
import type { Face, Shaping } from '../src/fonts.ts';
import type { Item } from '../src/layout/items.ts';
import { bytesEqual, mixedDocument, pipeline } from './support/kept-runs.ts';
import type { Lookup } from './support/kept-runs.ts';
import { formFonts, formWords } from './support/form.ts';
import { random } from './support/generated-text.ts';
import { loadFont } from './support/fixtures.ts';

const textItems = (laidOut: { pages: { items: Item[] }[] }): Extract<Item, { kind: 'text' }>[] =>
  laidOut.pages.flatMap((page) => page.items).filter((item): item is Extract<Item, { kind: 'text' }> => item.kind === 'text');

/** Glyphs the shaper gives for what is drawn of `value`. */
const glyphCount = (face: Face, value: string, features: readonly string[], script?: string): number => {
  const visible = [...value].filter((ch) => !NEVER_DRAWN.has(ch.codePointAt(0)!)).join('');
  return visible === '' ? 0 : (face._font as Font).layout(visible, features.length > 0 ? [...features] : undefined, script).glyphs.length;
};

describe('a kept run is the run of one text only', () => {
  const SIZE = 10;
  const TEXT = 'Rechnung 12';
  const PLAIN = 'Rechnung 14';
  /** A font book in which `TEXT` is measured and kept in the regular face at 10 pt with `tnum` and the script `latn`. */
  const kept = (): { book: FontBook; regular: Face; bold: Face; mono: Face } => {
    const book = new FontBook(formFonts());
    const regular = book.face('Inter', 400, false);
    const bold = book.face('Inter', 700, false);
    const mono = book.face('Mono', 400, false);
    // Every other face and size is measured too, so that a missing run is the key's doing and not an unknown face.
    for (const face of [regular, bold, mono]) {
      book.measure(face, TEXT, SIZE, ['tnum'], undefined, 'latn');
      book.measure(face, TEXT, SIZE + 0.5, ['tnum'], undefined, 'latn');
    }
    book.measure(regular, TEXT, SIZE, [], undefined, 'latn');
    book.measure(regular, TEXT, SIZE, ['tnum'], undefined, 'grek');
    book.measure(regular, TEXT, SIZE, ['tnum'], undefined, undefined);
    book.measure(regular, `${TEXT} `, SIZE, ['tnum'], undefined, 'latn');
    book.measure(regular, 'Rechnung 13', SIZE, ['tnum'], undefined, 'latn');
    book.keepForDrawing(regular, TEXT, SIZE, ['tnum'], 'latn');
    // A text kept in the plainest way, for the direction: no features, no script.
    book.measure(regular, PLAIN, SIZE, []);
    book.keepForDrawing(regular, PLAIN, SIZE, []);
    return { book, regular, bold, mono };
  };

  it('is found for the text, face, size, features and script it was kept with', () => {
    const { book, regular } = kept();
    const run = book.keptRun(regular, TEXT, SIZE, ['tnum'], undefined, 'latn');
    expect(run).toBeDefined();
    expect(run!.glyphs.map((glyph) => glyph.id)).toEqual((regular._font as Font).layout(TEXT, ['tnum'], 'latn').glyphs.map((glyph) => glyph.id));
    // The count is the glyphs of the two texts kept, exactly.
    expect(book.keptGlyphs).toBe(run!.glyphs.length + book.keptRun(regular, PLAIN, SIZE, [])!.glyphs.length);
    // The same strings in other objects are the same key.
    expect(book.keptRun(regular, `Rechnung ${'12'}`, SIZE, ['t' + 'num'], undefined, 'latn')).toBe(run);
  });

  it('is not used for another face', () => {
    const { book, bold, mono } = kept();
    expect(book.keptRun(bold, TEXT, SIZE, ['tnum'], undefined, 'latn')).toBeUndefined();
    expect(book.keptRun(mono, TEXT, SIZE, ['tnum'], undefined, 'latn')).toBeUndefined();
  });

  it('is not used for another size', () => {
    const { book, regular } = kept();
    expect(book.keptRun(regular, TEXT, SIZE + 0.5, ['tnum'], undefined, 'latn')).toBeUndefined();
    expect(book.keptRun(regular, TEXT, SIZE * 2, ['tnum'], undefined, 'latn')).toBeUndefined();
  });

  it('is not used for other features', () => {
    const { book, regular } = kept();
    expect(book.keptRun(regular, TEXT, SIZE, [], undefined, 'latn')).toBeUndefined();
    expect(book.keptRun(regular, TEXT, SIZE, ['tnum', 'liga'], undefined, 'latn')).toBeUndefined();
    expect(book.keptRun(regular, TEXT, SIZE, ['liga'], undefined, 'latn')).toBeUndefined();
  });

  it('is not used for another script, or for none', () => {
    const { book, regular } = kept();
    expect(book.keptRun(regular, TEXT, SIZE, ['tnum'], undefined, 'grek')).toBeUndefined();
    expect(book.keptRun(regular, TEXT, SIZE, ['tnum'], undefined, undefined)).toBeUndefined();
  });

  it('is not used for a text shaped with a direction, whichever direction', () => {
    const { book, regular } = kept();
    const shapings: Shaping[] = [
      { direction: 'ltr', level: 0 },
      { direction: 'rtl', level: 1 },
      { script: 'latn', direction: 'ltr', level: 0 },
      { script: 'arab', direction: 'rtl', level: 1 },
    ];
    expect(book.keptRun(regular, PLAIN, SIZE, [])).toBeDefined();
    for (const shaping of shapings) {
      expect(book.keptRun(regular, PLAIN, SIZE, [], shaping)).toBeUndefined();
      expect(book.keptRun(regular, TEXT, SIZE, ['tnum'], shaping, 'latn')).toBeUndefined();
    }
  });

  it('keeps nothing of a text that was shaped with a direction', () => {
    const book = new FontBook(formFonts());
    const regular = book.face('Inter', 400, false);
    for (const direction of ['ltr', 'rtl'] as const) book.measure(regular, TEXT, SIZE, [], { direction, level: direction === 'ltr' ? 0 : 1 });
    book.keepForDrawing(regular, TEXT, SIZE, []);
    expect(book.keptGlyphs).toBe(0);
    expect(book.keptRun(regular, TEXT, SIZE, [])).toBeUndefined();
  });

  it('is not used for another text, not even by a space, a digit or an invisible character', () => {
    const { book, regular } = kept();
    for (const other of ['Rechnung 13', `${TEXT} `, ` ${TEXT}`, 'Rechnung 1', 'rechnung 12', 'Rechnung­12', `${TEXT}​`, '']) {
      expect(book.keptRun(regular, other, SIZE, ['tnum'], undefined, 'latn')).toBeUndefined();
    }
  });

  it('is not used for a face that was never measured', () => {
    const { book } = kept();
    const other = new FontBook(formFonts()).face('Inter', 400, false);
    expect(book.keptRun(other, TEXT, SIZE, ['tnum'], undefined, 'latn')).toBeUndefined();
  });

  it('is only kept for a text that was measured, once, and not changed by keeping it again', () => {
    const book = new FontBook(formFonts());
    const regular = book.face('Inter', 400, false);
    book.keepForDrawing(regular, TEXT, SIZE, []);
    expect(book.keptGlyphs).toBe(0);
    book.measure(regular, TEXT, SIZE, []);
    book.keepForDrawing(regular, TEXT, SIZE, []);
    const first = book.keptRun(regular, TEXT, SIZE, []);
    const glyphs = book.keptGlyphs;
    book.measure(regular, TEXT, SIZE, []);
    book.keepForDrawing(regular, TEXT, SIZE, []);
    expect(book.keptGlyphs).toBe(glyphs);
    expect(book.keptRun(regular, TEXT, SIZE, [])).toBe(first);
  });
});

describe('the writer never draws a kept run for another size or another fallback face', () => {
  const SENTENCE = 'Betrag 1.234,50 ☐ Ja';
  const documentOf = (content: Block[]): DocumentNode =>
    ({
      meta: { title: 'Sizes', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 400, height: 500, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: { font: 'Inter', size: 10 },
      content,
    }) as DocumentNode;
  // The same text at 10 and at 14 pt, with and without a feature; `☐` is drawn from the fallback face, in both.
  const sized = documentOf(
    [10, 14, 10, 14].flatMap((size, i): Block[] => [
      paragraph([text(SENTENCE, { size, features: ['tnum'] })]),
      paragraph([text(SENTENCE, { size, features: ['tnum'], weight: 700 })]),
      paragraph([text(`${SENTENCE} ${i}`, { size })]),
    ]),
  );

  const keyOf = (face: Face, size: number, features: readonly string[], value: string, script?: string): string =>
    JSON.stringify([face.key, size, features, value, script ?? null]);

  it('looks a run up for the face and size of the text it draws, and draws only what was kept for those', async () => {
    const { book, laidOut, lookups, pdf } = await pipeline(sized);
    const drawn = new Set(textItems(laidOut).map((item) => keyOf(item.face, item.size, book.ownFeatures(item.face, item.features), item.text, item.script)));
    const sizes = new Set(textItems(laidOut).map((item) => item.size));
    const faces = new Set(textItems(laidOut).filter((item) => item.text.includes('☐')).map((item) => item.face.key));
    expect([...sizes].sort()).toEqual([10, 14]);
    // The ballot box comes from the fallback face, the words around it from Inter.
    expect(faces).toEqual(new Set(['Mono-400-normal']));
    expect(new Set(textItems(laidOut).map((item) => item.face.key))).toEqual(new Set(['Inter-400-normal', 'Inter-700-normal', 'Mono-400-normal']));

    const found = lookups.filter((lookup): lookup is Lookup & { run: NonNullable<Lookup['run']> } => lookup.run !== undefined);
    expect(found.length).toBeGreaterThan(0);
    const keys = (list: Lookup[]): Set<string> => new Set(list.map((l) => keyOf(l.face, l.size, l.features, l.text, l.script)));
    // Every run the writer was given belongs to a text that is drawn exactly so, and is the one the book holds for it.
    for (const lookup of found) {
      expect(drawn.has(keyOf(lookup.face, lookup.size, lookup.features, lookup.text, lookup.script))).toBe(true);
      expect(book.keptRun(lookup.face, lookup.text, lookup.size, lookup.features, undefined, lookup.script as never)).toBe(lookup.run);
    }
    // Runs were used at both sizes, in Inter and in the fallback face.
    expect(new Set(found.map((l) => l.size))).toEqual(new Set([10, 14]));
    expect(new Set(found.map((l) => l.face.key))).toEqual(new Set(['Inter-400-normal', 'Inter-700-normal', 'Mono-400-normal']));
    // A text is drawn with only the features its face has: `tnum` in Inter, none in the fallback face.
    // The run for a text at 10 pt is not the one for the same text at 14 pt, and the one for the fallback face is its own.
    const at = (size: number, face: string, value: string): Lookup['run'] =>
      found.find((l) => l.size === size && l.face.key === face && l.text === value && l.features.includes('tnum') === face.startsWith('Inter'))?.run;
    const interText = textItems(laidOut).find((item) => item.face.key === 'Inter-400-normal' && item.features.includes('tnum'))!.text;
    expect(at(10, 'Inter-400-normal', interText)).toBeDefined();
    expect(at(14, 'Inter-400-normal', interText)).toBeDefined();
    expect(at(10, 'Inter-400-normal', interText)).not.toBe(at(14, 'Inter-400-normal', interText));
    expect(at(10, 'Mono-400-normal', '☐')).toBeDefined();
    expect(at(10, 'Mono-400-normal', '☐')).not.toBe(at(14, 'Mono-400-normal', '☐'));
    // The box is in the fallback face's glyphs, not in Inter's (where it is missing).
    const mono = fontkit.create(loadFont('DejaVuSansMono.ttf')) as Font;
    expect(at(10, 'Mono-400-normal', '☐')!.glyphs.map((g) => g.id)).toEqual([mono.glyphForCodePoint(0x2610).id]);

    // Asked for the other face or the other size, the book holds nothing.
    const inter = book.face('Inter', 400, false);
    const monoFace = book.face('Mono', 400, false);
    expect(book.keptRun(inter, '☐', 10, ['tnum'])).toBeUndefined();
    expect(book.keptRun(monoFace, interText, 10, ['tnum'])).toBeUndefined();
    expect(book.keptRun(inter, interText, 12, ['tnum'])).toBeUndefined();
    expect(keys(lookups).size).toBeGreaterThan(0);

    // And the PDF is the one made without runs.
    expect(bytesEqual(pdf, (await pipeline(sized, { runs: false })).pdf)).toBe(true);
  });
});

describe('the bound on the glyphs kept', () => {
  const document = mixedDocument(6);

  /** The calls to the shaper (fontkit's `layout`) made while `work` runs. */
  const shapingCalls = async (work: () => Promise<unknown>): Promise<number> => {
    const proto = Object.getPrototypeOf(new FontBook(formFonts()).face('Inter', 400, false)._font) as { layout: (...args: unknown[]) => unknown };
    const layout = proto.layout;
    let calls = 0;
    const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, ...args: unknown[]) {
      calls += 1;
      return layout.apply(this, args);
    });
    try {
      await work();
    } finally {
      spy.mockRestore();
    }
    return calls;
  };

  it('is 262,144 glyphs', () => {
    expect(MAX_KEPT_GLYPHS).toBe(262_144);
  });

  it('stops the kept count at the cap, makes the same bytes as with the default cap and with no runs, and shapes the rest as before', { timeout: 60_000 }, async () => {
    const none = await pipeline(document, { runs: false });
    const full = await pipeline(document);
    const total = full.book.keptGlyphs;
    expect(total).toBeGreaterThan(2_000);
    expect(textItems(full.laidOut).length).toBeGreaterThan(200);
    expect(full.laidOut.pages.length).toBeGreaterThanOrEqual(4);
    expect(bytesEqual(full.pdf, none.pdf)).toBe(true);

    // What the writer shapes itself, per cap: after layout, in the writer alone.
    const written = async (options: { maxKeptGlyphs?: number; runs?: boolean }): Promise<{ calls: number; kept: number; pdf: Uint8Array; lookupsFound: number }> => {
      let result!: Awaited<ReturnType<typeof pipeline>>;
      // Layout shapes as much for each cap; its calls are taken off by laying out once more without the writer.
      const all = await shapingCalls(async () => {
        result = await pipeline(document, options);
      });
      const layoutOnly = await shapingCalls(async () => {
        const { createLayoutContext } = await import('../src/layout/blocks.ts');
        const { paginate } = await import('../src/layout/paginate.ts');
        const { validateDocument } = await import('../src/validate.ts');
        const book = new FontBook(formFonts(), { fallbackFonts: ['Mono'], ...(options.maxKeptGlyphs !== undefined ? { maxKeptGlyphs: options.maxKeptGlyphs } : {}) });
        const doc = validateDocument(structuredClone(document));
        paginate(doc, createLayoutContext(doc, book));
      });
      return { calls: all - layoutOnly, kept: result.book.keptGlyphs, pdf: result.pdf, lookupsFound: result.lookups.filter((l) => l.run).length };
    };
    const writerNone = await written({ runs: false });
    const writerFull = await written({});
    expect(writerFull.calls).toBeLessThan(writerNone.calls);

    for (const cap of [0, 1, 300, 1_000, Math.floor(total / 2), total - 1]) {
      const capped = await pipeline(document, { maxKeptGlyphs: cap });
      // Never past the cap, and (but for 0) something is kept.
      expect(capped.book.keptGlyphs).toBeLessThanOrEqual(cap);
      if (cap >= 300) expect(capped.book.keptGlyphs).toBeGreaterThan(0);
      expect(capped.book.keptGlyphs).toBeLessThan(total);
      expect(bytesEqual(capped.pdf, none.pdf)).toBe(true);
      expect(bytesEqual(capped.pdf, full.pdf)).toBe(true);
    }

    // Nothing kept: the writer shapes as many times as without runs. A few hundred glyphs: in between.
    const zero = await written({ maxKeptGlyphs: 0 });
    expect(zero.kept).toBe(0);
    expect(zero.lookupsFound).toBe(0);
    expect(zero.calls).toBe(writerNone.calls);
    const some = await written({ maxKeptGlyphs: 300 });
    expect(some.kept).toBeLessThanOrEqual(300);
    expect(some.lookupsFound).toBeGreaterThan(0);
    expect(some.calls).toBeLessThan(writerNone.calls);
    expect(some.calls).toBeGreaterThan(writerFull.calls);
  });

  it('keeps no more once a run would pass the cap, even a shorter one that would still fit', async () => {
    const book = new FontBook(formFonts(), { maxKeptGlyphs: 12 });
    const regular = book.face('Inter', 400, false);
    const strings = ['aaaaaa', 'bbbbbbbbbbbbbbbb', 'cc'];
    for (const value of strings) book.measure(regular, value, 10, []);
    for (const value of strings) book.keepForDrawing(regular, value, 10, []);
    expect(book.keptGlyphs).toBe(6);
    expect(book.keptRun(regular, 'aaaaaa', 10, [])).toBeDefined();
    expect(book.keptRun(regular, 'bbbbbbbbbbbbbbbb', 10, [])).toBeUndefined();
    expect(book.keptRun(regular, 'cc', 10, [])).toBeUndefined();
  });

  it('keeps nothing with a cap of 0, whatever is measured', () => {
    const book = new FontBook(formFonts(), { maxKeptGlyphs: 0 });
    const regular = book.face('Inter', 400, false);
    book.measure(regular, 'Rechnung', 10, []);
    book.keepForDrawing(regular, 'Rechnung', 10, []);
    expect(book.keptGlyphs).toBe(0);
    expect(book.keptRun(regular, 'Rechnung', 10, [])).toBeUndefined();
  });
});

describe('only the texts that are drawn are kept', () => {
  it('keeps no more glyphs than the drawn texts have, on a document that wraps a lot, and not the candidate lines of line breaking', { timeout: 60_000 }, async () => {
    const next = random(77);
    // Narrow and long: each paragraph breaks into many lines, and every break is tried at several places.
    const wrapping = {
      meta: { title: 'Wrapping', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 180, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
      content: Array.from({ length: 12 }, (_, i): Block => paragraph([`${formWords(70, next)} `, text('fett', { weight: 700 }), ` ${i} ${formWords(30, next)}`], { hyphenate: i % 2 === 0 })),
    } as DocumentNode;

    const proto = Object.getPrototypeOf(new FontBook(formFonts()).face('Inter', 400, false)._font) as { layout: (...args: unknown[]) => { glyphs: unknown[] } };
    const layout = proto.layout;
    let shaped = 0;
    const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const run = layout.apply(this, args);
      shaped += run.glyphs.length;
      return run;
    });
    let result!: Awaited<ReturnType<typeof pipeline>>;
    try {
      result = await pipeline(wrapping, { runs: false });
    } finally {
      spy.mockRestore();
    }
    const { book, laidOut } = await pipeline(wrapping);
    const items = textItems(laidOut);
    // Each distinct drawn text once: glyphs the shaper gives for what is drawn.
    const distinct = new Map<string, number>();
    for (const item of items) {
      distinct.set(JSON.stringify([item.face.key, item.size, item.features, item.text, item.script ?? null]), glyphCount(item.face, item.text, item.features, item.script));
    }
    const drawnGlyphs = [...distinct.values()].reduce((sum, n) => sum + n, 0);
    expect(items.length).toBeGreaterThan(100);
    expect(result.laidOut.pages.length).toBeGreaterThan(1);
    // The layout shaped far more than is drawn: the pieces it tried, and not only the lines it made.
    expect(shaped).toBeGreaterThan(drawnGlyphs * 1.2);
    expect(book.keptGlyphs).toBeGreaterThan(drawnGlyphs * 0.5);
    expect(book.keptGlyphs).toBeLessThanOrEqual(drawnGlyphs);
  });
});

describe('the same bytes with kept runs and without', () => {
  const documentOf = (content: Block[], style: Record<string, unknown> = {}): DocumentNode =>
    ({
      meta: { title: 'Bytes', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 260, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4, ...style },
      content,
    }) as DocumentNode;
  const next = random(5);

  const documents: [string, DocumentNode][] = [
    [
      'letterless pieces between scripts',
      documentOf([
        paragraph(['Rechnung vom ', text('17.11.2026', { weight: 700 }), ' über ', text('1.200,00', { features: ['tnum'] }), ' EUR, fällig am ', text('01.12.2026,', { italic: true }), ' laut Αναφορά 12.05.2026 και Платёж 850,00 ως']),
        paragraph(['Rechnungen 2.050,00']),
        paragraph([text('17.11.2026', { weight: 600 })]),
        paragraph([`${formWords(12, next)} Ιανουαρίου 2026 ${formWords(8, next)} 31.12.2026 Декабрь 2026 ${formWords(10, next)}`]),
      ]),
    ],
    ['style.leading between', mixedDocument(2, { leading: 'between' })],
    [
      'hyphenation',
      documentOf(
        [paragraph([`Betriebskostenabrechnung Donaudampfschifffahrtsgesellschaft ${formWords(60, next)} Wohnungseigentümerinnen`], { hyphenate: true }), paragraph([formWords(40, next)], { hyphenate: true, align: 'right' })],
      ),
    ],
    ['fallback fonts', documentOf([paragraph([`${formWords(10, next)} ☐ ${formWords(6, next)} ☑ ♠ ✔ ${formWords(10, next)} ☐☐☐`]), paragraph([text('☐ Ja ☐ Nein', { weight: 700, size: 14 })])])],
    [
      'choices',
      documentOf([
        choices({ items: ['Romane', 'Sachbücher', 'Zeitschriften', 'Hörbücher', 'Filme', 'Sonstiges'].map((label, i) => ({ label: [`${label} ${i}`], checked: i % 2 === 0 })) }),
        choices({ items: [{ label: [`${formWords(30, next)}`], checked: true }, { label: ['kurz'], checked: false }] }),
      ]),
    ],
    [
      'features',
      documentOf([
        paragraph([text('0123456789 1.234,56 ', { features: ['tnum'] }), text('fi fl ffi ', { features: ['liga', 'kern'] }), text('1/2 3/4 ', { features: ['frac'] }), text(formWords(20, next), { features: ['ss01'] })]),
        paragraph([text(formWords(25, next), { features: ['tnum'], weight: 700, size: 12 })]),
      ]),
    ],
    ['mixed pages', mixedDocument(3)],
  ];

  for (const [name, document] of documents) {
    it(`gives the same bytes for ${name} with kept runs, with none kept and with no runs at all`, { timeout: 60_000 }, async () => {
      const withRuns = await pipeline(document);
      const none = await pipeline(document, { maxKeptGlyphs: 0 });
      const without = await pipeline(document, { runs: false });
      expect(withRuns.book.keptGlyphs).toBeGreaterThan(0);
      expect(withRuns.lookups.some((lookup) => lookup.run !== undefined)).toBe(true);
      expect(none.book.keptGlyphs).toBe(0);
      expect(none.lookups.every((lookup) => lookup.run === undefined)).toBe(true);
      expect(bytesEqual(withRuns.pdf, none.pdf)).toBe(true);
      expect(bytesEqual(withRuns.pdf, without.pdf)).toBe(true);
    });
  }
});

describe('kept runs belong to the render that shaped them', () => {
  const script = fileURLToPath(new URL('./support/kept-runs-memory.ts', import.meta.url));
  const flags = process.features.typescript ? ['--no-warnings'] : ['--no-warnings', '--experimental-strip-types'];

  interface Report {
    pages: number;
    keptGlyphs: number;
    keptRuns: number;
    runsAlive: number;
    positionsKept: number;
    positionsAlive: number;
    bookAlive: boolean;
    bookAliveNow: boolean;
    heapNow: number[];
    heap: number[];
    buffersNow: number[];
    buffers: number[];
    peak: number[];
    fontsKept: number;
  }

  it('lets go of every kept run when the render ends, and after a warm-up a further large render raises the peak by no more than noise', { timeout: 300_000 }, async () => {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [...flags, '--expose-gc', script], { encoding: 'utf8', maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stderr}`));
        else resolve(stdout);
      });
    });
    const report = JSON.parse(output.trim().split('\n').pop()!) as Report;
    console.info(`kept runs: ${report.pages} pages, ${report.keptGlyphs} glyphs kept; heap right after each render and once settled (MB) ${report.heapNow.map((n) => (n / 2 ** 20).toFixed(1)).join(', ')} and ${report.heap.map((n) => (n / 2 ** 20).toFixed(1)).join(', ')}; array buffers right after each render and once settled (MB) ${report.buffersNow.map((n) => (n / 2 ** 20).toFixed(2)).join(', ')} and ${report.buffers.map((n) => (n / 2 ** 20).toFixed(2)).join(', ')}; peak (MB) ${report.peak.map((n) => (n / 2 ** 20).toFixed(0)).join(', ')}`);

    // The document is large enough to keep a good part of the bound.
    expect(report.pages).toBeGreaterThanOrEqual(90);
    expect(report.keptGlyphs).toBeGreaterThan(100_000);
    expect(report.keptRuns).toBeGreaterThan(1_000);
    // Once the render has ended, and with the font memory of the process still holding its fonts, no kept run and no
    // font book is reachable.
    expect(report.fontsKept).toBeGreaterThan(0);
    expect(report.runsAlive).toBe(0);
    // Nor the typed arrays that hold their positions, whose memory is outside the heap.
    expect(report.positionsKept).toBe(report.keptRuns);
    expect(report.positionsAlive).toBe(0);
    expect(report.bookAlive).toBe(false);
    // And at once, in the turn the render resolved in, while the document of the writer is still finishing its output.
    expect(report.bookAliveNow).toBe(false);

    // The memory in use after a collection, once each render is over, and the peak of the process, which a render
    // that starts from what the one before left would raise. A kept bound is about 15 MB at most (about 50 bytes a
    // glyph at 262,144). Without any kept run, three renders of this document leave the heap within 1 MB of each
    // other after a collection and the peak, from the second render on, where it was (measured). The
    // margin of the heap is a fraction of one bound over that: 4 MB, the sharp check. The peak has its own margin below.
    // Straight after a render resolves, with no turn in between and a collection at once, the document of the writer
    // is still finishing its output and is reachable. Nothing it reaches may lead to the kept runs: the heap then is
    // within a few MB of what it is once the process has settled (about 5 MB measured, from the document itself),
    // where holding the runs of the render showed about 41 MB more (measured). The margin, 16 MB, is
    // between the two and under a kept bound.
    for (const [i, now] of report.heapNow.entries()) expect(now - report.heap[i]!).toBeLessThan(16 * 2 ** 20);
    const [first, second, third] = report.heap as [number, number, number];
    expect(second - first).toBeLessThan(4 * 2 ** 20);
    expect(third - first).toBeLessThan(4 * 2 ** 20);
    // The peak is the highest resident memory the process has reached so far, so it only rises, and the first render
    // alone sometimes peaks about 40 MB below where every later one does (the allocator has not grown yet), which
    // makes "second minus first" a measure of that, not of what is kept. The first render is therefore a warm-up
    // and is not compared. The reading is the rise the third render causes above the highest of the first two: if
    // a render kept what it made for the next one, the third would peak higher than the second by that. Without
    // any kept run it is within a few MB of nothing (measured: 0 to 5 MB). The margin is 20 MB: more than the noise
    // of the allocator and of a loaded machine over a render that has already warmed up. It is coarse on purpose:
    // the heap checks above are the sharp ones.
    const peaks = report.peak as [number, number, number];
    expect(peaks[2] - peaks[1]).toBeLessThan(20 * 2 ** 20);

    // The positions of the kept runs are typed arrays, whose memory (`arrayBuffers`) is not in the heap, so the
    // heap checks above do not see it. A render that keeps its font book alive keeps those too: the settled figure then
    // rises by about 5.6 MB for each render (measured: 8.24, 13.87 and 19.51 MB over three renders), where without
    // that it stays where it is (4.24 MB, the same three times). The margin of that rise is 2 MB, between the two and
    // well above what the reading varies by. V8 frees array buffers on a thread of its own, so right after a render
    // the figure is read after two collections in one turn: then it is 0.80 MB above the settled one (measured),
    // where after one collection it is 4.6 to 9.5 MB above (measured). The margin there is 2.5 MB, between the two.
    const [firstBuffers, secondBuffers, thirdBuffers] = report.buffers as [number, number, number];
    expect(secondBuffers - firstBuffers).toBeLessThan(2 * 2 ** 20);
    expect(thirdBuffers - firstBuffers).toBeLessThan(2 * 2 ** 20);
    for (const [i, now] of report.buffersNow.entries()) expect(now - report.buffers[i]!).toBeLessThan(2.5 * 2 ** 20);
  });
});
