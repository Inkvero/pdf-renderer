// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The writer draws a kept run with the glyph objects of the layout's parse of the font, and pdfkit writes the PDF's
// ToUnicode map (the text copied out of it) from their code points. fontkit gives a glyph made for characters exactly
// those in any parse, but a glyph made for none (a later glyph of a multiple substitution) the code points of whatever
// glyph of its id that parse made first. So a run is kept only when each glyph has code points and, joined in order,
// they are exactly the code points of the text it was shaped from; the writer shapes any other text itself.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import type { Font, Glyph } from 'fontkit';
import { paragraph, text } from '../src/index.ts';
import type { Block, DocumentNode } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import type { Face, KeptRun } from '../src/fonts.ts';
import { bytesEqual, pipeline } from './support/kept-runs.ts';
import { loadFont } from './support/fixtures.ts';
import { formFonts, formWords } from './support/form.ts';
import { random } from './support/generated-text.ts';

const SIZE = 10;
const ARABIC = 'Noto Sans Arabic';
/** U+0622 ARABIC LETTER ALEF WITH MADDA ABOVE: Noto Sans Arabic substitutes an alef and a madda for it. */
const ALEF_MADDA = '\u0622';
/** Glyph 301 of Noto Sans Arabic, the madda that substitution adds, and U+0653, the character it is the glyph of. */
const MADDA_GLYPH = 301;
const MADDA = 0x0653;

/** A font book of Inter, DejaVu Sans Mono (`Mono`) and Noto Sans Arabic, each in a parse of its own. */
const bookOf = (): { book: FontBook; inter: Face; mono: Face; arabic: Face } => {
  const book = new FontBook([...formFonts(), { family: ARABIC, weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') }]);
  return { book, inter: book.face('Inter', 400, false), mono: book.face('Mono', 400, false), arabic: book.face(ARABIC, 400, false) };
};

/** Measures `value` as line breaking does, without a shaping, then keeps it as for a line that is drawn. */
const measureAndKeep = (book: FontBook, face: Face, value: string, features: string[] = []): KeptRun | undefined => {
  book.measure(face, value, SIZE, features);
  book.keepForDrawing(face, value, SIZE, features);
  return book.keptRun(face, value, SIZE, features);
};

const codePointsOf = (value: string): number[] => [...value].map((ch) => ch.codePointAt(0)!);
/** The glyphs of `value` in the face's own parse, as the book shaped them. */
const glyphsOf = (face: Face, value: string, features: string[] = []): Glyph[] => (face._font as Font).layout(value, features.length > 0 ? features : undefined).glyphs;

describe('a run whose glyphs do not spell its text is not kept', () => {
  it('not a multiple substitution whose later glyph has no code points (U+0622 in Noto Sans Arabic, in a fresh parse)', () => {
    const { book, arabic, inter } = bookOf();
    expect(measureAndKeep(book, arabic, ALEF_MADDA)).toBeUndefined();
    // The run the book shaped: the madda glyph made for no character, the alef for U+0622. Its code points joined are
    // the text's, but a parse that made the madda for U+0653 first gives that glyph [U+0653] instead (the next test).
    expect(glyphsOf(arabic, ALEF_MADDA).map((glyph) => [glyph.id, glyph.codePoints])).toEqual([
      [MADDA_GLYPH, []],
      [expect.any(Number), [0x0622]],
    ]);
    // In the same book, a text whose glyphs do spell it is kept, in both faces: a plain alef, and Latin text.
    expect(measureAndKeep(book, arabic, '\u0627')).toBeDefined();
    expect(measureAndKeep(book, inter, 'Rechnung 12')).toBeDefined();
    expect(book.keptGlyphs).toBe(1 + glyphsOf(inter, 'Rechnung 12').length);
  });

  it('not the same run in a parse that has looked up every character of the font, where the madda has U+0653', () => {
    const { book, arabic } = bookOf();
    const font = arabic._font as Font & { characterSet: number[] };
    for (const codePoint of font.characterSet) font.glyphForCodePoint(codePoint);
    expect(measureAndKeep(book, arabic, ALEF_MADDA)).toBeUndefined();
    expect(book.keptGlyphs).toBe(0);
    // Every glyph has code points now, but together they spell more than the text.
    expect(glyphsOf(arabic, ALEF_MADDA).find((glyph) => glyph.id === MADDA_GLYPH)!.codePoints).toEqual([MADDA]);
    // A fresh parse of the same file gives that glyph none: the two parses disagree on it.
    const fresh = fontkit.create(loadFont('NotoSansArabic-Regular.ttf')) as Font;
    expect(fresh.layout(ALEF_MADDA).glyphs.find((glyph) => glyph.id === MADDA_GLYPH)!.codePoints).toEqual([]);
  });

  it('not glyphs in another order than the text, characters composed into another, or a character drawn as a space', () => {
    const { book, arabic, inter } = bookOf();
    const cases: [Face, string, (glyphs: Glyph[]) => void][] = [
      // Alef and dal, laid out right to left: their glyphs come in the other order.
      [arabic, '\u0627\u062f', (glyphs) => expect(glyphs.map((glyph) => glyph.codePoints)).toEqual([[0x062f], [0x0627]])],
      // An `e` and a combining acute accent: fontkit draws the one glyph of U+00E9.
      [inter, 'Cafe\u0301', (glyphs) => expect(glyphs.at(-1)!.codePoints).toEqual([0x00e9])],
      // The combining grapheme joiner, a default-ignorable character: fontkit draws a space for it.
      [inter, 'a\u034fb', (glyphs) => expect(glyphs[1]!.codePoints).toEqual([0x20])],
    ];
    for (const [face, value, shaped] of cases) {
      expect(measureAndKeep(book, face, value)).toBeUndefined();
      shaped(glyphsOf(face, value));
    }
    expect(book.keptGlyphs).toBe(0);
  });
});

describe('ordinary runs are still kept', () => {
  /** Each text with its face and features, and what the test looks for in its glyphs. */
  const runs: [string, 'inter' | 'mono', string, string[], 'ligature' | 'mark' | 'plain'][] = [
    ['Latin', 'inter', 'Rechnung 12 vom 17.11.2026', [], 'plain'],
    ['Latin with a feature', 'inter', '1.234,56 EUR', ['tnum'], 'plain'],
    ['Greek', 'inter', '17 \u0399\u03b1\u03bd\u03bf\u03c5\u03b1\u03c1\u03af\u03bf\u03c5 2026', [], 'plain'],
    ['Cyrillic', 'inter', '\u041f\u043b\u0430\u0442\u0451\u0436 850,00', [], 'plain'],
    ['a ligature of the default features', 'inter', 'Seite 1 -> 2 --> 3', [], 'ligature'],
    ['a ligature of a feature asked for', 'mono', 'office', ['dlig'], 'ligature'],
    ['a combining mark without a precomposed form', 'inter', '\u0437\u0430\u0301\u043c\u043e\u043a', [], 'mark'],
    ['two combining marks', 'mono', 'q\u0323\u0301 x\u0301', [], 'mark'],
    ['a character outside the Basic Multilingual Plane', 'inter', 'A \u{1d400} B', [], 'plain'],
  ];

  for (const [name, which, value, features, kind] of runs) {
    it(`keeps ${name}`, () => {
      const book = bookOf();
      const face = book[which];
      const run = measureAndKeep(book.book, face, value, features);
      expect(run).toBeDefined();
      expect(book.book.keptGlyphs).toBe(run!.glyphs.length);
      // The glyphs are the shaper's, and their code points spell the text.
      expect(run!.glyphs.map((glyph) => glyph.id)).toEqual(glyphsOf(face, value, features).map((glyph) => glyph.id));
      expect(run!.glyphs.flatMap((glyph) => glyph.codePoints)).toEqual(codePointsOf(value));
      if (kind === 'ligature') expect(run!.glyphs.some((glyph) => glyph.codePoints.length > 1)).toBe(true);
      if (kind === 'mark') expect(run!.glyphs.some((glyph) => glyph.codePoints.length === 1 && glyph.codePoints[0] === 0x0301)).toBe(true);
    });
  }
});

describe('a text that is not kept is drawn as without kept runs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const next = random(622);
  // Accents typed as combining marks after their letters, which fontkit composes, between texts that are kept.
  const document = {
    meta: { title: 'Code points', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
    page: { width: 260, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
    content: [
      paragraph(['Cafe\u0301 und Re\u0301sume\u0301 ', text('Fa\u0308llig', { weight: 700 }), ' ', text('1.234,56', { features: ['tnum'] }), ` ${formWords(20, next)}`]),
      paragraph([text('Rene\u0301e', { features: ['tnum'] }), ` ${formWords(30, next)}`]),
    ] as Block[],
  } as DocumentNode;

  it('gives the same bytes as a render with none kept and one with no runs at all', { timeout: 60_000 }, async () => {
    const offered: string[] = [];
    const keep = FontBook.prototype.keepForDrawing;
    vi.spyOn(FontBook.prototype, 'keepForDrawing').mockImplementation(function (this: FontBook, ...args: Parameters<FontBook['keepForDrawing']>) {
      offered.push(args[1]);
      keep.apply(this, args);
    });
    const withRuns = await pipeline(document);
    vi.restoreAllMocks();
    const composed = (value: string): boolean => /[\u0301\u0308]/u.test(value);
    // The composed texts were measured and offered for keeping, the writer looked each up, and none was kept.
    expect(offered.filter(composed).length).toBeGreaterThanOrEqual(3);
    const looked = withRuns.lookups.filter((lookup) => composed(lookup.text));
    expect(looked.length).toBeGreaterThanOrEqual(3);
    expect(looked.every((lookup) => lookup.run === undefined)).toBe(true);
    // The other texts were kept and drawn from what was kept.
    expect(withRuns.lookups.some((lookup) => lookup.run !== undefined)).toBe(true);

    const none = await pipeline(document, { maxKeptGlyphs: 0 });
    const without = await pipeline(document, { runs: false });
    expect(none.book.keptGlyphs).toBe(0);
    expect(bytesEqual(withRuns.pdf, none.pdf)).toBe(true);
    expect(bytesEqual(withRuns.pdf, without.pdf)).toBe(true);
  });
});
