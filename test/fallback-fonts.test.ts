// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fallback fonts: a character the font of its run lacks is drawn from the first fallback font that has it.
// The test fonts: Inter lacks U+2610, U+2611, U+2660 and U+0627, which DejaVu Sans Mono has; neither has
// U+4E2D. Inter has U+20DD (a combining circle), DejaVu Sans Mono does not; both have U+0301.

import { describe, expect, it } from 'vitest';
import { heading, pageNumber, paragraph, render, RenderError, table, text, validateDocument } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, RenderOptions } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import type { Face } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { paginate } from '../src/layout/paginate.ts';
import { breakLinesTraced } from '../src/text/lines.ts';
import { splitByFace } from '../src/text/faces.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { structureText } from './support/struct.ts';

const inter = basicFixture().fonts;
const MONO = 'DejaVu Sans Mono';
const mono: FontInput = { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') };
const fonts = [...inter, mono];

const BOX = '☐';
const TICKED = '☑';
const SPADE = '♠';
const NOWHERE = '中';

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
    expect(split('Größe: 12 m² → fertig')).toEqual([[I, 'Größe: 12 m² → fertig']]);
    expect(split('')).toEqual([]);
  });

  it('gives each character the first face that has it, neighbours together', () => {
    expect(split(`${BOX} offen ${TICKED}${SPADE} erledigt`)).toEqual([
      [M, BOX],
      [I, ' offen '],
      [M, TICKED + SPADE],
      [I, ' erledigt'],
    ]);
  });

  it('keeps a character no face has in the face of the run', () => {
    expect(split(`a${NOWHERE}${BOX}`)).toEqual([[I, `a${NOWHERE}`], [M, BOX]]);
    expect(split(`${BOX}${NOWHERE}`)).toEqual([[M, BOX], [I, NOWHERE]]);
    // Outside the basic plane too.
    expect(split(`${BOX}\u{1f600}a`)).toEqual([[M, BOX], [I, '\u{1f600}a']]);
  });

  it('takes no character of a right-to-left script from a fallback face', () => {
    // DejaVu Sans Mono has U+0627 (Arabic alef); the shaper would draw a piece with it from right to left.
    expect(book.has(book.face(MONO, 400, false), 0x627)).toBe(true);
    expect(split(`${BOX}\u0627${BOX}`)).toEqual([[M, BOX], [I, '\u0627'], [M, BOX]]);
    expect(split('a\u05d0\ufb1d\u{1e900}b')).toEqual([[I, 'a\u05d0\ufb1d\u{1e900}b']]);
  });

  it('takes no right-to-left mark from a fallback face either, though the character before it is drawn there', () => {
    // U+0615 and U+064B are Arabic marks DejaVu Sans Mono has: kept with the box, the piece would be shaped
    // from right to left.
    expect(book.has(book.face(MONO, 400, false), 0x615)).toBe(true);
    expect(/\p{M}/u.test('\u0615')).toBe(true);
    expect(split(`${BOX}\u0615\u064b${BOX}`)).toEqual([[M, BOX], [I, '\u0615\u064b'], [M, BOX]]);
    expect(split(`${BOX}\u05b0`)).toEqual([[M, BOX], [I, '\u05b0']]);
  });

  it('takes no direction mark or other ignorable character from a fallback face', () => {
    // Even after a character drawn there, and CGJ (U+034F) though it is a mark.
    for (const ch of ['\u200e', '\u200f', '\u202b', '\u202e', '\u2067', '\ufeff', '\u034f', '\u061c', '\u180e']) {
      const got = split(`${BOX}${ch}${BOX}`);
      expect(got.filter(([, piece]) => piece.includes(ch)).map(([key]) => key), ch.codePointAt(0)!.toString(16)).toEqual([I]);
    }
  });

  it('stops at the limit of pieces before it makes the next one', () => {
    const fail = (): Error => new Error('too many');
    const limit = { left: 3, fail };
    expect(splitByFace(book, face, `a${BOX}a`, undefined, limit)).toHaveLength(3);
    expect(limit.left).toBe(0);
    expect(() => splitByFace(book, face, `a${BOX}`.repeat(50_000), undefined, { left: 3, fail })).toThrow('too many');
    // Text in one face is one piece whatever its length.
    expect(splitByFace(book, face, 'a'.repeat(50_000), undefined, { left: 1, fail })).toHaveLength(1);
  });

  it('keeps a mark with the character before it when that face has the mark', () => {
    // Both faces have U+0301: it stays with the box, though Inter comes first in the chain.
    expect(split(`${BOX}́a`)).toEqual([[M, `${BOX}́`], [I, 'a']]);
    // DejaVu has no U+20DD: the first face that has it.
    expect(split(`${BOX}⃝a`)).toEqual([[M, BOX], [I, '⃝a']]);
    expect(split('á')).toEqual([[I, 'á']]);
  });

  it('keeps invisible characters and newlines with the character before them', () => {
    expect(split(`${BOX}­${BOX}​\n${BOX}`)).toEqual([[M, `${BOX}­${BOX}​\n${BOX}`]]);
    expect(split(`­${BOX}`)).toEqual([[I, '­'], [M, BOX]]);
  });

  it('calls the checkpoint for every character', () => {
    let calls = 0;
    splitByFace(book, face, `ab${BOX}\u{1f600}`, () => {
      calls += 1;
    });
    expect(calls).toBe(4);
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
    const content = [heading(1, ['Übergabe']), paragraph(['Zählerstand: 12 m² → fertig', text(' fett', { weight: 700 })]), table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[paragraph(['a']), paragraph(['b'])]] })];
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

  it('refuses a right-to-left character the font of the text lacks, though a fallback font has it', async () => {
    const error = await errorOf(() => render(documentOf([paragraph([`${BOX} \u0627`])]), { fonts, fallbackFonts: [MONO] }));
    expect(error.code).toBe('MISSING_GLYPH');
    expect(error.details).toEqual({ char: 'U+0627', font: 'Inter-400-normal' });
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

  it('reads through the tag tree as the source text', async (ctx) => {
    const source = `${BOX} Heizung geprüft ${TICKED} Zähler ${SPADE}${SPADE} abgelesen und alles in Ordnung befunden ${BOX}`;
    const { pdf } = await render(documentOf([paragraph([source], { hyphenate: true })]), { fonts, fallbackFonts: [MONO] });
    const read = await structureText(pdf);
    if (read === null) return ctx.skip();
    expect(read.blocks.map((block) => block.text.replace(/­/g, ''))).toEqual([source]);
  });

  it('renders the same bytes twice', async () => {
    const content = [paragraph([`${BOX} a ${TICKED} b`]), table({ columns: [{ fr: 1 }], rows: [[paragraph([`${SPADE} c`])]] })];
    const a = await render(documentOf(content), { fonts, fallbackFonts: [MONO] });
    const b = await render(documentOf(content), { fonts, fallbackFonts: [MONO] });
    expect(b.sha256).toBe(a.sha256);
  });
});

describe('a hyphen added at a line break', () => {
  /** A font book whose DejaVu faces have no hyphen, as symbol fonts do not. */
  class NoHyphen extends FontBook {
    override has(face: Face, codePoint: number): boolean {
      return !(face.key.startsWith(MONO) && codePoint === 0x2d) && super.has(face, codePoint);
    }
  }
  const boxes = `${BOX.repeat(6)}­${BOX.repeat(6)}`;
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

  it('is no break when the face of the run has no hyphen: the word is cut at the edge instead', () => {
    const book = new NoHyphen(fonts, { fallbackFonts: [MONO] });
    const got = trace(book, boxes, 50);
    expect(got.texts.join('')).toBe(BOX.repeat(12));
    expect(got.texts.every((line) => !line.includes('-'))).toBe(true);
    expect(got.ends.every((end) => end !== 'hyphen')).toBe(true);
  });

  it('still breaks at a soft hyphen in the text before a fallback run', () => {
    const book = new NoHyphen(fonts, { fallbackFonts: [MONO] });
    const got = trace(book, `Zähler­stand${BOX}`, 40);
    expect(got.texts[0]).toBe('Zähler-');
  });
});
