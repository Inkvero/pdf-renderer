// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A kept run holds its positions in a typed array outside the heap: an `Int32Array` when every value is a whole
// number within 32 bits and not -0, else a `Float64Array`, which reads back every number as itself. Either way the
// writer draws exactly what pdfkit would lay out from the shaper's values, and a position that is not a number at all
// is not kept. The values the shaper gives are planted through the font book's `beforeKeeping`.

import { describe, expect, it } from 'vitest';
import PDFDocument from 'pdfkit';
import type { Glyph } from 'fontkit';
import { FontBook } from '../src/fonts.ts';
import type { Face, FontBookOptions, KeptRun } from '../src/fonts.ts';
import { LayoutMemory } from '../src/writer-pdfkit.ts';
import { formFonts } from './support/form.ts';

const SIZE = 10;
const WHOLE = 'Rechnung 12';
const FRACTION = 'Rechnung 13';
const NEGATIVE_ZERO = 'Rechnung 14';
const BIG = 'Rechnung 15';
const MIXED = 'Rechnung 16';
const NOT_A_NUMBER = 'Rechnung 17';

type Positions = Parameters<NonNullable<FontBookOptions['beforeKeeping']>>[0];

/** The values planted in the positions of each text, by the text; the others keep what the shaper gave. */
const planted: Record<string, (positions: Positions) => void> = {
  [FRACTION]: (positions) => {
    positions[1]!.xOffset = 0.25;
  },
  [NEGATIVE_ZERO]: (positions) => {
    positions[2]!.yOffset = -0;
  },
  [BIG]: (positions) => {
    positions[3]!.xAdvance = 2 ** 31;
  },
  [MIXED]: (positions) => {
    positions[0]!.xOffset = 0.25;
    positions[2]!.yOffset = -0;
    positions[3]!.xAdvance = 2 ** 31;
  },
  [NOT_A_NUMBER]: (positions) => {
    (positions[4] as unknown as { yAdvance: unknown }).yAdvance = '5';
  },
};
const plant: NonNullable<FontBookOptions['beforeKeeping']> = (positions, text) => planted[text]?.(positions);

const bookOf = (): { book: FontBook; face: Face } => {
  const book = new FontBook(formFonts(), { beforeKeeping: plant });
  return { book, face: book.face('Inter', 400, false) };
};

/** Measures `value` as line breaking does, then keeps it as for a line that is drawn. */
const kept = (book: FontBook, face: Face, value: string): KeptRun | undefined => {
  const width = book.measure(face, value, SIZE, []);
  expect(Number.isFinite(width)).toBe(true);
  book.keepForDrawing(face, value, SIZE, []);
  return book.keptRun(face, value, SIZE, []);
};

/** A run as pdfkit leaves it after `layoutRun`: what the writer's copy is compared with. */
interface Laid {
  glyphs: Glyph[];
  positions: Record<string, number>[];
}

/** Texts whose planted values an `Int32Array` cannot hold, with what is planted. */
const floats: [string, string][] = [
  ['a value that is not a whole number (0.25)', FRACTION],
  ['a -0, which an Int32Array would read back as 0', NEGATIVE_ZERO],
  ['a value of 2^31, which does not fit in 32 bits', BIG],
  ['all three in one run', MIXED],
];

describe('the positions of a kept run', () => {
  it('are an Int32Array when every value is a whole number within 32 bits', () => {
    const { book, face } = bookOf();
    const run = kept(book, face, WHOLE)!;
    expect(run.positions).toBeInstanceOf(Int32Array);
    expect(run.positions).toHaveLength(run.glyphs.length * 4);
  });

  for (const [name, value] of floats) {
    it(`are a Float64Array that reads every value back as itself, with ${name}`, () => {
      const { book, face } = bookOf();
      const run = kept(book, face, value)!;
      expect(run).toBeDefined();
      expect(run.positions).toBeInstanceOf(Float64Array);
      expect(run.positions).toHaveLength(run.glyphs.length * 4);
      // What the shaper gave, read again from a second layout of the text with the same values planted.
      const font = face._font as { layout(text: string): { glyphs: Glyph[]; positions: Record<string, number>[] } };
      const shaped = font.layout(value);
      planted[value]!(shaped.positions as Positions);
      shaped.positions.forEach((position, i) => {
        for (const [k, key] of ['xAdvance', 'yAdvance', 'xOffset', 'yOffset'].entries()) {
          expect(Object.is(run.positions[i * 4 + k], position[key]), `${key} of glyph ${i}`).toBe(true);
        }
      });
      // The glyphs are the shaper's own objects, not copies: the same as the run's, which the book holds.
      expect(run.glyphs.length).toBe(shaped.glyphs.length);
      expect(run.glyphs.map((glyph) => glyph.id)).toEqual(shaped.glyphs.map((glyph) => glyph.id));
      expect(book.keptRun(face, value, SIZE, [])!.glyphs).toBe(run.glyphs);
    });
  }

  it('hold the planted values themselves', () => {
    const { book, face } = bookOf();
    expect(kept(book, face, FRACTION)!.positions[1 * 4 + 2]).toBe(0.25);
    expect(Object.is(kept(book, face, NEGATIVE_ZERO)!.positions[2 * 4 + 3], -0)).toBe(true);
    expect(kept(book, face, BIG)!.positions[3 * 4]).toBe(2 ** 31);
  });

  it('are not kept at all when a value is not a number, though the text is measured', () => {
    const { book, face } = bookOf();
    expect(kept(book, face, NOT_A_NUMBER)).toBeUndefined();
    expect(book.keptGlyphs).toBe(0);
    // The others are kept in the same book.
    expect(kept(book, face, WHOLE)).toBeDefined();
    expect(book.keptGlyphs).toBeGreaterThan(0);
  });
});

describe('the run the writer draws from a kept run', () => {
  /**
   * What pdfkit lays out for `value` in a font of its own with the same values planted, and what the writer's
   * layout memory gives from the kept run, both scaled as pdfkit scales: from a document with what the writer
   * registers for the face (its checked font object), so that the font is the face's own.
   */
  const bothRuns = (value: string): { own: Laid; copy: Laid; run: KeptRun } => {
    const { book, face } = bookOf();
    const run = kept(book, face, value)!;
    expect(run).toBeDefined();
    const open = (): { doc: InstanceType<typeof PDFDocument>; font: { layoutRun(text: string, features?: string[]): Laid; font: { layout: (...args: unknown[]) => Laid } } } => {
      const doc = new PDFDocument();
      doc.registerFont('face', (face._draw ?? face.data) as never);
      doc.font('face');
      return { doc, font: (doc as unknown as { _font: never })._font };
    };
    // pdfkit's own layout: fontkit's, with the values planted as the book's `beforeKeeping` plants them.
    const reference = open();
    const layout = reference.font.font.layout;
    reference.font.font.layout = (...args: unknown[]): Laid => {
      const laid = layout.apply(reference.font.font, args);
      planted[value]?.(laid.positions as never);
      return laid;
    };
    const own = reference.font.layoutRun(value, []);
    // The font object is the face's: the writer's layout below finds it as the book left it.
    reference.font.font.layout = layout;
    // The writer's: the font is pdfkit's, with the memory of the writer, given the face the run was kept for.
    const drawn = open();
    const memory = new LayoutMemory({ runs: book });
    memory.install(drawn.doc as never, undefined, undefined, { face, size: SIZE });
    const copy = drawn.font.layoutRun(value, []);
    memory.clear();
    return { own, copy, run };
  };

  const keys = ['xAdvance', 'yAdvance', 'xOffset', 'yOffset', 'advanceWidth'];
  for (const [name, value] of [['whole numbers', WHOLE], ...floats] as [string, string][]) {
    it(`is the layout pdfkit makes itself, with ${name}`, () => {
      const { own, copy, run } = bothRuns(value);
      expect(copy.glyphs).toHaveLength(own.glyphs.length);
      // The copy has the glyph objects of the kept run, and the code points and ids pdfkit's glyphs have.
      copy.glyphs.forEach((glyph, i) => {
        expect(glyph).toBe(run.glyphs[i]);
        expect(glyph.id).toBe(own.glyphs[i]!.id);
        expect(glyph.codePoints).toEqual(own.glyphs[i]!.codePoints);
      });
      expect(copy.positions).toHaveLength(own.positions.length);
      copy.positions.forEach((position, i) => {
        expect(Object.keys(position)).toEqual(Object.keys(own.positions[i]!));
        for (const key of keys) expect(Object.is(position[key], own.positions[i]![key]), `${key} of glyph ${i}`).toBe(true);
      });
    });
  }
});
