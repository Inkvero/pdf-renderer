// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fallback fonts: a character the font of its run lacks is drawn from the first fallback font that has it.
// The test fonts: Inter lacks U+2610, U+2611, U+2660 and U+0627, which DejaVu Sans Mono has; neither has
// U+4E2D. Inter has U+20DD (a combining circle), DejaVu Sans Mono does not; both have U+0301.

import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { describe, expect, it, vi } from 'vitest';
import { heading, pageNumber, paragraph, render, RenderError, table, text, validateDocument } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, RenderOptions } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import type { Face } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { paginate } from '../src/layout/paginate.ts';
import { breakLinesTraced } from '../src/text/lines.ts';
import { fallbackMaySupply, splitByFace } from '../src/text/faces.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { structureText } from './support/struct.ts';
import { withLevels } from './support/bidi-double.ts';

const inter = basicFixture().fonts;
const MONO = 'DejaVu Sans Mono';
const mono: FontInput = { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') };
const fonts = [...inter, mono];

/** The fonts read directly, for expectations that do not come from the font book. */
const monoFont = fontkit.create(loadFont('DejaVuSansMono.ttf')) as Font;
const interFont = fontkit.create(loadFont('Inter-Regular.ttf')) as Font;
/** Every character up to U+1FFFF that DejaVu Sans Mono has and Inter lacks. */
const monoOnly = (): string[] => {
  const chars: string[] = [];
  for (let codePoint = 0x20; codePoint <= 0x1ffff; codePoint += 1) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    if (monoFont.glyphForCodePoint(codePoint).id !== 0 && interFont.glyphForCodePoint(codePoint).id === 0) chars.push(String.fromCodePoint(codePoint));
  }
  return chars;
};
const SCRIPTS = ['Common', 'Inherited', 'Latin', 'Greek', 'Cyrillic', 'Arabic', 'Hebrew', 'Lao', 'Thai', 'Armenian', 'Georgian', 'Canadian_Aboriginal', 'Braille', 'Nko', 'Tifinagh', 'Lisu'];
/** The script of a character, from the Unicode data of the runtime; `Other` for one not in the list. */
const scriptOf = (ch: string): string => SCRIPTS.find((script) => new RegExp(`\\p{Script=${script}}`, 'u').test(ch)) ?? 'Other';

const BOX = '\u2610';
const TICKED = '\u2611';
const SPADE = '\u2660';
const NOWHERE = '\u4e2d';
const NBSP = '\u00a0';

const PAGE = { width: 595.28, height: 841.89, margins: { top: 56, right: 56, bottom: 56, left: 56 } };

const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: 'Fallback', author: 'Test', lang: 'de-AT', creationDate: '2026-01-01' },
  page: PAGE,
  style: { font: 'Inter', size: 10 },
  content,
});

const errorOf = async (run: () => Promise<unknown>): Promise<RenderError> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** The text items of a laid-out document as `[face key, text]`. */
const pieces = (content: Block[], fallbackFonts?: string[]): [string, string][] => {
  const doc = validateDocument(documentOf(content));
  const book = new FontBook(fonts, fallbackFonts ? { fallbackFonts } : {});
  const laidOut = paginate(doc, createLayoutContext(doc, book));
  return laidOut.pages.flatMap((page) =>
    page.items.flatMap((item): [string, string][] => (item.kind === 'text' ? [[item.face.key, item.text]] : [])),
  );
};

describe('the fallbackFonts option', () => {
  const refused = async (fallbackFonts: unknown, path: string, use: FontInput[] = fonts): Promise<void> => {
    const error = await errorOf(() => render(documentOf([paragraph(['a'])]), { fonts: use, fallbackFonts } as RenderOptions));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toMatchObject({ path });
  };

  it('takes a list of registered families', async () => {
    const result = await render(documentOf([paragraph(['a'])]), { fonts, fallbackFonts: [MONO] });
    expect(result.pageCount).toBe(1);
    await render(documentOf([paragraph(['a'])]), { fonts, fallbackFonts: [] });
  });

  it('refuses what is not a list of strings', async () => {
    await refused(MONO, 'options.fallbackFonts');
    await refused({ 0: MONO, length: 1 }, 'options.fallbackFonts');
    await refused([1], 'options.fallbackFonts[0]');
    await refused([MONO, null], 'options.fallbackFonts[1]');
    // A hole is not a string either.
    // oxlint-disable-next-line no-sparse-arrays
    await refused([, MONO], 'options.fallbackFonts[0]');
  });

  it('refuses more than 8 families before reading any', async () => {
    const many = Array.from({ length: 9 }, (_, i) => `F${i}`);
    await refused(many, 'options.fallbackFonts');
    const eight: FontInput[] = Array.from({ length: 8 }, (_, i) => ({ ...mono, family: `F${i}` }));
    await render(documentOf([paragraph(['a'])]), { fonts: [...inter, ...eight], fallbackFonts: eight.map((f) => f.family) });
  });

  it('refuses a family named twice, one that is not registered and one without a regular face', async () => {
    await refused([MONO, MONO], 'options.fallbackFonts[1]');
    await refused(['Nowhere'], 'options.fallbackFonts[0]');
    const boldOnly: FontInput = { ...mono, family: 'Bold only', weight: 700 };
    await refused(['Bold only'], 'options.fallbackFonts[0]', [...inter, boldOnly]);
  });

  it('refuses a fallback family with a face that has no space', () => {
    class NoSpace extends FontBook {
      override has(face: Face, codePoint: number): boolean {
        return !(face.key.startsWith(MONO) && codePoint === 0x20) && super.has(face, codePoint);
      }
    }
    try {
      new NoSpace(fonts, { fallbackFonts: [MONO] });
      throw new Error('expected a RenderError');
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
      expect((error as RenderError).details).toMatchObject({ path: 'options.fallbackFonts[0]' });
    }
  });
});

describe('the chain of a face', () => {
  const twoWeights: FontInput[] = [...fonts, { ...mono, weight: 700 }];
  const book = new FontBook(twoWeights, { fallbackFonts: [MONO, 'Inter'] });

  it('is the face alone without fallback fonts', () => {
    const plain = new FontBook(fonts);
    const face = plain.face('Inter', 400, false);
    expect(plain.chain(face)).toEqual([face]);
  });

  it('takes the face of the same weight and style, else the regular face, and no face twice', () => {
    const keys = (family: string, weight: 400 | 600 | 700, italic: boolean): string[] =>
      book.chain(book.face(family, weight, italic)).map((face) => face.key);
    expect(keys('Inter', 400, false)).toEqual(['Inter-400-normal', `${MONO}-400-normal`]);
    expect(keys('Inter', 700, false)).toEqual(['Inter-700-normal', `${MONO}-700-normal`]);
    // No semibold and no italic DejaVu: its regular face. Inter itself is in the chain once.
    expect(keys('Inter', 600, false)).toEqual(['Inter-600-normal', `${MONO}-400-normal`]);
    expect(keys('Inter', 400, true)).toEqual(['Inter-400-italic', `${MONO}-400-normal`]);
    expect(keys(MONO, 400, false)).toEqual([`${MONO}-400-normal`, 'Inter-400-normal']);
  });

  it('says whether a face has a character', () => {
    expect(book.has(book.face('Inter', 400, false), 0x2610)).toBe(false);
    expect(book.has(book.face(MONO, 400, false), 0x2610)).toBe(true);
  });
});

describe('splitByFace', () => {
  const book = new FontBook(fonts, { fallbackFonts: [MONO] });
  const face = book.face('Inter', 400, false);
  const split = (value: string): [string, string][] => splitByFace(book, face, value).map((piece) => [piece.face.key, piece.text]);
  const I = 'Inter-400-normal';
  const M = `${MONO}-400-normal`;

  it('leaves text the face has in one piece', () => {
    expect(split('Größe: 12 m\u00b2 \u2192 fertig')).toEqual([[I, 'Größe: 12 m\u00b2 \u2192 fertig']]);
    expect(split('')).toEqual([]);
  });

  it('gives each character the first face that has it, neighbours together', () => {
    expect(split(`${BOX}offen${TICKED}${SPADE}erledigt`)).toEqual([
      [M, BOX],
      [I, 'offen'],
      [M, TICKED + SPADE],
      [I, 'erledigt'],
    ]);
  });

  it('draws a space in the face of the run, whatever stands beside it: symbols separated by spaces are a row of pieces', () => {
    expect(split(`${BOX} ${TICKED} ${SPADE}`)).toEqual([[M, BOX], [I, ' '], [M, TICKED], [I, ' '], [M, SPADE]]);
    expect(split(`${BOX} offen ${TICKED}${SPADE} erledigt`)).toEqual([
      [M, BOX],
      [I, ' offen '],
      [M, `${TICKED}${SPADE}`],
      [I, ' erledigt'],
    ]);
    expect(split(` ${BOX} a`)).toEqual([[I, ' '], [M, BOX], [I, ' a']]);
    expect(split(`${BOX}${NBSP}${BOX}`)).toEqual([[M, BOX], [I, NBSP], [M, BOX]]);
  });

  it('keeps a character no face has in the face of the run', () => {
    // U+1F600 belongs to no script and neither font has it.
    expect(split(`a\u{1f600}${BOX}`)).toEqual([[I, 'a\u{1f600}'], [M, BOX]]);
    expect(split(`${BOX}\u{1f600}a`)).toEqual([[M, BOX], [I, '\u{1f600}a']]);
  });

  /** The error of a text with a character outside the list that the face of the text lacks. */
  const missing = (value: string): unknown => {
    try {
      split(value);
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      return { code: (error as RenderError).code, ...(error as RenderError).details };
    }
    return 'no error';
  };

  it('refuses a character outside the listed scripts that the font of the text lacks, whatever the fallback fonts have', () => {
    // DejaVu Sans Mono has U+0627 (Arabic alef), U+0615 and U+064B (Arabic marks) and U+0E81 (Lao).
    for (const codePoint of [0x627, 0x615, 0x64b, 0xe81]) expect(book.has(book.face(MONO, 400, false), codePoint)).toBe(true);
    const error = (char: string): unknown => ({ code: 'MISSING_GLYPH', char, font: 'Inter-400-normal' });
    expect(missing(`${BOX}\u0627${BOX}`)).toEqual(error('U+0627'));
    expect(missing(`${BOX}\u0615\u064b`)).toEqual(error('U+0615'));
    expect(missing('x\u0e81\u0ec8\u0eb3y')).toEqual(error('U+0E81'));
    expect(missing(`a\u4e2d${BOX}`)).toEqual(error('U+4E2D'));
    // Direction marks and other ignorable characters, and variation selectors.
    for (const ch of ['\u200e', '\u200f', '\u202b', '\u202e', '\u2067', '\u061c', '\ufe0f']) {
      expect(missing(`${BOX}${ch}${BOX}`), ch.codePointAt(0)!.toString(16)).toEqual(error(`U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`));
    }
  });

  it('leaves a text whole when its font has the ignorable character in it', () => {
    // Inter has a glyph for U+FEFF: the text gets no fallback, and the box is then missing in Inter.
    expect(book.has(face, 0xfeff)).toBe(true);
    expect(split(`${BOX}\ufeff${BOX}`)).toEqual([[I, `${BOX}\ufeff${BOX}`]]);
  });

  it('does not cut a text that holds a character outside the listed scripts, though its font has it', () => {
    // The text in DejaVu Sans Mono, Inter as the fallback: U+01C6 is in Inter only. A piece that began
    // with the Arabic word would be laid out from right to left, the English after it included.
    const other = new FontBook(fonts, { fallbackFonts: ['Inter'] });
    const monoFace = other.face(MONO, 400, false);
    const cut = (value: string): [string, string][] => splitByFace(other, monoFace, value).map((piece) => [piece.face.key, piece.text]);
    expect(other.has(monoFace, 0x1c6)).toBe(false);
    expect(cut('Done \u01c6 and more.')).toEqual([[M, 'Done '], [I, '\u01c6'], [M, ' and more.']]);
    const arabic = 'Done \u01c6 \u0628\u0627\u0628 is the Arabic word for door.';
    expect(cut(arabic)).toEqual([[M, arabic]]);
    const lao = 'Status: \u01c6 \u0e9a\u0eb3 means nothing here.';
    expect(cut(lao)).toEqual([[M, lao]]);
    // A mark from the fallback font would cut it as well: U+20DD is in Inter only.
    const marked = 'x\u20dd \u0628\u0627\u0628 is a word.';
    expect(cut(marked)).toEqual([[M, marked]]);
    // Each text by itself: another text of the same paragraph is cut as before.
    expect(cut('\u01c6')).toEqual([[I, '\u01c6']]);
  });

  it('cuts only texts made of the listed scripts, for every character the fallback font has', () => {
    const listed = new Set(['Common', 'Inherited', 'Latin', 'Greek', 'Cyrillic']);
    const supplied = new Map<string, number>();
    const refused = new Map<string, number>();
    for (const ch of monoOnly()) {
      if (/[\n\u00ad\u200b-\u200d\u2060]/.test(ch)) continue;
      const script = scriptOf(ch);
      const name = `U+${ch.codePointAt(0)!.toString(16)} ${script}`;
      const got = missing(`a${ch}b`);
      const tally = got === 'no error' ? supplied : refused;
      tally.set(script, (tally.get(script) ?? 0) + 1);
      if (got === 'no error') {
        expect(listed.has(script), name).toBe(true);
        expect(split(`a${ch}b`).some(([key, piece]) => key === M && piece.includes(ch)), name).toBe(true);
      } else expect(got, name).toMatchObject({ code: 'MISSING_GLYPH', font: 'Inter-400-normal' });
    }
    // The fallback font is used for the listed scripts and for nothing else it has.
    expect([...supplied.keys()].sort()).toEqual(['Common', 'Cyrillic', 'Greek', 'Inherited', 'Latin']);
    expect(refused.has('Lao')).toBe(true);
    expect(refused.has('Arabic')).toBe(true);
    for (const script of refused.keys()) {
      // Refused though listed: the characters of right-to-left blocks and the ignorable ones.
      if (listed.has(script)) expect(['Common', 'Inherited']).toContain(script);
    }
  });

  it('stops at the limit of cuts before it makes the next piece', () => {
    const fail = (): Error => new Error('too many');
    // Two cuts make three pieces.
    const limit = { left: 2, fail };
    expect(splitByFace(book, face, `a${BOX}a`, undefined, limit)).toHaveLength(3);
    expect(limit.left).toBe(0);
    expect(() => splitByFace(book, face, `a${BOX}`.repeat(50_000), undefined, { left: 3, fail })).toThrow('too many');
    // Text in one face is one piece whatever its length, and counts nothing.
    const none = { left: 0, fail };
    expect(splitByFace(book, face, 'a'.repeat(50_000), undefined, none)).toHaveLength(1);
    expect(splitByFace(book, face, BOX.repeat(50_000), undefined, none)).toHaveLength(1);
    expect(none.left).toBe(0);
  });

  it('keeps a mark with the character before it when that face has the mark', () => {
    // Both faces have U+0301: it stays with the box, though Inter comes first in the chain.
    expect(split(`${BOX}\u0301a`)).toEqual([[M, `${BOX}\u0301`], [I, 'a']]);
    // DejaVu has no U+20DD: the first face that has it.
    expect(split(`${BOX}\u20dda`)).toEqual([[M, BOX], [I, '\u20dda']]);
    expect(split('a\u0301')).toEqual([[I, 'a\u0301']]);
  });

  it('keeps invisible characters and newlines with the character before them', () => {
    expect(split(`${BOX}\u00ad${BOX}\u200b\n${BOX}`)).toEqual([[M, `${BOX}\u00ad${BOX}\u200b\n${BOX}`]]);
    expect(split(`\u00ad${BOX}`)).toEqual([[I, '\u00ad'], [M, BOX]]);
  });

  it('calls the checkpoint for every character of both passes', () => {
    let calls = 0;
    splitByFace(book, face, `ab${BOX}\u{1f600}`, () => {
      calls += 1;
    });
    expect(calls).toBe(8);
  });
});

describe('layout with fallback fonts', () => {
  const I = 'Inter-400-normal';
  const M = `${MONO}-400-normal`;

  it('draws each piece in its face, on one line, one after the other', () => {
    expect(pieces([paragraph([`${BOX} offen ${TICKED} erledigt`])], [MONO])).toEqual([
      [M, BOX],
      [I, ' offen '],
      [M, TICKED],
      [I, ' erledigt'],
    ]);
    // A row of symbols separated by spaces is an item for each symbol and each space: the spaces are the font's own.
    expect(pieces([paragraph([`${BOX} ${TICKED} ${BOX} ${TICKED}`])], [MONO])).toEqual([[M, BOX], [I, ' '], [M, TICKED], [I, ' '], [M, BOX], [I, ' '], [M, TICKED]]);
  });

  it('follows the weight of each run', () => {
    const bold: FontInput[] = [...fonts, { ...mono, weight: 700 }];
    const doc = validateDocument(documentOf([paragraph([text(`fett ${BOX}`, { weight: 700 }), ` ${BOX}`])]));
    const book = new FontBook(bold, { fallbackFonts: [MONO] });
    const keys = paginate(doc, createLayoutContext(doc, book)).pages[0]!.items.flatMap((item) => (item.kind === 'text' ? [item.face.key] : []));
    expect(keys).toEqual(['Inter-700-normal', `${MONO}-700-normal`, I, M]);
  });

  it('never cuts a page number, and draws its digits in the face of the run', () => {
    const got = pieces([paragraph([`${BOX} Seite `, pageNumber()])], [MONO]);
    expect(got.map(([key]) => key)).toEqual([M, I, I]);
  });

  it('changes nothing without the option, and nothing with it when no character needs a fallback', async () => {
    const content = [heading(1, ['Übergabe']), paragraph(['Zählerstand: 12 m\u00b2 \u2192 fertig', text(' fett', { weight: 700 })]), table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[paragraph(['a']), paragraph(['b'])]] })];
    const plain = await render(documentOf(content), { fonts: inter });
    const registered = await render(documentOf(content), { fonts });
    const withOption = await render(documentOf(content), { fonts, fallbackFonts: [MONO] });
    expect(registered.sha256).toBe(plain.sha256);
    expect(withOption.sha256).toBe(plain.sha256);
  });

  it('refuses a character no font has, naming the font of the run', async () => {
    const without = await errorOf(() => render(documentOf([paragraph([`a ${BOX}`])]), { fonts }));
    expect(without.code).toBe('MISSING_GLYPH');
    expect(without.details).toEqual({ char: 'U+2610', font: 'Inter-400-normal' });
    const error = await errorOf(() => render(documentOf([paragraph([`${BOX} ${NOWHERE}`])]), { fonts, fallbackFonts: [MONO] }));
    expect(error.code).toBe('MISSING_GLYPH');
    expect(error.details).toEqual({ char: 'U+4E2D', font: 'Inter-400-normal' });
  });

  it('draws a right-to-left character the font of the text lacks from a fallback font, shaped right to left', async () => {
    const restore = withLevels();
    try {
      const content = [paragraph([`${BOX} \u0627`])];
      await render(documentOf(content), { fonts, fallbackFonts: [MONO] });
      const doc = validateDocument(documentOf(content));
      const items = paginate(doc, createLayoutContext(doc, new FontBook(fonts, { fallbackFonts: [MONO] }))).pages[0]!.items;
      const alef = items.find((item) => item.kind === 'text' && item.text === '\u0627');
      expect(alef).toMatchObject({ face: { key: `${MONO}-400-normal` }, shaping: { script: 'arab', direction: 'rtl', level: 1 } });
      // Without the option the first character the font of the text lacks is named, as before (0.5.0 names U+2610).
      const error = await errorOf(() => render(documentOf(content), { fonts }));
      expect(error.details).toEqual({ char: 'U+2610', font: 'Inter-400-normal' });
    } finally {
      restore();
    }
  });

  it('cuts a text with a script of its own for a fallback character, each piece shaped in its own direction', async () => {
    const restore = withLevels();
    try {
      // In 0.5.0 this document failed for U+01C6 with the option too: cut for the fallback font, its English
      // would have been laid out right to left. Every piece now has its direction, so it is cut.
      const content = [paragraph(['Done \u01c6 \u0628\u0627\u0628 is the Arabic word for door.'], { font: MONO })];
      const without = await errorOf(() => render(documentOf(content), { fonts }));
      expect(without.code).toBe('MISSING_GLYPH');
      expect(without.details).toEqual({ char: 'U+01C6', font: `${MONO}-400-normal` });
      const doc = validateDocument(documentOf(content));
      const items = paginate(doc, createLayoutContext(doc, new FontBook(fonts, { fallbackFonts: ['Inter'] }))).pages[0]!.items;
      const runs = items.flatMap((item) => (item.kind === 'text' ? [[item.face.key, item.text, item.shaping?.direction]] : []));
      expect(runs).toEqual([
        [`${MONO}-400-normal`, 'Done ', 'ltr'],
        ['Inter-400-normal', '\u01c6 ', 'ltr'],
        [`${MONO}-400-normal`, '\u0628\u0627\u0628', 'rtl'],
        [`${MONO}-400-normal`, ' is the Arabic word for door.', 'ltr'],
      ]);
      await render(documentOf(content), { fonts, fallbackFonts: ['Inter'] });
      // Without the character that needs the fallback, both render the same bytes.
      const plain = [paragraph(['Done \u0628\u0627\u0628 is the Arabic word for door.'], { font: MONO })];
      expect((await render(documentOf(plain), { fonts, fallbackFonts: ['Inter'] })).sha256).toBe((await render(documentOf(plain), { fonts })).sha256);
    } finally {
      restore();
    }
  });

  it('counts no cut where nothing falls back: the same bytes at any number of texts', async () => {
    const texts = ['a', ...Array.from({ length: 600 }, () => '\u00ad'), 'b'];
    const limits = { maxItems: 500 };
    const plain = await render(documentOf([paragraph(texts)]), { fonts, limits });
    expect((await render(documentOf([paragraph(texts)]), { fonts, fallbackFonts: [MONO], limits })).sha256).toBe(plain.sha256);
  });

  it('refuses a paragraph cut into more pieces than maxItems before it is laid out', async () => {
    const many = `a${BOX}`.repeat(300);
    const error = await errorOf(() => render(documentOf([paragraph([many])]), { fonts, fallbackFonts: [MONO], limits: { maxItems: 500 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxItems', value: 500 });
    // Two texts of one paragraph share the bound; the same text without fallback fonts is not cut at all.
    const split = await errorOf(() => render(documentOf([paragraph([`a${BOX}`.repeat(150), text(`a${BOX}`.repeat(150), { weight: 700 })])]), { fonts, fallbackFonts: [MONO], limits: { maxItems: 500 } }));
    expect(split.details).toEqual({ limit: 'maxItems', value: 500 });
    await render(documentOf([paragraph(['ab'.repeat(300)])]), { fonts, fallbackFonts: [MONO], limits: { maxItems: 500 } });
    await render(documentOf([paragraph([`a${BOX}`.repeat(100)])]), { fonts, fallbackFonts: [MONO], limits: { maxItems: 500 } });
  });

  it('reads every character the fallback font supplies back as itself', async (ctx) => {
    // Each supplied character between Latin letters, 24 to a paragraph: read through the tag tree, the
    // text is the source text (compared in NFC: a base and its mark may be read as one character).
    const chars = monoOnly().filter((ch) => fallbackMaySupply(ch) && !/\p{M}/u.test(ch) && !/\s/u.test(ch));
    expect(chars.length).toBeGreaterThan(500);
    const sources: string[] = [];
    for (let i = 0; i < chars.length; i += 24) sources.push(chars.slice(i, i + 24).map((ch) => `a${ch}b`).join(' '));
    const { pdf } = await render(documentOf(sources.map((source) => paragraph([source]))), { fonts, fallbackFonts: [MONO], limits: { maxPages: 200 } });
    const read = await structureText(pdf);
    if (read === null) return ctx.skip();
    const got = read.blocks.map((block) => block.text.normalize('NFC'));
    const want = sources.map((source) => source.normalize('NFC'));
    const wrong = want.flatMap((source, i) => (got[i] === source ? [] : [`${source} read as ${got[i]}`]));
    expect(wrong).toEqual([]);
  }, 120_000);

  it('refuses a character of a script with its own shaping, though a fallback font has it', async () => {
    const error = await errorOf(() => render(documentOf([paragraph(['x\u0e81\u0ec8\u0eb3y'])]), { fonts, fallbackFonts: [MONO] }));
    expect(error.code).toBe('MISSING_GLYPH');
    expect(error.details).toEqual({ char: 'U+0E81', font: 'Inter-400-normal' });
  });

  it('reads through the tag tree as the source text', async (ctx) => {
    const source = `${BOX} Heizung geprüft ${TICKED} Zähler ${SPADE}${SPADE} abgelesen und alles in Ordnung befunden ${BOX}`;
    const { pdf } = await render(documentOf([paragraph([source], { hyphenate: true })]), { fonts, fallbackFonts: [MONO] });
    const read = await structureText(pdf);
    if (read === null) return ctx.skip();
    expect(read.blocks.map((block) => block.text.replace(/\u00ad/g, ''))).toEqual([source]);
  });

  it('renders the same bytes twice', async () => {
    const content = [paragraph([`${BOX} a ${TICKED} b`]), table({ columns: [{ fr: 1 }], rows: [[paragraph([`${SPADE} c`])]] })];
    const a = await render(documentOf(content), { fonts, fallbackFonts: [MONO] });
    const b = await render(documentOf(content), { fonts, fallbackFonts: [MONO] });
    expect(b.sha256).toBe(a.sha256);
  });
});

describe('a symbol followed by a variation selector', () => {
  const I = 'Inter-400-normal';
  const M = `${MONO}-400-normal`;
  const SELECTORS = /[\ufe0e\ufe0f]/g;
  /** The three symbols as pasted text often has them, each with its selector. */
  const PASTED = ['\u2611\ufe0f', '\u26a0\ufe0f', '\u2714\ufe0e'];

  it('renders each symbol with its selector, reads back without the selector and is drawn as without it', async (ctx) => {
    for (const symbol of PASTED) {
      const source = `${symbol} Zählerstand geprüft`;
      const { pdf } = await render(documentOf([paragraph([source])]), { fonts, fallbackFonts: [MONO] });
      expect(pieces([paragraph([source])], [MONO]), symbol).toEqual(pieces([paragraph([source.replace(SELECTORS, '')])], [MONO]));
      const read = await structureText(pdf);
      if (read === null) return ctx.skip();
      expect(read.blocks.map((block) => block.text)).toEqual([source.replace(SELECTORS, '')]);
    }
    // U+2611 and U+2714 come from the fallback font, U+26A0 from Inter.
    expect(pieces([paragraph([PASTED.join(' ')])], [MONO])).toEqual([[M, '\u2611'], [I, ' \u26a0 '], [M, '\u2714']]);
  });

  it('fails on the symbol, not on the selector, when no font has the symbol', async () => {
    // Inter alone has no U+2611.
    const error = await errorOf(() => render(documentOf([paragraph(['\u2611\ufe0f erledigt'])]), { fonts }));
    expect(error.code).toBe('MISSING_GLYPH');
    expect(error.details).toEqual({ char: 'U+2611', font: 'Inter-400-normal' });
  });

  it('renders a selector with Inter alone, read back without it', async (ctx) => {
    const { pdf } = await render(documentOf([paragraph(['a\ufe0fb']), paragraph(['\u26a0\ufe0f Achtung \u26a0\ufe0e'])]), { fonts: inter });
    const read = await structureText(pdf);
    if (read === null) return ctx.skip();
    expect(read.blocks.map((block) => block.text)).toEqual(['ab', '\u26a0 Achtung \u26a0']);
  });

  it('draws the same as without the selectors wherever they stand', () => {
    const sources = [
      `\ufe0f${BOX} offen \ufe0e${TICKED}\ufe0f erledigt`,
      `${BOX} \ufe0foffen\n\ufe0f${TICKED}\ufe0f\ufe0f`,
      `Zähler\u00ad\ufe0fstand ${SPADE}\u0301\ufe0e`,
      '\ufe0f',
    ];
    for (const source of sources) {
      const content = [paragraph([source, text(` ${TICKED}\ufe0f fett`, { weight: 700 })])];
      const plain = [paragraph([source.replace(SELECTORS, ''), text(` ${TICKED} fett`, { weight: 700 })])];
      expect(pieces(content, [MONO]), JSON.stringify(source)).toEqual(pieces(plain, [MONO]));
    }
  });

  it('still refuses a character whose only glyph would be a colour emoji, by name', async () => {
    for (const value of ['\u{1f600}', '\u{1f600}\ufe0f', `${TICKED}\ufe0f \u{1f600}\ufe0f`, `\ufe0f\u{1f600}`]) {
      for (const options of [{ fonts, fallbackFonts: [MONO] }, { fonts }]) {
        const error = await errorOf(() => render(documentOf([paragraph([value])]), options));
        expect(error.code, JSON.stringify(value)).toBe('MISSING_GLYPH');
        // Without the fallback font, U+2611 is the first character Inter lacks.
        const char = options.fallbackFonts || !value.includes(TICKED) ? 'U+1F600' : 'U+2611';
        expect(error.details, JSON.stringify(value)).toEqual({ char, font: 'Inter-400-normal' });
      }
    }
  });

  it('changes no byte of a text without a selector (pinned from 0.4.0)', async () => {
    const content = [
      heading(1, ['Prüfliste \u2611 \u26a0 \u2714']),
      paragraph(['\u2610 offen \u2611 erledigt \u26a0 Achtung \u2714 fertig']),
      paragraph(['Be\u00adtriebs\u200bkosten Zähler\u200dstand Wort\u2060bindung und \u200c ohne Bindung ', text('\u2714 fett', { weight: 700 })], { hyphenate: true }),
    ];
    // The bytes 0.4.0 wrote, but for the spaces beside the symbols, which are drawn in the font of the text.
    expect(pinnedHash((await render(documentOf(content), { fonts, fallbackFonts: [MONO] })).pdf)).toBe('5be5e631a68a834bf77e186d4140e6be1a2db852c17e3d015b38b76f96495c3e');
    const plain = [paragraph(['Be\u00adtriebs\u200bkosten Zähler\u200dstand Wort\u2060bindung \u26a0 Achtung'])];
    expect(pinnedHash((await render(documentOf(plain), { fonts: inter })).pdf)).toBe('415df68ce918b87cf91282d7ab7372d1f2515229e96d9b4df3875612c9139ba6');
  });

  it('writes the three symbols with their selectors as valid PDF/A', async () => {
    const { pdf } = await render(documentOf([paragraph([PASTED.join(' erledigt ')]), heading(2, [PASTED.join('')])]), { fonts, fallbackFonts: [MONO] });
    await checkPdf(pdf);
  }, 120_000);
});

describe('a hyphen added at a line break', () => {
  /** A font book whose DejaVu faces have no hyphen, as symbol fonts do not. */
  class NoHyphen extends FontBook {
    override has(face: Face, codePoint: number): boolean {
      return !(face.key.startsWith(MONO) && codePoint === 0x2d) && super.has(face, codePoint);
    }
  }
  const boxes = `${BOX.repeat(6)}\u00ad${BOX.repeat(6)}`;
  const trace = (book: FontBook, value: string, width: number): { texts: string[]; ends: (string | undefined)[] } => {
    const face = book.face('Inter', 400, false);
    const runs = splitByFace(book, face, value).map((piece) => ({ ...piece, size: 10, color: '#000000', features: [], lang: 'de' }));
    const { lines } = breakLinesTraced(runs, width, { align: 'left', lineHeight: { em: 1.4 }, hyphenate: true, book, fallback: { face, size: 10 } });
    return { texts: lines.map((line) => line.runs.map((run) => run.text).join('')), ends: lines.map((line) => line.end) };
  };

  it('is shown after a soft hyphen when the face of the run has a hyphen', () => {
    const book = new FontBook(fonts, { fallbackFonts: [MONO] });
    // Six boxes of 6.02 pt each and a hyphen fit in 50 pt; twelve do not.
    expect(trace(book, boxes, 50)).toEqual({ texts: [`${BOX.repeat(6)}-`, BOX.repeat(6)], ends: ['hyphen', undefined] });
  });

  it('is not shown when the face of the run has no hyphen: the soft hyphen is still a break', () => {
    const book = new NoHyphen(fonts, { fallbackFonts: [MONO] });
    expect(trace(book, boxes, 50)).toEqual({ texts: [BOX.repeat(6), BOX.repeat(6)], ends: [undefined, undefined] });
    // Hyphenation offers no point after such a character either, and nothing is drawn in '-'.
    const mixed = trace(book, `${BOX}Wohnungseigentum${BOX}\u00ad${BOX}verwaltung`, 45);
    expect(mixed.texts.join('').replace(/-/g, '')).toBe(`${BOX}Wohnungseigentum${BOX}${BOX}verwaltung`);
    for (const line of mixed.texts) if (line.endsWith('-')) expect(line.at(-2)).not.toBe(BOX);
  });

  it('breaks a run of 20,000 soft hyphens after such a character in work that grows with its length', () => {
    // Counted, not timed: the checkpoints of the line breaking (one per character of each pass over the text, and
    // per break and per fit tried) and the characters looked at one by one to find where the visible text ends.
    const work = (count: number): number => {
      const book = new NoHyphen(fonts, { fallbackFonts: [MONO] });
      const face = book.face('Inter', 400, false);
      let steps = 0;
      const visibleText = book.visibleText.bind(book);
      vi.spyOn(book, 'visibleText').mockImplementation((text: string) => {
        steps += 1;
        return visibleText(text);
      });
      const runs = splitByFace(book, face, `${BOX}${'\u00ad'.repeat(count)}end`).map((piece) => ({ ...piece, size: 10, color: '#000000', features: [], lang: 'de' }));
      const { lines } = breakLinesTraced(runs, 50, {
        align: 'left', lineHeight: { em: 1.4 }, hyphenate: true, book, fallback: { face, size: 10 }, checkpoint: () => void (steps += 1),
      });
      expect(lines.map((line) => line.runs.map((run) => run.text).join('')).join('')).toBe(`${BOX}end`);
      return steps;
    };
    const small = work(5_000);
    const large = work(20_000);
    console.info(`soft hyphens after a box: ${small} steps for 5,000, ${large} for 20,000`);
    expect(small).toBeGreaterThan(5_000);
    // Four times the text: four times the work, give or take the fixed part. A walk back over the soft hyphens from
    // each of them would be sixteen times.
    expect(large).toBeLessThanOrEqual(4.2 * small);
  });

  it('still breaks at a soft hyphen in the text before a fallback run', () => {
    const book = new NoHyphen(fonts, { fallbackFonts: [MONO] });
    const got = trace(book, `Zähler\u00adstand${BOX}`, 40);
    expect(got.texts[0]).toBe('Zähler-');
  });
});

describe('a space next to a character drawn in a fallback font', () => {
  const book = new FontBook(fonts, { fallbackFonts: [MONO] });
  const face = book.face('Inter', 400, false);
  const monoFace = book.face(MONO, 400, false);
  const spaceWidth = book.measure(face, ' ', 10);
  const widthOf = (value: string): number => {
    const runs = splitByFace(book, face, value).map((piece) => ({ ...piece, size: 10, color: '#000000', features: [], lang: 'de' }));
    const { lines } = breakLinesTraced(runs, 10_000, { align: 'left', lineHeight: { em: 1.4 }, hyphenate: false, book, fallback: { face, size: 10 } });
    expect(lines).toHaveLength(1);
    return lines[0]!.width;
  };
  const cases: [string, string][] = [
    ['a X b', `a ${BOX} b`],
    ['aX b', `a${BOX} b`],
    ['a Xb', `a ${BOX}b`],
    ['a X Y b', `a ${BOX} ${TICKED} b`],
    ['X X', `${BOX} ${BOX}`],
    ['X Y Z', `${BOX} ${TICKED} ${SPADE}`],
    ['X b', `${BOX} b`],
    ['a X', `a ${BOX}`],
  ];

  it('is the width of the characters and of the spaces of the body font, to 0.01 pt', () => {
    expect(spaceWidth).not.toBeCloseTo(book.measure(monoFace, ' ', 10), 1);
    const wrong: string[] = [];
    for (const [name, source] of cases) {
      let want = 0;
      for (const ch of source) want += ch === ' ' ? spaceWidth : book.measure(book.has(face, ch.codePointAt(0) as number) ? face : monoFace, ch, 10);
      const got = widthOf(source);
      if (Math.abs(got - want) >= 0.01) wrong.push(`${name}: ${got.toFixed(2)} pt, not ${want.toFixed(2)} pt`);
    }
    expect(wrong).toEqual([]);
  });

  it('takes the body face, whatever stands beside it', () => {
    expect(splitByFace(book, face, `a ${BOX} b`).map((p) => [p.face.key, p.text])).toEqual([[face.key, 'a '], [monoFace.key, BOX], [face.key, ' b']]);
    expect(splitByFace(book, face, `${BOX} ${BOX}`).map((p) => [p.face.key, p.text])).toEqual([[monoFace.key, BOX], [face.key, ' '], [monoFace.key, BOX]]);
    expect(splitByFace(book, face, `${BOX}${NBSP}${TICKED}`).map((p) => p.text)).toEqual([BOX, NBSP, TICKED]);
  });

  it('is read back as exactly one space', async (ctx) => {
    const source = `a ${BOX} b ${BOX} ${TICKED} c${BOX} d ${BOX}e`;
    const { pdf } = await render(documentOf([paragraph([source])]), { fonts, fallbackFonts: [MONO] });
    const read = await structureText(pdf);
    if (read === null) return ctx.skip();
    expect(read.blocks.map((block) => block.text)).toEqual([source]);
  });
});
