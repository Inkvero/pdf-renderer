// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every Arabic letter takes the joining form HarfBuzz gives it, and no letter or mark is lost, for the words of two
// fixtures written from `hb-shape` alone: test/fixtures/arabic-shapes-hb.txt.gz (6,000 Arabic words, see
// arabic-shapes.test.ts) and test/fixtures/rtl-forms-hb.txt.gz (5,056 words of Arabic and Hebrew with a wider
// alphabet, and characters that draw nothing at the start, inside and at the end of words; written by
// scripts/make-arabic-forms-fixture.mjs). Each word is laid out as a paragraph of its own, as the last word after a
// space and as the first word before one, in Regular and Bold, through the layout; its text reads back as typed and
// is drawn as it was measured.

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { paragraph, render, text, validateDocument } from '../src/index.ts';
import type { DocumentNode, FontInput } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { PdfkitWriter } from '../src/writer-pdfkit.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { structureText } from './support/struct.ts';

const noto = (family: string, weight: 400 | 700, file: string): FontInput => ({ family, weight, style: 'normal', data: loadFont(file) });
const FONTS: FontInput[] = [
  ...basicFixture().fonts,
  noto('Noto Sans Arabic', 400, 'NotoSansArabic-Regular.ttf'),
  noto('Noto Sans Arabic', 700, 'NotoSansArabic-Bold.ttf'),
  noto('Noto Sans Hebrew', 400, 'NotoSansHebrew-Regular.ttf'),
  noto('Noto Sans Hebrew', 700, 'NotoSansHebrew-Bold.ttf'),
];
const FALLBACK = ['Noto Sans Arabic', 'Noto Sans Hebrew'];
const book = new FontBook(FONTS, { fallbackFonts: FALLBACK });
const META = { title: 'Formen', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' };
type TextItem = Extract<Item, { kind: 'text' }>;
type Weight = 'R' | 'B';
interface Expected { forms: string; letters: number; marks: number }

const read = (name: string): string[] =>
  gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))
    .toString()
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'));
const fromCodePoints = (hex: string): string => String.fromCodePoint(...hex.split(' ').map((h) => Number.parseInt(h, 16)));

/** Joining forms and counts from glyphs in the order drawn (`name[@x,y]+advance`), as the fixture script makes them. */
const summary = (glyphs: { name: string; advance: number }[]): Expected => {
  const inText = [...glyphs].reverse();
  const letters = inText.filter((glyph) => glyph.advance !== 0);
  const forms = letters.map((glyph) => ({ init: 'i', medi: 'm', fina: 'f' })[/\.(init|medi|fina)\b/.exec(glyph.name)?.[1] ?? ''] ?? 'n').join('');
  const marks = inText.filter((glyph) => glyph.advance === 0).reduce((n, glyph) => n + (/^uni(0[5-6][0-9A-F]{2}){2}$/.test(glyph.name) ? 2 : 1), 0);
  return { forms, letters: letters.length, marks };
};
const parse = (glyphs: string): { name: string; advance: number }[] =>
  glyphs.split('|').map((glyph) => { const m = /^(.*?)(?:@-?\d+,-?\d+)?\+(-?\d+)$/.exec(glyph)!; return { name: m[1]!, advance: Number(m[2]) }; });
const fromSummary = (value: string): Expected => {
  const [forms, letters, marks] = value.split(',') as [string, string, string];
  return { forms, letters: Number(letters), marks: Number(marks) };
};

interface Word { set: string; text: string; expected: Record<Weight, Expected> }
const words: Word[] = [
  ...read('arabic-shapes-hb.txt.gz')
    .filter((line) => line.startsWith('W;'))
    .map((line) => {
      const [, points, , regular, bold] = line.split(';') as [string, string, string, string, string];
      return { set: 'arabic-shapes', text: fromCodePoints(points), expected: { R: summary(parse(regular)), B: summary(parse(bold === '=' ? regular : bold)) } };
    }),
  ...read('rtl-forms-hb.txt.gz').map((line) => {
    const [kind, points, regular, bold] = line.split(';') as [string, string, string, string];
    return { set: kind === 'A' ? 'rtl-forms Arabic' : 'rtl-forms Hebrew', text: fromCodePoints(points), expected: { R: fromSummary(regular), B: fromSummary(bold === '=' ? regular : bold) } };
  }),
];

const documentOf = (paragraphs: string[], weight: Weight): DocumentNode => ({
  meta: META,
  page: { width: 4000, height: 14_400, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
  style: { font: 'Inter', size: 10, ...(weight === 'B' ? { weight: 700 as const } : {}) },
  content: paragraphs.map((value) => paragraph([text(value)])),
});
const layOut = (paragraphs: string[], weight: Weight): LaidOut => {
  const doc = validateDocument(documentOf(paragraphs, weight));
  return paginate(doc, createLayoutContext(doc, book));
};

/**
 * What the layout draws for the word of a paragraph, in the order drawn: every piece but the Latin words and spaces
 * around it (a mark typed after an empty isolate pair at the word's end is a piece of its own, apart from its
 * letter), without the space glyphs.
 */
const drawnGlyphs = (items: TextItem[]): { name: string; advance: number }[] =>
  items
    .filter((item) => item.shaping !== undefined && !/[A-Za-z]/.test(item.text) && item.text.trim() !== '')
    .sort((a, b) => a.x - b.x)
    .flatMap((item) => {
      const run = book.shape(item.face, item.text, item.features, item.shaping!);
      return run.glyphs.map((glyph, i) => ({ name: glyph.name, advance: run.positions[i]!.xAdvance }));
    })
    .filter((glyph) => glyph.name !== 'space');

describe('Hebrew and Arabic letters against HarfBuzz', () => {
  it('gives every letter the joining form HarfBuzz gives it and draws every letter and mark, alone, last and first', () => {
    expect(words.length).toBeGreaterThan(11_000);
    const differ: string[] = [];
    // Each word as a paragraph of its own, after a Latin word and a space, and before a space and a Latin word.
    const contexts: [string, (word: string) => string][] = [['alone', (w) => w], ['last', (w) => `Kunde: ${w}`], ['first', (w) => `${w} Wien`]];
    for (const weight of ['R', 'B'] as const) {
      for (const [context, place] of contexts) {
        for (const word of words) {
          const items = layOut([place(word.text)], weight).pages.flatMap((page) => page.items.filter((item): item is TextItem => item.kind === 'text'));
          const got = summary(drawnGlyphs(items));
          const want = word.expected[weight];
          if (got.forms !== want.forms || got.letters !== want.letters || got.marks !== want.marks) {
            differ.push(`${word.set} ${weight} ${context} [${[...word.text].map((ch) => ch.codePointAt(0)!.toString(16)).join(' ')}]: ${JSON.stringify(got)} HarfBuzz ${JSON.stringify(want)}`);
          }
        }
      }
    }
    expect(differ).toEqual([]);
  }, 600_000);

  it('draws each word as it was measured and reads it back as typed', { timeout: 1_320_000 }, async ({ skip }) => {
    const second = words.filter((word) => word.set !== 'arabic-shapes');
    for (let at = 0; at < second.length; at += 500) {
      const chunk = second.slice(at, at + 500).map((word) => word.text);
      // Measure equals draw: the glyphs the writer draws for each shaped item are the shaped ones, as wide as measured.
      const laidOut = layOut(chunk, 'R');
      const drawn: { text: string; glyphs: number[]; width: number }[] = [];
      await new PdfkitWriter({ observe: (value, glyphs, width) => drawn.push({ text: value, glyphs, width }) }).write(laidOut, { ...META, producer: 'test' });
      const shaped = laidOut.pages.flatMap((page) => page.items.filter((item): item is TextItem => item.kind === 'text' && item.shaping !== undefined));
      expect(drawn).toHaveLength(shaped.length);
      shaped.forEach((item, i) => {
        expect(drawn[i]!.glyphs).toEqual(book.shape(item.face, item.text, item.features, item.shaping!).glyphs.map((glyph) => glyph.id));
        expect(drawn[i]!.width).toBeCloseTo(book.measure(item.face, item.text, item.size, item.features, item.shaping), 9);
      });
      // Read back through the structure tree.
      const result = await render(documentOf(chunk, 'R'), { fonts: FONTS, fallbackFonts: FALLBACK });
      const structure = await structureText(result.pdf);
      if (structure === null) return skip();
      // As in any paragraph, a soft hyphen, zero-width space or word joiner at its very end is not read back.
      expect(structure.blocks.map((block) => block.text)).toEqual(chunk.map((word) => word.replace(/[\u00ad\u200b\u2060]+$/u, '')));
    }
  });
});
