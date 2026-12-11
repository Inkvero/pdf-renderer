// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Arabic joining across a cut inside a word: a word cut into pieces of different style is drawn as the same word
// uncut. Generated words of letters of every joining type, combining marks, zero-width non-joiners and joiners,
// tatweel and lam-alef, cut at random places into pieces that differ only in colour (so all are shaped in one
// font), give every letter the same joining form as the word uncut; and words cut by bold pieces draw the glyphs
// HarfBuzz gives for the whole word. What a piece shaped by itself cannot keep across a cut (counted below, and
// documented): a ligature (lam-alef), kerning between the glyphs on both sides, a contextual alternate whose
// context lies across it, and the order of two marks of one letter that the cut separates.

import { describe, expect, it } from 'vitest';
import { paragraph, text, validateDocument } from '../src/index.ts';
import type { DocumentNode, FontInput } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { random } from './support/generated-text.ts';

const ARABIC = 'Noto Sans Arabic';
const FONTS: FontInput[] = [
  ...basicFixture().fonts,
  { family: ARABIC, weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') },
  { family: ARABIC, weight: 700, style: 'normal', data: loadFont('NotoSansArabic-Bold.ttf') },
];
const book = new FontBook(FONTS, { fallbackFonts: [ARABIC] });

type Part = string | { text: string; bold?: true; color?: string };
type TextItem = Extract<Item, { kind: 'text' }>;

/** The text items of a one-line paragraph, left to right. */
const itemsOf = (parts: Part[]): TextItem[] => {
  const content = parts.map((part) => (typeof part === 'string' ? part : text(part.text, { ...(part.bold ? { weight: 700 as const } : {}), ...(part.color ? { color: part.color } : {}) })));
  const document: DocumentNode = {
    meta: { title: 'Verbindung', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
    page: { width: 2000, height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    style: { font: 'Inter', size: 10 },
    content: [paragraph(content)],
  };
  const doc = validateDocument(document);
  return paginate(doc, createLayoutContext(doc, book)).pages[0]!.items.filter((item): item is TextItem => item.kind === 'text').sort((a, b) => a.x - b.x);
};

/**
 * The joining form of every letter glyph, left to right: `init`, `medi`, `fina` or `isol`, from the glyph names of
 * Noto Sans Arabic (`uni0628.init`, `uni066E.medi.wide`); marks and the dots it draws apart are left out.
 */
const formsOf = (glyphs: { name: string }[]): string =>
  glyphs
    .filter((glyph) => /^uni0[678][0-9A-F]{2}/.test(glyph.name) && !/^uni06(4[B-F]|5[0-9A-F]|70)/.test(glyph.name))
    .map((glyph) => /\.(init|medi|fina)\b/.exec(glyph.name)?.[1] ?? 'isol')
    .join(' ');

/** The glyphs drawn for the items, left to right: id, name and advance (font units). */
const glyphsOf = (items: TextItem[]): { id: number; name: string; advance: number }[] =>
  items.flatMap((item) => {
    const run = book.shape(item.face, item.text, item.features, item.shaping!);
    return run.glyphs.map((glyph, i) => ({ id: glyph.id, name: glyph.name, advance: run.positions[i]!.xAdvance }));
  });

describe('Arabic joining across a cut inside a word', () => {
  // The glyph names HarfBuzz 15.1.0 gives for each whole word in Noto Sans Arabic (the bold face has the same
  // names), shown order; the word is cut by bold pieces as given.
  const bold = (value: string): Part => ({ text: value, bold: true });
  const cases: [string, Part[], string][] = [
    ['a bold kasra after the first letter', ['\u0643', bold('\u0650'), '\u062a\u0627\u0628'], 'dotbelowar|uni066E|uni0627.fina|twodotshorizontalabovear|uni066E.medi.wide|uni0650|uni0643.init'],
    ['a bold kasra between two beh', ['\u0628', bold('\u0650'), '\u0628'], 'dotbelowar|uni066E.fina|uni0650|dotbelowar|uni066E.init'],
    ['a bold hamza above between two beh', ['\u0628', bold('\u0654'), '\u0628'], 'dotbelowar|uni066E.fina|uni0654|dotbelowar|uni066E.init'],
    ['a bold letter inside a word', ['\u0641\u0627', bold('\u0637'), '\u0645\u0629'], 'twodotshorizontalabovear|uni0647.fina|uni0645.medi|uni0637.init|uni0627.fina|dotabovear|uni06A1.init'],
    ['a bold tatweel', ['\u0628', bold('\u0640'), '\u0628'], 'dotbelowar|uni066E.fina|uni0640|dotbelowar|uni066E.init'],
    ['a bold letter between medial letters', ['\u0645\u062d', bold('\u0645'), '\u062f'], 'uni062F.fina|uni0645.medi|uni062D.medi|uni0645.init'],
    ['two bold marks', ['\u0639', bold('\u064e'), '\u0644', bold('\u0650'), '\u064a\u0651'], 'uni0651|twodotshorizontalbelowar|uni0649.fina|uni0650|uni0644.medi|uni064E|uni0639.init'],
    ['a bold end of a word', ['\u0634\u0643', bold('\u0631\u0627')], 'uni0627|uni0631.fina|uni0643.medi|threedotsupabovear|uni0633.init'],
  ];
  it.each(cases)('%s: the glyphs of the whole word', (_, parts, names) => {
    expect(glyphsOf(itemsOf(parts)).map((glyph) => glyph.name).join('|')).toBe(names);
  });

  it('draws generated words cut into pieces of other colours as the same words uncut', () => {
    const DUAL = '\u0628\u062a\u062b\u062c\u062d\u062e\u0633\u0634\u0635\u0636\u0637\u0638\u0639\u063a\u0641\u0642\u0643\u0644\u0645\u0646\u0647\u064a\u0626\u0649';
    const RIGHT = '\u0627\u0623\u0625\u0622\u062f\u0630\u0631\u0632\u0648\u0624\u0629';
    const NONE = '\u0621';
    const MARKS = '\u064e\u064f\u0650\u0651\u0652\u064b\u0654\u0670';
    const OTHER = ['\u200c', '\u200d', '\u0640'];
    const ALEF = /[\u0622\u0623\u0625\u0627]/u;
    const next = random(20_261_211);
    const pick = <T,>(list: readonly T[] | string): T => list[Math.floor(next() * list.length)] as T;
    let compared = 0;
    let lamAlef = 0;
    let identical = 0;
    const failures: string[] = [];
    while (compared < 3_000) {
      // A word: letters of every joining type, marks after letters, now and then a joiner, a non-joiner or tatweel.
      const chars: string[] = [];
      const length = 2 + Math.floor(next() * 7);
      for (let i = 0; i < length; i += 1) {
        const r = next();
        chars.push(r < 0.5 ? pick(DUAL) : r < 0.8 ? pick(RIGHT) : r < 0.85 ? NONE : r < 0.95 && i > 0 ? pick(OTHER) : pick(DUAL));
        if (next() < 0.35) chars.push(pick(MARKS));
        if (next() < 0.08) chars.push(pick(MARKS));
      }
      // Cut at one to three places between characters; the pieces alternate between two colours.
      const cuts = [...new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => 1 + Math.floor(next() * (chars.length - 1))))].sort((a, b) => a - b);
      // A lam and an alef cut apart (with nothing but marks between) cannot form their ligature: documented, left out.
      const acrossLamAlef = cuts.some((cut) => {
        const before = chars.slice(0, cut).filter((ch) => !MARKS.includes(ch)).at(-1);
        const after = chars.slice(cut).find((ch) => !MARKS.includes(ch));
        return before === '\u0644' && after !== undefined && ALEF.test(after);
      });
      if (acrossLamAlef) {
        lamAlef += 1;
        continue;
      }
      const word = chars.join('');
      const parts: Part[] = [];
      let from = 0;
      [...cuts, chars.length].forEach((cut, k) => {
        parts.push({ text: chars.slice(from, cut).join(''), color: k % 2 === 0 ? '#000000' : '#c00000' });
        from = cut;
      });
      const whole = glyphsOf(itemsOf([word]));
      const cut = glyphsOf(itemsOf(parts));
      if (formsOf(cut) !== formsOf(whole) && failures.length < 10) {
        failures.push(`${[...word].map((ch) => ch.codePointAt(0)!.toString(16)).join(' ')} cut at ${cuts.join(',')}: ${cut.map((g) => g.name).join('|')} vs ${whole.map((g) => g.name).join('|')}`);
      }
      const key = (glyphs: { id: number; advance: number }[]): string => glyphs.map((glyph) => `${glyph.id}:${glyph.advance}`).join(' ');
      if (key(cut) === key(whole)) identical += 1;
      compared += 1;
    }
    expect(failures).toEqual([]);
    expect(compared).toBe(3_000);
    // Most cut words are drawn with exactly the glyphs and advances of the word uncut; the others differ only by
    // what a piece shaped by itself cannot keep (see above), never by a joining form.
    expect(identical).toBeGreaterThan(2_700);
    // The set is not empty of what it is for.
    expect(lamAlef).toBeGreaterThan(0);
  }, 300_000);
});
