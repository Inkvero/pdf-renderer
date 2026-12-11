// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A Hebrew or Arabic word is drawn in one style: generated paragraphs cut at random places into inlines of two
// colours are refused exactly when a cut lies strictly inside a word, at the inline that starts there, and are
// otherwise drawn with the Hebrew and Arabic glyphs of the same paragraph in one colour.

import { describe, expect, it } from 'vitest';
import { paragraph, RenderError, text, validateDocument } from '../src/index.ts';
import type { DocumentNode, FontInput, Inline } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { random } from './support/generated-text.ts';

const FONTS: FontInput[] = [
  ...basicFixture().fonts,
  { family: 'Noto Sans Arabic', weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') },
  { family: 'Noto Sans Hebrew', weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
];
const book = new FontBook(FONTS, { fallbackFonts: ['Noto Sans Arabic', 'Noto Sans Hebrew'] });
type TextItem = Extract<Item, { kind: 'text' }>;

// What a word is made of, written out here rather than taken from the renderer.
// Each paragraph is of one script, its letters with their own marks (a font has the marks of its script).
const SCRIPTS = [
  { letters: [...'\u0628\u062a\u062c\u062d\u0633\u0639\u0641\u0642\u0643\u0644\u0645\u0646\u0647\u064a\u0621\u0627\u0623\u062f\u0631\u0648\u0629\u067e\u06a9\u06cc\u0640'], marks: [...'\u064b\u064e\u064f\u0650\u0651\u0652\u0654\u0670'] },
  { letters: [...'\u05d0\u05d1\u05d2\u05d3\u05d4\u05d5\u05d9\u05db\u05dc\u05de\u05e0\u05e9\u05ea'], marks: [...'\u05b0\u05b4\u05b8\u05bc\u05c1'] },
];
const LETTERS = SCRIPTS.flatMap((script) => script.letters);
const MARKS = SCRIPTS.flatMap((script) => script.marks);
const FORMATS = ['\u200c', '\u200d', '\u200e', '\u200f', '\u061c', '\u200b', '\u00ad', '\u2060'];
const SEPARATORS = [' ', '1', '(', ')', 'a', '\u2067\u2069', ':'];
const inWord = (ch: string): boolean => LETTERS.includes(ch) || MARKS.includes(ch) || FORMATS.includes(ch);

const layOut = (content: Inline[]): TextItem[] => {
  const document: DocumentNode = {
    meta: { title: 'W\u00f6rter', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
    page: { width: 4000, height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    style: { font: 'Inter', size: 10 },
    content: [paragraph(content)],
  };
  const doc = validateDocument(document);
  return paginate(doc, createLayoutContext(doc, book)).pages[0]!.items.filter((item): item is TextItem => item.kind === 'text').sort((a, b) => a.x - b.x);
};
/**
 * The glyphs of the Hebrew and Arabic letters and marks, by name (`uni05..` to `uni08..`, and the Arabic dots and
 * signs Noto names `…ar`). A cut between punctuation or digits may change a contextual form there, as anywhere.
 */
const glyphNames = (items: TextItem[]): string =>
  items
    .filter((item) => item.shaping?.script !== undefined)
    .flatMap((item) => book.shape(item.face, item.text, item.features, item.shaping!).glyphs.map((glyph) => glyph.name))
    .filter((name) => /^uni0[5-8]|ar(\.|$)/.test(name))
    .join('|');

describe('a change of style inside a Hebrew or Arabic word', () => {
  it('refuses generated paragraphs exactly where a cut lies inside a word, and draws their words as in one style', () => {
    const next = random(20_261_211);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    let refused = 0;
    let drawn = 0;
    for (let n = 0; n < 2_000; n += 1) {
      const script = pick(SCRIPTS);
      const chars: string[] = [];
      const length = 4 + Math.floor(next() * 11);
      for (let i = 0; i < length; i += 1) {
        const r = next();
        // A mark follows a letter or a mark, as in written text.
        const afterLetter = i > 0 && (LETTERS.includes(chars.at(-1)!) || MARKS.includes(chars.at(-1)!));
        chars.push(...(r < 0.5 ? pick(script.letters) : r < 0.65 ? pick(afterLetter ? script.marks : script.letters) : r < 0.75 ? pick(FORMATS) : pick(SEPARATORS)));
      }
      chars.push(pick(script.letters));
      const cuts = [...new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => 1 + Math.floor(next() * (chars.length - 1))))].sort((a, b) => a - b);
      const content: Inline[] = [];
      [0, ...cuts].forEach((from, k) => content.push(text(chars.slice(from, cuts[k] ?? chars.length).join(''), { color: k % 2 === 0 ? '#000000' : '#c00000' })));
      // The expected inline: the first cut inside a word (a longest run of word characters) that holds a letter.
      let expected: number | undefined;
      let start = 0;
      for (let i = 0; i <= chars.length && expected === undefined; i += 1) {
        if (i < chars.length && inWord(chars[i]!)) continue;
        if (chars.slice(start, i).some((ch) => LETTERS.includes(ch))) {
          const inside = cuts.findIndex((cut) => cut > start && cut < i);
          if (inside !== -1) expected = inside + 1;
        }
        start = i + 1;
      }
      let error: unknown;
      let items: TextItem[] = [];
      try {
        items = layOut(content);
      } catch (caught) {
        error = caught;
      }
      const name = [...chars.join('')].map((ch) => ch.codePointAt(0)!.toString(16)).join(' ');
      if (expected === undefined) {
        expect(error, `${name} cut at ${cuts.join(', ')}`).toBeUndefined();
        expect(glyphNames(items), name).toBe(glyphNames(layOut([text(chars.join(''), { color: '#000000' })])));
        drawn += 1;
      } else {
        expect(error, name).toBeInstanceOf(RenderError);
        expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
        expect((error as RenderError).details, name).toEqual({ path: `content[0].content[${expected}]` });
        refused += 1;
      }
    }
    // Both outcomes are well represented.
    expect(refused).toBeGreaterThan(500);
    expect(drawn).toBeGreaterThan(300);
  }, 300_000);
});
