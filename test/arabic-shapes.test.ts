// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Arabic words are drawn with the glyphs HarfBuzz draws for them, but for the known differences on this set. The
// expected glyphs, names and positions, are in test/fixtures/arabic-shapes-hb.txt.gz, written by
// scripts/make-arabic-shapes-fixture.mjs from `hb-shape` alone, for 6,000 generated words in Noto Sans Arabic
// Regular and Bold and 1,000 two-word phrases with the style changing at the space between them. This test needs no
// HarfBuzz. It pins what is drawn for this set; the joining forms of every letter, on this set and a wider one, are
// tested in rtl-forms.test.ts.

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { paragraph, render, text, validateDocument } from '../src/index.ts';
import type { DocumentNode, FontInput, Inline } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { PdfkitWriter } from '../src/writer-pdfkit.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { structureText } from './support/struct.ts';

const ARABIC = 'Noto Sans Arabic';
const FONTS: FontInput[] = [
  ...basicFixture().fonts,
  { family: ARABIC, weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') },
  { family: ARABIC, weight: 700, style: 'normal', data: loadFont('NotoSansArabic-Bold.ttf') },
];
const book = new FontBook(FONTS, { fallbackFonts: [ARABIC] });
const META = { title: 'Formen', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' };
type TextItem = Extract<Item, { kind: 'text' }>;
type Weight = 'R' | 'B';

const lines = gunzipSync(readFileSync(new URL('./fixtures/arabic-shapes-hb.txt.gz', import.meta.url)))
  .toString()
  .split('\n')
  .filter((line) => line !== '' && !line.startsWith('#'));
const words = lines
  .filter((line) => line.startsWith('W;'))
  .map((line) => {
    const [, points, font, regular, bold] = line.split(';') as [string, string, string, string, string];
    return { hex: points, text: String.fromCodePoint(...points.split(' ').map((hex) => Number.parseInt(hex, 16))), font: font === 'I' ? 'Inter' : ARABIC, glyphs: { R: regular, B: bold === '=' ? regular : bold } };
  });
type Word = (typeof words)[number];
const phrases = lines
  .filter((line) => line.startsWith('P;'))
  .map((line) => {
    const [, first, second, styles] = line.split(';') as [string, string, string, string];
    return { first: words[Number(first)]!, second: words[Number(second)]!, styles: styles.split(' ') as [Weight, Weight] };
  });

/** The glyph names of a fixture entry, without positions. */
const namesOf = (glyphs: string): string => glyphs.split('|').map((glyph) => glyph.replace(/[@+].*$/, '')).join('|');

/**
 * The known differences on this set: the words drawn with other glyphs than HarfBuzz draws, each with what is drawn
 * instead (the classes are described in docs/document-tree.md). Both hold a character that is not drawn but which the
 * font's lookups see in this renderer and do not in HarfBuzz, which passes over such characters when it matches a
 * lookup. The joining forms are HarfBuzz's in both.
 */
const LISTED: Record<string, { why: string; drawn: string }> = {
  // An empty isolate pair before a final heh. The pair stops joining, so the shaper is given a zero-width
  // non-joiner there; Noto Sans Arabic draws a heh after a letter in a round form (`uni06D5`) by a contextual
  // lookup whose context the non-joiner interrupts, so the heh keeps its looped standalone form (`uni0647`).
  // Both are forms of the same letter.
  '622 654 630 62e 644 670 650 64c 62f 633 670 655 2067 2069 647': {
    why: 'an empty isolate pair before a heh',
    drawn: 'uni0647|uni0670|uni0655|uni0633|uni062F.fina|uni0670|uni0650|uni064C|uni0644.medi|dotabovear|uni062D.init|dotabovear|uni062F|uni0654|uni0653|uni0627.short',
  },
  // A word joiner between shadda and kasratan. HarfBuzz draws the two marks as one ligature (`uni0651064D`); the
  // stand-in for the word joiner keeps the ligature lookup from matching, so both marks are drawn, one by one.
  '671 64b 2060 651 2060 64d 64d 636 653 649 644 631 649 64b': {
    why: 'a word joiner between shadda and kasratan',
    drawn: 'uni064B|uni0649|uni0631.fina|uni0644.medi|uni066E.medi|uni0653|dotabovear|uni0635.init|uni064D|uni064D|uni0651|uni064B|waslaar|uni0627.short',
  },
};
/**
 * Words with a zero-width non-joiner or joiner, or an empty isolate pair (given to the shaper as a non-joiner): a
 * mark typed right after one is not attached by the font's anchors, and kerning across them is not applied (both
 * documented). Their glyph positions are not compared; their glyph names are.
 */
const inClass = (word: Word): boolean => /(^| )(200c|200d|206[6-9])( |$)/.test(word.hex);

const style = (weight: Weight) => (weight === 'B' ? { weight: 700 as const } : {});

/** A paragraph laid out: its text items left to right, and what the writer drew for each shaped one. */
const layOut = async (content: Inline[], font: string, write = false): Promise<{ items: TextItem[]; drawn: { text: string; glyphs: number[]; width: number }[] }> => {
  const document: DocumentNode = { meta: META, page: { width: 4000, height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } }, style: { font, size: 10 }, content: [paragraph(content)] };
  const doc = validateDocument(document);
  const laidOut = paginate(doc, createLayoutContext(doc, book));
  const items = laidOut.pages[0]!.items.filter((item): item is TextItem => item.kind === 'text').sort((a, b) => a.x - b.x);
  const drawn: { text: string; glyphs: number[]; width: number }[] = [];
  if (write) await new PdfkitWriter({ observe: (value, glyphs, width) => drawn.push({ text: value, glyphs, width }) }).write(laidOut, { ...META, producer: 'test' });
  return { items, drawn };
};

/** The glyphs of the items as the fixture writes them: name, offset when not zero, advance. */
const glyphsOf = (items: TextItem[]): string =>
  items
    .flatMap((item) => {
      const run = book.shape(item.face, item.text, item.features, item.shaping ?? { direction: 'ltr', level: 0 });
      return run.glyphs.map((glyph, i) => {
        const { xOffset, yOffset, xAdvance } = run.positions[i]!;
        return `${glyph.name}${xOffset !== 0 || yOffset !== 0 ? `@${xOffset},${yOffset}` : ''}+${xAdvance}`;
      });
    })
    .join('|');

describe('Arabic words against HarfBuzz', () => {
  it('draws every word with the glyph names HarfBuzz draws, in Regular and Bold, but for the known differences', async () => {
    expect(words).toHaveLength(6_000);
    const differ: string[] = [];
    for (const word of words) {
      for (const weight of ['R', 'B'] as const) {
        const got = namesOf(glyphsOf((await layOut([text(word.text, style(weight))], word.font)).items));
        const want = LISTED[word.hex]?.drawn ?? namesOf(word.glyphs[weight]);
        if (got !== want) differ.push(`${weight} [${word.hex}]: ${got} | HarfBuzz ${namesOf(word.glyphs[weight])}`);
      }
    }
    expect(differ).toEqual([]);
  }, 600_000);

  it('places the glyphs where HarfBuzz does, to the font unit, on every word without a joiner, non-joiner or isolate pair', async () => {
    // The tolerance is none: positions are whole font units in both.
    const differ: string[] = [];
    let compared = 0;
    for (const word of words) {
      if (inClass(word) || LISTED[word.hex]) continue;
      for (const weight of ['R', 'B'] as const) {
        compared += 1;
        const got = glyphsOf((await layOut([text(word.text, style(weight))], word.font)).items);
        if (got !== word.glyphs[weight]) differ.push(`${weight} [${word.hex}]: ${got} | HarfBuzz ${word.glyphs[weight]}`);
      }
    }
    expect(differ).toEqual([]);
    expect(compared).toBeGreaterThan(2 * 5_300);
  }, 600_000);

  it('keeps the glyphs of each word where the style changes at the space between two words', async () => {
    expect(phrases).toHaveLength(1_000);
    const differ: string[] = [];
    for (const { first, second, styles } of phrases) {
      const got = namesOf(glyphsOf((await layOut([text(first.text, style(styles[0])), text(` ${second.text}`, style(styles[1]))], 'Inter')).items));
      const names = (word: Word, weight: Weight): string => LISTED[word.hex]?.drawn ?? namesOf(word.glyphs[weight]);
      // Right to left: the second word on the left, then the space.
      const want = `${names(second, styles[1])}|space|${names(first, styles[0])}`;
      if (got !== want) differ.push(`${styles.join(' ')} [${first.hex}] [${second.hex}]: ${got} | ${want}`);
    }
    expect(differ).toEqual([]);
  }, 600_000);

  it('drops no letter or mark, draws what it measured and reads back as typed, for the listed words and the class', async ({ skip }) => {
    const checked = words.filter((word) => LISTED[word.hex] || inClass(word));
    expect(checked.length).toBeGreaterThan(500);
    for (const word of checked) {
      for (const weight of ['R', 'B'] as const) {
        const { items, drawn } = await layOut([text(word.text, style(weight))], word.font, true);
        // Measure equals draw: the glyphs the writer drew are the shaped ones, exactly as wide as measured.
        for (const item of items.filter((one) => one.shaping)) {
          const run = book.shape(item.face, item.text, item.features, item.shaping!);
          const seen = drawn.find((one) => one.text === item.text)!;
          expect(seen.glyphs).toEqual(run.glyphs.map((glyph) => glyph.id));
          expect(seen.width).toBeCloseTo(book.measure(item.face, item.text, item.size, item.features, item.shaping), 9);
        }
        // No letter dropped (the glyphs with an advance), and no mark (a ligature of marks counts as its marks).
        const got = glyphsOf(items).split('|');
        const want = word.glyphs[weight].split('|');
        const letters = (glyphs: string[]): number => glyphs.filter((glyph) => !glyph.endsWith('+0')).length;
        const marks = (glyphs: string[]): number => glyphs.filter((glyph) => glyph.endsWith('+0')).reduce((n, glyph) => n + (/^uni(06[0-9A-F]{2}){2}[@+]/.test(glyph) ? 2 : 1), 0);
        expect(letters(got), word.hex).toBe(letters(want));
        expect(marks(got), word.hex).toBe(marks(want));
      }
    }
    // Read back as typed through the structure tree.
    for (let at = 0; at < checked.length; at += 400) {
      const chunk = checked.slice(at, at + 400);
      const result = await render({ meta: META, page: { width: 595, height: 842, margins: { top: 40, right: 40, bottom: 40, left: 40 } }, style: { font: 'Inter', size: 10 }, content: chunk.map((word, i) => paragraph([text(word.text, style(i % 2 === 0 ? 'R' : 'B'))])) }, { fonts: FONTS, fallbackFonts: [ARABIC] });
      const read = await structureText(result.pdf);
      if (read === null) return skip();
      expect(read.blocks.map((block) => block.text)).toEqual(chunk.map((word) => word.text));
    }
  }, 600_000);
});
