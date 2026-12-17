// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The entries of `features` that reach the shaper: those the font of the text has. Any other entry changes nothing,
// in bytes or in errors, and a font's layout tables are read only where text is shaped.

import { readFileSync } from 'node:fs';
import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import { createTextChecker, heading, pageCount, pageNumber, paragraph, render, RenderError, table, text } from '../src/index.ts';
import type { Block, DocumentNode, RenderOptions } from '../src/index.ts';
import { createLayoutContext, layoutBlocks, naturalWidth } from '../src/layout/blocks.ts';
import { createTokenReserve } from '../src/layout/page-tokens.ts';
import { APPLE_TAGS, featuresOf, tagsOf } from '../src/text/features.ts';
import { loadFont } from './support/fixtures.ts';
import { morxTable, withTable } from './support/font-tables.ts';

const INTER = loadFont('Inter-Regular.ttf');
const face = (family: string, data: Uint8Array): FontInput => ({ family, weight: 400, style: 'normal', data });
const FONTS = [
  face('Inter', INTER),
  face('Mono', loadFont('DejaVuSansMono.ttf')),
  face('Hebrew', loadFont('NotoSansHebrew-Regular.ttf')),
  face('Arabic', loadFont('NotoSansArabic-Regular.ttf')),
];
const OPTIONS: RenderOptions = { fonts: FONTS, fallbackFonts: ['Mono', 'Hebrew', 'Arabic'] };

const open = (data: Uint8Array): Font => fontkit.create(data) as Font;
const nothing = (): void => {};

/** Entries none of the test fonts has: an unknown tag, names every object answers to, other lengths and cases. */
const ABSENT = ['zzzz', 'constructor', '__proto__', 'toString', '', 'TNUM', 'tnum ', 'zzzz'];

const documentOf = (content: Block[], extra: Partial<DocumentNode> = {}): DocumentNode => ({
  meta: { title: 'Timetable', author: 'Example Museum', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 300, height: 400, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content,
  ...extra,
});

const bytes = async (document: DocumentNode, options: RenderOptions = OPTIONS): Promise<Buffer> => Buffer.from((await render(document, options)).pdf);

/** The error a call ends with, as plain data. */
const failure = async (call: () => unknown): Promise<{ code: string; message: string; details: unknown }> => {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const { code, message, details } = error as RenderError;
    return { code, message, details };
  }
  throw new Error('expected an error');
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the features a font has', () => {
  const has = new Set(['tnum', 'zero', 'ss01']);

  it('keeps the entries the font has, each once, in their order', () => {
    expect(featuresOf(['zero', 'zzzz', 'tnum', 'zero', 'ss01', 'tnum'], has, nothing)).toEqual(['zero', 'tnum', 'ss01']);
    expect(featuresOf([], has, nothing)).toEqual([]);
    expect(featuresOf(ABSENT, has, nothing)).toEqual([]);
  });

  it('leaves the list it is given as it is', () => {
    const given = Object.freeze(['tnum', 'zzzz', 'tnum']);
    expect(featuresOf(given, has, nothing)).toEqual(['tnum']);
    expect(given).toEqual(['tnum', 'zzzz', 'tnum']);
  });

  it('calls the checkpoint it is given', () => {
    const checkpoint = vi.fn<() => void>();
    featuresOf(['tnum', 'zzzz', 'tnum'], has, checkpoint);
    expect(checkpoint).toHaveBeenCalledTimes(3);
  });

  it('reads the tags of the GSUB and the GPOS table, for every script', () => {
    const inter = tagsOf(open(INTER));
    for (const tag of ['tnum', 'zero', 'frac', 'calt', 'kern']) expect(inter.has(tag), tag).toBe(true);
    for (const entry of ABSENT) expect(inter.has(entry), entry).toBe(false);
    const arabic = tagsOf(open(FONTS[3]!.data));
    for (const tag of ['init', 'medi', 'fina', 'mark']) expect(arabic.has(tag), tag).toBe(true);
    for (const { data } of FONTS) {
      const font = open(data);
      const listed = [...(font.GSUB?.featureList ?? []), ...(font.GPOS?.featureList ?? [])].map(({ tag }) => tag);
      expect(listed.length).toBeGreaterThan(0);
      expect([...tagsOf(font)].sort()).toEqual([...new Set(listed)].sort());
    }
  });

  it('finds every tag the shaper finds, in each script', () => {
    for (const { data } of FONTS) {
      const font = open(data) as Font & { getAvailableFeatures(script?: string): string[] };
      const tags = tagsOf(font);
      for (const script of ['latn', 'grek', 'cyrl', 'hebr', 'arab', 'DFLT']) {
        // fontkit adds `kern` for a font with a `kern` table, which no entry turns on.
        for (const tag of font.getAvailableFeatures(script)) if (tag !== 'kern') expect(tags.has(tag), `${script} ${tag}`).toBe(true);
      }
    }
  });

  it('leaves none out that the font has', () => {
    const book = new FontBook(FONTS);
    for (const { family, data } of FONTS) {
      const font = open(data);
      const tags = [...tagsOf(font)];
      const inFace = book.face(family, 400, false);
      expect(book.ownFeatures(inFace, [...tags, ...ABSENT])).toEqual(tags);
      for (const tag of tags) {
        const direct = font.layout('Hall 10/20', [tag]).positions.reduce((sum, { xAdvance }) => sum + xAdvance, 0);
        expect(book.measure(inFace, 'Hall 10/20', font.unitsPerEm, ['zzzz', tag]), `${family} ${tag}`).toBeCloseTo(direct, 6);
      }
    }
  });

  it('gives the same list for a face again, and another face its own', () => {
    const checkpoint = vi.fn<() => void>();
    const book = new FontBook(FONTS, { checkpoint });
    checkpoint.mockClear();
    const features = ['tnum', 'zzzz'];
    const inter = book.face('Inter', 400, false);
    expect(book.ownFeatures(inter, features)).toEqual(['tnum']);
    expect(book.ownFeatures(inter, features)).toBe(book.ownFeatures(inter, features));
    expect(checkpoint).toHaveBeenCalledTimes(2);
    expect(book.ownFeatures(book.face('Mono', 400, false), features)).toEqual([]);
    expect(checkpoint).toHaveBeenCalledTimes(4);
    expect(features).toEqual(['tnum', 'zzzz']);
  });

  it('stops where the checkpoint throws', () => {
    let stop = false;
    const book = new FontBook(FONTS, {
      checkpoint: () => {
        if (stop) throw new RenderError('TIMEOUT', 'stopped');
      },
    });
    stop = true;
    expect(() => book.measure(book.face('Inter', 400, false), 'Hall 4', 10, ['tnum'])).toThrow('stopped');
  });
});

describe('a render with entries its fonts do not have', () => {
  /** A document that shapes text in every way there is, its features given by `of`. */
  const everyWay = (of: (...own: string[]) => string[]): DocumentNode =>
    documentOf(
      [
        heading(1, ['Opening hours 2026'], { weight: 400, features: of('tnum', 'zero') }),
        paragraph([text('Hall 10/20 and ', { features: of('frac', 'ss01') }), 'the garden, page ', pageNumber(), ' of ', pageCount()], { features: of('tnum') }),
        paragraph(['Office ☐ open ✔ 11:11 ', text('AVATAR', { features: of() })], { features: of('zero', 'calt') }),
        paragraph(['Guide: ', text('שלום 1/2 עולם', { features: of('frac') }), ' and ', text('مرحبا 123', { features: of('init', 'tnum') })], { features: of('kern') }),
        paragraph(['2026'], { features: of('tnum'), align: 'right' }),
        table({
          columns: [{ auto: true }, { auto: true }, { fr: 1 }],
          rows: [
            [paragraph(['Room 1'], { features: of('tnum') }), paragraph(['10:00'], { features: of('tnum', 'case') }), paragraph(['Tour'])],
            [paragraph([' '], { features: of('tnum') }), paragraph(['שלום'], { features: of('ccmp') }), paragraph(['Talk 1/2'], { features: of('frac') })],
          ],
        }),
      ],
      {
        page: {
          width: 300,
          height: 400,
          margins: { top: 60, right: 40, bottom: 60, left: 40 },
          header: { content: [paragraph(['Museum 11'], { features: of('tnum') })] },
          footer: { content: [paragraph(['Page ', pageNumber(), ' of ', pageCount()], { features: of('tnum', 'zero'), align: 'right' })] },
        },
      },
    );

  it('has the bytes of one without them', { timeout: 60_000 }, async () => {
    const plain = await bytes(everyWay((...own) => own));
    expect((await bytes(everyWay((...own) => [...ABSENT, ...own, ...ABSENT, ...own]))).equals(plain)).toBe(true);
    // The features do something in this document.
    expect((await bytes(everyWay(() => []))).equals(plain)).toBe(false);
  });

  it('hands the shaper only features the font has', async () => {
    const shaped: { font: Font; features: unknown }[] = [];
    const prototype = Object.getPrototypeOf(open(INTER)) as Font;
    const layout = prototype.layout as (...args: unknown[]) => never;
    vi.spyOn(prototype, 'layout').mockImplementation(function (this: Font, ...args: unknown[]) {
      shaped.push({ font: this, features: args[1] });
      return layout.apply(this, args);
    });
    await render(everyWay((...own) => [...ABSENT, ...own, ...own]), OPTIONS);
    const lists = shaped.filter(({ features }) => Array.isArray(features) && features.length > 0);
    expect(lists.length).toBeGreaterThan(10);
    for (const { font, features } of lists) {
      const list = features as string[];
      expect(new Set(list).size).toBe(list.length);
      const tags = tagsOf(font);
      expect(list.filter((tag) => !tags.has(tag))).toEqual([]);
    }
  });

  it('places the numbers of a band as without them', () => {
    const book = new FontBook(FONTS);
    const reserve = createTokenReserve(120, book, nothing);
    const run = { text: '', face: book.face('Inter', 400, false), size: 10, color: '#000000', lang: 'en', token: 'pageNumber' as const };
    const measure = vi.spyOn(book, 'measure');
    const widest = reserve.text({ ...run, features: ['tnum'] }, undefined, undefined);
    const calls = measure.mock.calls.length;
    expect(reserve.text({ ...run, features: ['zzzz', 'tnum', 'tnum'] }, undefined, undefined)).toBe(widest);
    expect(measure.mock.calls.length).toBe(calls);
  });

  it('refuses a change of style inside a word that is only in such an entry', async () => {
    const split = (features: string[]): Block => paragraph([text('של', { features: ['ccmp'] }), text('ום', { features })]);
    const same = await bytes(documentOf([split(['ccmp'])]));
    expect(same.length).toBeGreaterThan(0);
    const refused = await failure(() => render(documentOf([split(['ccmp', 'zzzz'])]), OPTIONS));
    expect(refused.code).toBe('DOCUMENT_INVALID');
    expect(refused.details).toEqual({ path: 'content[0].content[1]' });
    expect(refused.message).toContain('the style changes inside a word');
    const checker = await createTextChecker(OPTIONS);
    const checked = await failure(() => checker.check(split(['ccmp', 'zzzz']) as never, { style: { font: 'Inter' }, lang: 'en' }));
    expect(checked.code).toBe(refused.code);
    expect(checked.details).toEqual({ path: 'paragraph.content[1]' });
  });

  it('reports a missing character as without them', async () => {
    const missing = (features: string[]): DocumentNode => documentOf([paragraph(['Hall 漢'], { features })]);
    expect(await failure(() => render(missing([...ABSENT, 'tnum']), OPTIONS))).toEqual(await failure(() => render(missing(['tnum']), OPTIONS)));
  });

  it('ends with `TIMEOUT` past `timeoutMs`', async () => {
    const long = Array.from({ length: 400 }, (_, i) => paragraph([`Hall ${i} is open from ${i % 12} to ${(i % 12) + 5}.`], { features: ['tnum', 'zzzz'] }));
    const stopped = await failure(() => render(documentOf(long), { ...OPTIONS, timeoutMs: 1 }));
    expect(stopped.code).toBe('TIMEOUT');
  });
});

describe('the layout tables of a font', () => {
  const blank: Record<string, Block> = {
    spaces: paragraph(['   '], { features: ['tnum'] }),
    'characters that are not drawn': paragraph(['­​'], { features: ['tnum'] }),
    newlines: paragraph(['\n\n'], { features: ['tnum'] }),
    'an auto column': table({
      columns: [{ auto: true }, { fr: 1 }],
      rows: [[paragraph(['​'], { features: ['tnum'] }), paragraph(['\n'], { features: ['tnum'] })]],
    }),
  };

  /** The names of the tables read so far of a face. */
  const tablesRead = (book: FontBook, family: string): string[] => Object.keys((book.face(family, 400, false)._font as { _tables: object })._tables);

  it('reads no layout table for a text that is not shaped', () => {
    const book = new FontBook(FONTS);
    const ctx = createLayoutContext(documentOf([]), book);
    layoutBlocks(Object.values(blank).slice(1), 200, ctx, 'content');
    expect(book.measure(book.face('Inter', 400, false), '\u00ad\u200b', 10, ['tnum'])).toBe(0);
    for (const tag of ['GSUB', 'GPOS', 'morx']) expect(tablesRead(book, 'Inter')).not.toContain(tag);
    layoutBlocks([paragraph(['Hall 4'], { features: ['tnum'] })], 200, ctx, 'content');
    expect(tablesRead(book, 'Inter')).toContain('GSUB');
  });

  it('reads no layout table for a text that is never measured', () => {
    const book = new FontBook(FONTS);
    const ctx = createLayoutContext(documentOf([]), book);
    const last = (ch: string): Block => paragraph(['Hall 4\nHall 5', text(ch, { font: 'Mono', features: ['zzzz'] })]);
    // The space at the end of a line has no part in its natural width, and a paragraph too tall stops at its first line.
    expect(naturalWidth(last(' '), ctx)).toBeGreaterThan(0);
    const bound = { height: 1, fail: () => new Error('too tall') };
    expect(() => layoutBlocks([last('!')], 200, { ...ctx, textBound: bound }, 'content')).toThrow('too tall');
    expect(tablesRead(book, 'Inter')).toContain('GSUB');
    expect(tablesRead(book, 'Mono')).not.toContain('GSUB');
  });

  it('reads no layout table for a text past `maxShapedCharacters`', () => {
    const book = new FontBook(FONTS, { maxShapedCharacters: 6 });
    const inter = book.face('Inter', 400, false);
    const refusal = 'the render needs to shape more than 6 characters';
    expect(() => book.measure(inter, 'Hall 10', 10, ['tnum'])).toThrow(refusal);
    expect(tablesRead(book, 'Inter')).not.toContain('GSUB');
    // Nor for the numbers of a band once all six characters are used, in a face text was measured in or not.
    const used = new FontBook(FONTS, { maxShapedCharacters: 6 });
    expect(used.measure(used.face('Inter', 400, false), 'Hall 4', 10)).toBeGreaterThan(0);
    const run = { text: '', size: 10, color: '#000000', lang: 'en', features: ['tnum'], token: 'pageNumber' as const };
    for (const family of ['Mono', 'Inter']) {
      const reserve = createTokenReserve(3, used, nothing);
      expect(() => reserve.text({ ...run, face: used.face(family, 400, false) }, undefined, undefined)).toThrow(refusal);
    }
    expect(tablesRead(used, 'Mono')).not.toContain('GSUB');
    // A width that is remembered is given after the last character was used.
    const exact = new FontBook(FONTS, { maxShapedCharacters: 6 });
    const width = exact.measure(exact.face('Inter', 400, false), 'Hall 4', 10, ['tnum']);
    expect(exact.measure(exact.face('Inter', 400, false), 'Hall 4', 10, ['tnum'])).toBe(width);
    expect(() => exact.measure(exact.face('Inter', 400, false), '5', 10, ['tnum'])).toThrow(refusal);
  });
});

describe('a font with Apple layout tables', () => {
  const glyph = (ch: string): number => open(INTER).glyphForCodePoint(ch.codePointAt(0)!).id;
  const settingsFrom = (from: number, to: number): [number, number][] =>
    Array.from({ length: to - from }, (_, type) => Array.from({ length: 100 }, (__, setting): [number, number] => [from + type, setting])).flat();
  /** Draws B for A where any setting that fontkit has a tag for is asked for. */
  const apple = withTable(INTER, 'morx', morxTable([...settingsFrom(0, 40), [103, 0], [103, 1], [103, 2], [103, 3]], glyph('A'), glyph('B')));
  const drawn = (features: string[], data = apple): number[] => open(data).layout('A', features).glyphs.map(({ id }) => id);

  /** fontkit's own table of the tags it takes for such a font, which it does not export, read from its source. */
  const tagsInFontkit = (): string[] => {
    const source = readFileSync(new URL('formats/TTFFont.js', import.meta.resolve('fontkit')), 'utf8');
    const block = /^const OTMapping = \{\n([\s\S]*?)^\};\n(.*)\n/m.exec(source);
    expect(block, 'the table of tags in fontkit').not.toBeNull();
    const named = block![1]!.trimEnd().split('\n').map((line) => /^\t"?(.{4})"?: /.exec(line)?.[1] ?? `not understood: ${line}`);
    // Then one tag for each character variant.
    expect(block![2]).toBe('for (let i = 1; i <= 99; i++) OTMapping[`cv${`00${i}`.slice(-2)}`] = [features.characterAlternatives.code, i];');
    expect(source.match(/OTMapping\[/g)).toHaveLength(3);
    return [...named, ...Array.from({ length: 99 }, (_, i) => `cv${String(i + 1).padStart(2, '0')}`)];
  };

  it('takes the tags fontkit takes', () => {
    expect([...APPLE_TAGS].sort()).toEqual(tagsInFontkit().sort());
    expect(tagsOf(open(apple))).toBe(APPLE_TAGS);
  });

  it('acts on each of these tags and on no other, whatever the font lists for OpenType', () => {
    expect(drawn([])).toEqual([glyph('A')]);
    for (const tag of APPLE_TAGS) expect(drawn([tag]), tag).toEqual([glyph('B')]);
    const others = [...ABSENT, ...tagsOf(open(INTER))].filter((tag) => !APPLE_TAGS.has(tag));
    expect(others).toContain('kern');
    for (const tag of others) expect(drawn([tag]), tag).toEqual([glyph('A')]);
    expect(drawn(others)).toEqual([glyph('A')]);
  });

  it('gives the same glyphs in any order and with repeats', () => {
    const one = withTable(INTER, 'morx', morxTable([[37, 1]], glyph('A'), glyph('B')));
    for (const features of [['smcp', 'tnum'], ['tnum', 'smcp'], ['tnum', 'smcp', 'tnum', 'smcp']]) expect(drawn(features, one)).toEqual([glyph('B')]);
    expect(drawn(['tnum', 'zero'], one)).toEqual([glyph('A')]);
  });

  it('renders with entries it does not take as without them', async () => {
    const fonts = [face('Inter', apple)];
    const page = (features: string[]): DocumentNode => documentOf([paragraph(['Hall A, page ', pageNumber()], { features })]);
    const plain = await bytes(page(['smcp']), { fonts });
    expect((await bytes(page([...ABSENT, 'smcp', 'kern', 'smcp']), { fonts })).equals(plain)).toBe(true);
    expect((await bytes(page([]), { fonts })).equals(plain)).toBe(false);
  });
});
