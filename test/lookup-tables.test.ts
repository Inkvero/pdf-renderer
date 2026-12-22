// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The faster lookups (src/vendor/fontkit-lookups): put on the font objects a render makes, they give the glyphs, code
// points and positions fontkit's own code gives, for every test font; they leave fontkit's classes, and font objects
// the caller made, as they were; they keep their tables within their bounds, past which the output is the same; what
// a render held is given back when it ends, however it ends; and a fontkit whose code is not the expected one runs
// as it is.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import * as fontkit from 'fontkit';
import type { Font, GlyphRun } from 'fontkit';
import { GlyphInfo, OTProcessor } from 'fontkit/shapers/DefaultShaper';
import { inflateSync } from 'node:zlib';
import { FONTKIT_LOOKUP_CODE, FontBook, FontMemory, fasterLookups, fontMemory, withFasterLookups } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import { RenderError, paragraph, render, text } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { LOOKUP_TABLE_BOUNDS, knownAccount, lookupTableCounts, releaseFile } from '../src/vendor/fontkit-lookups/lookups.ts';
import { form } from '../examples/form.ts';
import { invoice } from '../examples/invoice.ts';
import { letter } from '../examples/letter.ts';
import { loadFonts } from '../examples/files.ts';
import { objectsOf } from './support/compression.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { random, WORDS } from './support/generated-text.ts';
import { copiesOf, interWithGpos, interWithGsub } from './support/lookup-fonts.ts';
import type { PairClassSpec, SingleSpec } from './support/lookup-fonts.ts';

type Inner = Record<string, unknown>;

/** fontkit's processors and character map processor of a font object, made if they were not yet. */
const partsOf = (font: Font): { gsub: Inner | null; gpos: Inner | null; cmap: Inner } => {
  const engine = ((font as unknown as Inner)._layoutEngine as { engine: { GSUBProcessor: Inner | null; GPOSProcessor: Inner | null } }).engine;
  return { gsub: engine.GSUBProcessor, gpos: engine.GPOSProcessor, cmap: (font as unknown as Inner)._cmapProcessor as Inner };
};
/** Whether the faster methods are on the font object's processors and character map. */
const installedOn = (font: Font): boolean => {
  const { gsub, gpos, cmap } = partsOf(font);
  return [gsub, gpos].every((p) => p === null || Object.hasOwn(p, 'applyLookups')) && Object.hasOwn(cmap, 'lookup');
};

/** A run as plain data: each glyph's number and code points, and each position. */
const plain = (run: GlyphRun): unknown => ({
  glyphs: run.glyphs.map((glyph) => [glyph.id, [...glyph.codePoints]]),
  positions: run.positions.map(({ xAdvance, yAdvance, xOffset, yOffset }) => [xAdvance, yAdvance, xOffset, yOffset]),
});

/** Every string in a document (texts, labels, cells), of at most 400 code units. */
const stringsOf = (value: unknown, into: Set<string>): Set<string> => {
  if (typeof value === 'string') {
    if (/\p{L}|\p{N}/u.test(value) && value.length <= 400) into.add(value);
  } else if (Array.isArray(value)) for (const item of value) stringsOf(item, into);
  else if (typeof value === 'object' && value !== null) for (const item of Object.values(value)) stringsOf(item, into);
  return into;
};

const HEBREW = ['שָׁלוֹם עוֹלָם', 'בְּרֵאשִׁית בָּרָא', 'אבג דהו 123', 'חשבונית מס׳ 42'];
const ARABIC = ['مرحبا بالعالم', 'لا إله', 'السَّلَامُ عَلَيْكُمْ', 'فاتورة رقم ١٢٣', 'كتابٌ جديدٌ'];
/** Texts for every font: the examples' and the fixture's, words of four languages in random order, and cases. */
const texts = (): string[] => {
  const all = new Set<string>();
  for (const build of [letter, invoice, form]) stringsOf(build().document, all);
  stringsOf(basicFixture().document, all);
  const next = random(271);
  const words = Object.values(WORDS).flat();
  for (let i = 0; i < 40; i += 1) {
    const n = 2 + Math.floor(next() * 12);
    all.add(Array.from({ length: n }, () => words[Math.floor(next() * words.length)]!).join(' '));
  }
  for (const value of [
    'office affluent ffi ffl fj',
    'AVATAR To Wa LT Yo Te P. V. Ty',
    '0123456789 1/2 3/4 10:30 -> --> <= >= ===',
    '(HELLO) [WORLD] {X} @home H-1 ¿Qué? ¡Sí!',
    'Café Résumé naïve Ångström Øre Æble',
    'Cafe\u0301 a\u034fb q\u0323\u0301 x\u0301',
    'Платёж 850,00 Ιανουαρίου 2026',
    'Total: 1,234.50 EUR (VAT 19 %)',
    'A \u{1d400} B ☐ ☑ ✔ → ✓',
  ]) all.add(value);
  for (const value of [...HEBREW, ...ARABIC]) all.add(value);
  return [...all];
};
/** Feature lists as the library hands them to fontkit, and `liga` turned off. */
const FEATURE_SETS: (string[] | Record<string, boolean> | undefined)[] = [
  undefined,
  ['liga'],
  { liga: false },
  ['tnum'],
  ['zero'],
  ['case'],
  ['tnum', 'zero', 'case'],
  ['ss01'],
  ['dlig'],
];

const FONT_FILES = readdirSync(new URL('./fonts/', import.meta.url)).filter((file) => file.endsWith('.ttf'));

beforeEach(() => {
  fontMemory.clear();
  fasterLookups.expected = FONTKIT_LOOKUP_CODE;
});
afterEach(() => {
  fasterLookups.expected = FONTKIT_LOOKUP_CODE;
  fontMemory.clear();
});

describe('the same glyphs and positions as fontkit', () => {
  const all = texts();

  for (const file of FONT_FILES) {
    it(`for ${file}, every text with every feature list, and with a script and direction for Hebrew and Arabic`, { timeout: 120_000 }, () => {
      const faster = fontkit.create(loadFont(file)) as Font;
      const plainFont = fontkit.create(loadFont(file)) as Font;
      const account = withFasterLookups(faster)!;
      const accounts = [account];
      try {
        const fonts: [Font, Font][] = [[faster, plainFont]];
        // A variable font: an instance of other variation coordinates too, which shares the tables of its font.
        if ('fvar' in faster.directory.tables) {
          const variation = (font: Font): Font => (font as unknown as { getVariation(settings: object): Font }).getVariation({ wght: 700 });
          const instance = variation(faster);
          accounts.push(withFasterLookups(instance)!);
          fonts.push([instance, variation(plainFont)]);
        }
        let compared = 0;
        for (const [a, b] of fonts) {
          for (const value of all) {
            for (const features of FEATURE_SETS) {
              expect(plain(a.layout(value, features as string[]))).toEqual(plain(b.layout(value, features as string[])));
              compared += 1;
            }
          }
          for (const value of HEBREW) for (const features of [[], ['liga']]) expect(plain(a.layout(value, features, 'hebr', undefined, 'rtl'))).toEqual(plain(b.layout(value, features, 'hebr', undefined, 'rtl')));
          for (const value of ARABIC) for (const features of [[], ['liga']]) expect(plain(a.layout(value, features, 'arab', undefined, 'rtl'))).toEqual(plain(b.layout(value, features, 'arab', undefined, 'rtl')));
          // The glyphs each font object made, with their code points, in the same order: what the writer reads.
          const cache = (font: Font): unknown => Object.entries((font as unknown as Inner)._glyphs as Record<string, { codePoints: number[] }>).map(([id, glyph]) => [id, [...glyph.codePoints]]);
          expect(cache(a)).toEqual(cache(b));
          expect(installedOn(a)).toBe(true);
          expect(installedOn(b)).toBe(false);
        }
        expect(compared).toBeGreaterThan(1000);
        // The tables were made: the comparison was of the faster code, not of fontkit against itself.
        expect(account.made.cmap).toBe(1);
        if (partsOf(faster).gpos !== null) expect(account.made.filter).toBeGreaterThan(0);
        expect(account.made.list).toBeGreaterThan(0);
        // No table refused but lookup lists: a font of many scripts, with these feature lists, asks for more than 64.
        expect({ ...account.refused, list: 0 }).toEqual({ filter: 0, classes: 0, list: 0, cmap: 0 });
      } finally {
        for (const held of accounts) releaseFile(held);
      }
    });
  }
});

/** The own properties of an object: each name with its value, getter and setter as they are. */
const ownOf = (value: object): unknown[] =>
  Reflect.ownKeys(value).map((key) => {
    const property = Object.getOwnPropertyDescriptor(value, key)!;
    return [key, property.value, property.get, property.set, property.writable, property.enumerable, property.configurable];
  });

/**
 * The prototypes of fontkit's classes the faster lookups meet: the font, the layout engines, both processors and
 * theirs, the glyph iterator, the glyph of a run and the character map processor; found through a font of its own.
 */
const fontkitClasses = (): object[] => {
  const font = fontkit.create(loadFont('Inter-Regular.ttf')) as Font;
  font.layout('Office');
  const { gsub, gpos, cmap } = partsOf(font);
  const engine = (font as unknown as Inner)._layoutEngine as Inner;
  const iterator = (gsub!.glyphIterator as object).constructor as { prototype: object };
  return [Object.getPrototypeOf(font), Object.getPrototypeOf(engine), Object.getPrototypeOf(engine.engine), Object.getPrototypeOf(gsub!), Object.getPrototypeOf(gpos!), OTProcessor.prototype, iterator.prototype, GlyphInfo.prototype, Object.getPrototypeOf(cmap)] as object[];
};
/** fontkit's classes as they are before any test of this file has run. */
const CLASSES = fontkitClasses();
const PRISTINE = CLASSES.map(ownOf);
afterAll(() => {
  // And as they were after every test of this file.
  expect(CLASSES.map(ownOf)).toEqual(PRISTINE);
});

describe("fontkit's classes and the caller's own font objects", () => {
  it('are as they were after renders, and a font the caller made lays out as before', { timeout: 120_000 }, async () => {
    const mine = fontkit.create(loadFont('Inter-Regular.ttf')) as Font;
    const untouched = fontkit.create(loadFont('Inter-Bold.ttf')) as Font;
    const before = plain(mine.layout('Office AVATAR 1/2 ffi', ['tnum']));
    const { gsub, gpos, cmap } = partsOf(mine);
    const engine = (mine as unknown as Inner)._layoutEngine as Inner;
    expect(Object.getPrototypeOf(Object.getPrototypeOf(gsub!))).toBe(OTProcessor.prototype);
    expect(fontkitClasses()).toEqual(CLASSES);
    const objects = [mine, engine, engine.engine as object, gsub!, gpos!, cmap, untouched] as object[];
    const snapshot = (): unknown => [objects.map(ownOf), Object.keys((mine as unknown as Inner)._glyphs as object)];
    const was = snapshot();

    const installed = fasterLookups.installed;
    const { document, assets } = letter();
    await render(document, { fonts: loadFonts(), assets });
    await render(document, { fonts: loadFonts(), assets });
    await render(document, { fonts: loadFonts(), assets, rememberFonts: false });
    expect(fasterLookups.installed).toBeGreaterThan(installed);

    // Everything every test of this file did left fontkit's classes as they were.
    expect(CLASSES.map(ownOf)).toEqual(PRISTINE);
    expect(snapshot()).toEqual(was);
    expect(Object.hasOwn(untouched, '_layoutEngine')).toBe(false);
    for (const processor of [gsub!, gpos!]) expect(Object.hasOwn(processor, 'applyLookups')).toBe(false);
    expect(Object.hasOwn(cmap, 'lookup')).toBe(false);
    expect(plain(mine.layout('Office AVATAR 1/2 ffi', ['tnum']))).toEqual(before);
    // The parse the font memory keeps has made no layout engine and no character map of its own either.
    for (const kept of fontMemory.kept()) for (const name of ['_layoutEngine', '_cmapProcessor']) expect(Object.hasOwn(kept, name)).toBe(false);
  });
});

/** A short letter in Inter, with a feature list on some texts. */
const shortLetter = (seed: number, family = 'Inter', features?: string[]): DocumentNode => {
  const next = random(seed);
  const words = WORDS.en!;
  const say = (n: number): string => Array.from({ length: n }, () => words[Math.floor(next() * words.length)]!).join(' ');
  return {
    meta: { title: `Order ${seed}`, author: 'Example Paper Shop', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: family, size: 10 },
    content: [
      paragraph([text(`Order ${seed}: `, { weight: 700 }), say(20 + seed)]),
      paragraph([text(`${(seed * 1234.5).toFixed(2)} EUR `, features ? { features } : {}), say(12)]),
    ],
  };
};
const interFonts = (): FontInput[] => [
  { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: loadFont('Inter-Bold.ttf') },
];
/** The bytes of a render with the faster lookups, and without them (fontkit's code taken for another version's). */
const bothWays = async (document: DocumentNode, options: RenderOptions): Promise<{ on: Buffer; off: Buffer }> => {
  const on = Buffer.from((await render(document, options)).pdf);
  fasterLookups.expected = {};
  try {
    fontMemory.clear();
    const off = Buffer.from((await render(document, options)).pdf);
    return { on, off };
  } finally {
    fasterLookups.expected = FONTKIT_LOOKUP_CODE;
  }
};

/** A book of one face with the faster lookups, the texts measured; its account, and the book still holding it. */
const measured = (data: Uint8Array, texts: readonly (readonly [string, string[]])[]): { book: FontBook; account: ReturnType<typeof knownAccount> } => {
  const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data }], { lookupTables: true });
  const face = book.face('Inter', 400, false);
  for (const [value, features] of texts) book.measure(face, value, 10, features);
  return { book, account: knownAccount((face._font as Font).directory) };
};

describe('the bounds of the tables of one font file', () => {
  const a = (fontkit.create(loadFont('Inter-Regular.ttf')) as Font).glyphForCodePoint(0x61).id;

  it('makes no filter past 1,048,576 range-width steps, and gives the same bytes', { timeout: 60_000 }, async () => {
    // 400 ranges as wide as every glyph: 400 times the 2,926 glyphs of Inter, past the bound within this one lookup.
    const lookups: SingleSpec[] = [
      { coverage: { ranges: Array.from({ length: 400 }, () => [0, 65_535] as const) }, xAdvance: 7 },
      { coverage: { glyphs: [a, a + 1] }, xAdvance: 11 },
    ];
    const data = interWithGpos([{ tag: 'kern', lookups: [0, 1] }], lookups);
    const { book, account } = measured(data, [['an order of paper and ink', []]]);
    expect(account!.refused.filter).toBe(2);
    // Counting stopped at the range that passed the bound: at most one range's width over it, and 1 for the next.
    expect(account!.steps).toBeGreaterThan(LOOKUP_TABLE_BOUNDS.fileSteps);
    expect(account!.steps).toBeLessThanOrEqual(LOOKUP_TABLE_BOUNDS.fileSteps + 2926 + 1);
    book.release();
    const { on, off } = await bothWays(shortLetter(1), { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }, interFonts()[1]!] });
    expect(on.equals(off)).toBe(true);
  });

  /** A pair adjustment by classes for every glyph, its first class definition of these ranges (class 1). */
  const pairs = (classes: readonly (readonly [number, number])[]): PairClassSpec[] => [
    { pair: { coverage: { ranges: [[0, 65_535]] }, classes: classes.map(([start, end]) => [start, end, 1] as const), xAdvance: [0, 50] } },
  ];

  it('makes no class table past 1,048,576 range-width steps, and gives the same bytes', { timeout: 60_000 }, async () => {
    // 400 class ranges as wide as every glyph: 400 times the 2,926 glyphs of Inter, past the bound in this one table.
    const data = interWithGpos([{ tag: 'kern', lookups: [0] }], pairs(Array.from({ length: 400 }, () => [0, 65_535] as const)));
    const { book, account } = measured(data, [['an order of paper and ink', []]]);
    try {
      expect(account!.refused.classes).toBeGreaterThanOrEqual(1);
      // The filter of the lookup was made, before the class definition was first looked in.
      expect(account!.made.filter).toBeGreaterThan(0);
      // Counting stopped at the range that passed the bound: at most one range's width over it.
      expect(account!.steps).toBeGreaterThan(LOOKUP_TABLE_BOUNDS.fileSteps);
      expect(account!.steps).toBeLessThanOrEqual(LOOKUP_TABLE_BOUNDS.fileSteps + 2926);
    } finally {
      book.release();
    }
    const { on, off } = await bothWays(shortLetter(5), { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }, interFonts()[1]!] });
    expect(on.equals(off)).toBe(true);
  });

  it('counts a class table 2 bytes a glyph of its range, up to the glyphs of the font, and 512 bytes more', () => {
    const made = (classes: readonly (readonly [number, number])[]): { bytes: number; classes: number } => {
      const { book, account } = measured(interWithGpos([{ tag: 'kern', lookups: [0] }], pairs(classes)), [['an order of paper and ink', []]]);
      book.release();
      return { bytes: account!.bytes, classes: account!.made.classes };
    };
    // No range: no table. The fonts differ in nothing else, so their other tables cost the same.
    const none = made([]);
    const hundred = made([[0, 99]]);
    const twoHundred = made([[0, 199]]);
    const all = made([[0, 65_535]]);
    expect(hundred.classes).toBe(none.classes + 1);
    expect(hundred.bytes - none.bytes).toBe(2 * 100 + LOOKUP_TABLE_BOUNDS.tableBytes);
    expect(twoHundred.bytes - hundred.bytes).toBe(2 * 100);
    // As wide as every glyph number: as many entries as Inter has glyphs.
    expect(all.bytes - none.bytes).toBe(2 * 2926 + LOOKUP_TABLE_BOUNDS.tableBytes);
  });

  it('makes no table past 1 MB of tables, and gives the same bytes', { timeout: 60_000 }, async () => {
    // 1,300 lookups of one glyph each: 878 bytes a filter (366 for the glyphs and 512), 1.1 MB for all of them.
    const lookups: SingleSpec[] = Array.from({ length: 1300 }, (_, i) => ({ coverage: { glyphs: [a + (i % 26)] }, xAdvance: 1 }));
    const data = interWithGpos([{ tag: 'kern', lookups: lookups.map((_, i) => i) }], lookups);
    const { book, account } = measured(data, [['an order of paper and ink', []]]);
    expect(account!.made.filter).toBeGreaterThan(500);
    expect(account!.refused.filter).toBeGreaterThan(100);
    expect(account!.bytes).toBeLessThanOrEqual(LOOKUP_TABLE_BOUNDS.fileBytes);
    expect(account!.bytes).toBeGreaterThan(LOOKUP_TABLE_BOUNDS.fileBytes - 878);
    book.release();
    const { on, off } = await bothWays(shortLetter(2), { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }, interFonts()[1]!] });
    expect(on.equals(off)).toBe(true);
  });

  it('remembers at most 64 lookup lists, and gives the same bytes', { timeout: 60_000 }, async () => {
    // 40 features of one lookup each: 40 feature lists asked for, each a list of its own in GSUB and in GPOS.
    const tags = Array.from({ length: 40 }, (_, i) => `cv${String(i + 1).padStart(2, '0')}`);
    const lookups: SingleSpec[] = tags.map((_, i) => ({ coverage: { glyphs: [a + (i % 26)] }, xAdvance: 3 }));
    const data = interWithGpos(tags.map((tag, i) => ({ tag, lookups: [i] })), lookups);
    const { book, account } = measured(data, tags.map((tag) => ['paper and ink', [tag]] as const));
    expect(account!.lists).toBe(LOOKUP_TABLE_BOUNDS.fileLists);
    expect(account!.refused.list).toBe(1);
    expect(account!.listsClosed).toBe(true);
    book.release();
    const document: DocumentNode = { ...shortLetter(3), content: tags.map((tag) => paragraph([text(`Paper and ink ${tag}`, { features: [tag] })])) };
    const { on, off } = await bothWays(document, { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }, interFonts()[1]!] });
    expect(on.equals(off)).toBe(true);
  });
});

/** 64 different files of Noto Sans Hebrew, each a family of its own, and a document with a paragraph in each. */
const manyFiles = (count: number, offset = 0): { document: DocumentNode; fonts: FontInput[] } => {
  const fonts = copiesOf('NotoSansHebrew-Regular.ttf', count + offset).slice(offset).map((data, i) => ({ family: `Hebrew ${i}`, weight: 400 as const, style: 'normal' as const, data }));
  const document: DocumentNode = {
    meta: { title: 'Many files', author: 'Example Paper Shop', lang: 'he', creationDate: '2026-12-01' },
    page: { width: 420, height: 2000, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    style: { font: 'Hebrew 0', size: 8 },
    content: fonts.map(({ family }) => paragraph([text('שָׁלוֹם עוֹלָם', { font: family })])),
  };
  return { document, fonts };
};

describe('a file the font memory forgets', () => {
  it('gives back its tables when the memory drops it past its number of files', () => {
    const start = lookupTableCounts();
    const memory = new FontMemory(2);
    const files = copiesOf('NotoSansHebrew-Regular.ttf', 3);
    /** One book of the file, a text laid out in it, the book ended; the account of the file's parse. */
    const use = (data: Uint8Array): NonNullable<ReturnType<typeof knownAccount>> => {
      const book = new FontBook([{ family: 'Hebrew', weight: 400, style: 'normal', data }], { memory, lookupTables: true });
      const face = book.face('Hebrew', 400, false);
      book.measure(face, 'שָׁלוֹם עוֹלָם', 10);
      book.release();
      return knownAccount((face._font as Font).directory)!;
    };
    const first = use(files[0]!);
    const second = use(files[1]!);
    expect(first.bytes).toBeGreaterThan(0);
    expect([first.kept, first.closed, second.kept]).toEqual([true, false, true]);
    const before = lookupTableCounts();
    // A third file: the memory keeps two, and forgets the one used least recently, the first.
    const third = use(files[2]!);
    expect(memory.size).toBe(2);
    expect([first.kept, first.closed, second.closed, third.kept]).toEqual([false, true, false, true]);
    expect(lookupTableCounts().bytes).toBe(before.bytes - first.bytes + third.bytes);
    expect(lookupTableCounts().files).toBe(before.files);
    memory.clear();
    expect(lookupTableCounts().bytes).toBe(start.bytes);
    expect(lookupTableCounts().files).toBe(start.files);
  });
});

describe('an error of fontkit stays an error', () => {
  it('a chaining context of format 3 with a missing backtrack coverage fails as without the faster lookups', { timeout: 60_000 }, async () => {
    // Its input coverage holds only `q`, which the text does not have; fontkit looks at the backtrack coverage first,
    // at every glyph after the first, and fails on the missing one.
    const q = (fontkit.create(loadFont('Inter-Regular.ttf')) as Font).glyphForCodePoint(0x71).id;
    const data = interWithGsub([{ tag: 'liga', lookups: [0] }], [{ chain: { backtrack: [null], input: [{ glyphs: [q] }] } }]);
    expect(() => (fontkit.create(data) as Font).layout('paper and ink')).toThrow(TypeError);
    const document: DocumentNode = { ...shortLetter(6), content: [paragraph(['paper and ink'])] };
    const options: RenderOptions = { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }, interFonts()[1]!], rememberFonts: false };
    const outcome = async (): Promise<unknown> => {
      try {
        await render(document, options);
        return 'a page';
      } catch (error) {
        expect(error).toBeInstanceOf(RenderError);
        const { code, message, details } = error as RenderError;
        return { code, message, details };
      }
    };
    const installed = fasterLookups.installed;
    const on = await outcome();
    expect(fasterLookups.installed).toBeGreaterThan(installed);
    fasterLookups.expected = {};
    const off = await outcome();
    expect(off).toMatchObject({ code: 'INTERNAL' });
    expect(on).toEqual(off);
  });
});

describe('a lookup that cannot be read', () => {
  // fontkit reads every lookup of every feature of a stage, with all its subtables and their coverages, when it lists
  // the lookups of the stage, before it looks at any glyph: frac, which acts only around a fraction slash, as well. A
  // subtable that cannot be read fails there, also for a text that does not use it, and the filters, made later from
  // what was read, change nothing of that.
  const fonts = (data: Uint8Array): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], rememberFonts: false });
  const damaged: [string, Uint8Array][] = [
    ['frac, with a coverage outside the table', interWithGsub([{ tag: 'frac', lookups: [0] }], [{ subst: [{ coverage: { offset: 0xfff0 }, delta: 1 }] }])],
    ['frac, with a coverage of a format that does not exist', interWithGsub([{ tag: 'frac', lookups: [0] }], [{ subst: [{ coverage: { format: 7 }, delta: 1 }] }])],
    [
      'liga, a second subtable with a coverage outside the table after one that applies to every glyph',
      interWithGsub([{ tag: 'liga', lookups: [0] }], [{ subst: [{ coverage: { ranges: [[0, 65_535]] }, delta: 0 }, { coverage: { offset: 0xfff0 }, delta: 1 }] }]),
    ],
    [
      'liga, a second subtable with a coverage of a format that does not exist after one that applies to every glyph',
      interWithGsub([{ tag: 'liga', lookups: [0] }], [{ subst: [{ coverage: { ranges: [[0, 65_535]] }, delta: 0 }, { coverage: { format: 7 }, delta: 1 }] }]),
    ],
  ];

  for (const [name, data] of damaged) {
    it(`fails as without the faster lookups: ${name}`, { timeout: 60_000 }, async () => {
      const outcome = async (value: string): Promise<unknown> => {
        try {
          await render({ ...shortLetter(7), content: [paragraph([value])] }, fonts(data));
          return 'a page';
        } catch (error) {
          expect(error).toBeInstanceOf(RenderError);
          const { code, message, details } = error as RenderError;
          return { code, message, details };
        }
      };
      // Text without a fraction, and with one.
      const texts = ['Hello', '1\u20442'];
      const installed = fasterLookups.installed;
      const on = await Promise.all(texts.map(outcome));
      expect(fasterLookups.installed).toBeGreaterThan(installed);
      fasterLookups.expected = {};
      const off = await Promise.all(texts.map(outcome));
      for (const one of off) expect(one).toMatchObject({ code: 'INTERNAL' });
      expect(on).toEqual(off);
    });
  }
});

describe('the bound of the tables of all font files', () => {
  it('holds no more than 8 MB with 64 files in one render, refuses the rest, and gives the same bytes', { timeout: 120_000 }, async () => {
    const before = lookupTableCounts();
    expect(before.bytes).toBe(0);
    const { document, fonts } = manyFiles(64);
    const { on, off } = await bothWays(document, { fonts, rememberFonts: false });
    expect(on.equals(off)).toBe(true);
    const after = lookupTableCounts();
    expect(after.refused.cmap - before.refused.cmap).toBeGreaterThan(0);
    expect(after.made.cmap - before.made.cmap).toBeGreaterThan(55);
    expect(after.peakBytes).toBeLessThanOrEqual(LOOKUP_TABLE_BOUNDS.allBytes);
    // Nothing is held once the render has ended.
    expect(after.bytes).toBe(0);
  });
});

describe('what a render holds, it gives back when it ends', () => {
  it('without the font memory, 20 renders in a row each make their tables and give them back', { timeout: 120_000 }, async () => {
    for (let i = 0; i < 20; i += 1) {
      const before = lookupTableCounts();
      await render(shortLetter(i), { fonts: interFonts(), rememberFonts: false });
      const after = lookupTableCounts();
      expect(after.made.cmap - before.made.cmap).toBe(2);
      expect(after.made.filter - before.made.filter).toBeGreaterThan(20);
      expect(after.refused).toEqual(before.refused);
      expect(after.bytes).toBe(0);
      expect(after.files).toBe(0);
    }
  });

  it('with the font memory, keeps the tables of kept files only, until the memory forgets them', { timeout: 60_000 }, async () => {
    await render(shortLetter(1), { fonts: interFonts() });
    const held = lookupTableCounts();
    expect(held.bytes).toBeGreaterThan(0);
    expect(held.files).toBe(2);
    // Again: the tables of the kept files are used, none is made again.
    await render(shortLetter(2), { fonts: interFonts() });
    expect(lookupTableCounts().made.cmap).toBe(held.made.cmap);
    fontMemory.clear();
    expect(lookupTableCounts().bytes).toBe(0);
    expect(lookupTableCounts().files).toBe(0);
  });

  it('holds one file given for two faces once, in one array or two, and gives it back', { timeout: 60_000 }, async () => {
    const data = loadFont('Inter-Regular.ttf');
    for (const second of [data, new Uint8Array(data)]) {
      const fonts: FontInput[] = [
        { family: 'Inter', weight: 400, style: 'normal', data },
        { family: 'Inter', weight: 700, style: 'normal', data: second },
      ];
      // With the font memory, both faces are copies of one kept parse: one account, kept once the render ends.
      await render(shortLetter(4), { fonts });
      expect(lookupTableCounts().files).toBe(1);
      const account = knownAccount((fontMemory.kept()[0] as Font).directory)!;
      expect(account.holders).toBe(0);
      expect(account.kept).toBe(true);
      fontMemory.clear();
      expect(lookupTableCounts().bytes).toBe(0);
      // Without it, each face has a parse of its own, and both are given back.
      await render(shortLetter(4), { fonts, rememberFonts: false });
      expect(lookupTableCounts().files).toBe(0);
      expect(lookupTableCounts().bytes).toBe(0);
    }
  });

  it('counts a kept file the memory drops during two renders side by side until the second of them ends', { timeout: 120_000 }, async () => {
    const short = render(shortLetter(1), { fonts: interFonts() });
    let longDone = false;
    const long = render({ ...shortLetter(2), content: Array.from({ length: 40 }, (_, i) => shortLetter(100 + i).content).flat() }, { fonts: interFonts() }).then((result) => {
      longDone = true;
      return result;
    });
    // Both books are made before either render gives way: the memory forgets the files while both hold them.
    fontMemory.clear();
    await short;
    expect(longDone).toBe(false);
    expect(lookupTableCounts().bytes).toBeGreaterThan(0);
    expect(lookupTableCounts().files).toBe(2);
    await long;
    expect(lookupTableCounts().bytes).toBe(0);
    expect(lookupTableCounts().files).toBe(0);
  });

  it('counts what renders side by side hold together, and keeps all of it under 8 MB', { timeout: 120_000 }, async () => {
    const one = manyFiles(40);
    const two = manyFiles(40, 40);
    const before = lookupTableCounts();
    const [a, b] = await Promise.all([render(one.document, { fonts: one.fonts, rememberFonts: false }), render(two.document, { fonts: two.fonts, rememberFonts: false })]);
    const after = lookupTableCounts();
    // 80 character maps of 128.5 KB do not fit in 8 MB: some are refused, and what both held never passed it.
    expect(after.refused.cmap - before.refused.cmap).toBeGreaterThan(0);
    expect(after.peakBytes).toBeLessThanOrEqual(LOOKUP_TABLE_BOUNDS.allBytes);
    expect(after.bytes).toBe(0);
    fasterLookups.expected = {};
    expect(Buffer.from((await render(one.document, { fonts: one.fonts, rememberFonts: false })).pdf).equals(Buffer.from(a.pdf))).toBe(true);
    expect(Buffer.from((await render(two.document, { fonts: two.fonts, rememberFonts: false })).pdf).equals(Buffer.from(b.pdf))).toBe(true);
  });

  it('gives back what a render held that fails, is aborted or is refused when its fonts are read', { timeout: 120_000 }, async () => {
    const failing: [string, () => Promise<unknown>][] = [
      ['a character no font has', () => render({ ...shortLetter(1), content: [paragraph(['paper 中 ink'])] }, { fonts: interFonts(), rememberFonts: false })],
      ['a limit', () => render(shortLetter(1), { fonts: interFonts(), rememberFonts: false, limits: { maxShapedCharacters: 200 } })],
      [
        'an abort',
        () => {
          const controller = new AbortController();
          const pending = render({ ...shortLetter(2), content: Array.from({ length: 40 }, (_, i) => shortLetter(100 + i).content).flat() }, { fonts: interFonts(), rememberFonts: false, signal: controller.signal });
          setImmediate(() => controller.abort());
          return pending;
        },
      ],
      ['a face given twice', () => render(shortLetter(1), { fonts: [...interFonts(), interFonts()[0]!], rememberFonts: false })],
      ['a fallback family that is not there', () => render(shortLetter(1), { fonts: interFonts(), fallbackFonts: ['Mono'], rememberFonts: false })],
    ];
    const start = lookupTableCounts();
    for (const [name, run] of failing) {
      await expect(run(), name).rejects.toBeInstanceOf(RenderError);
      const after = lookupTableCounts();
      expect(after.bytes, name).toBe(0);
      expect(after.files, name).toBe(0);
    }
    // Tables were made by the renders that failed while laying out, and given back.
    expect(lookupTableCounts().made.cmap - start.made.cmap).toBeGreaterThan(0);
    // And with the memory: the kept files stay with it, nothing else.
    await expect(render(shortLetter(1), { fonts: interFonts(), limits: { maxShapedCharacters: 30 } })).rejects.toBeInstanceOf(RenderError);
    expect(lookupTableCounts().files).toBe(2);
    fontMemory.clear();
    expect(lookupTableCounts().bytes).toBe(0);
  });
});

describe('a fontkit whose code is not the expected one runs as it is', () => {
  it('another version: nothing is installed, and the bytes are those of the faster lookups', { timeout: 60_000 }, async () => {
    const { document, assets } = letter();
    const fonts = loadFonts();
    const on = await render(document, { fonts, assets });
    fasterLookups.expected = Object.fromEntries(Object.keys(FONTKIT_LOOKUP_CODE).map((name) => [name, '0'.repeat(64)]));
    fontMemory.clear();
    const installed = fasterLookups.installed;
    const declined = fasterLookups.declined;
    const before = lookupTableCounts();
    const off = await render(document, { fonts, assets, rememberFonts: false });
    expect(fasterLookups.installed).toBe(installed);
    expect(fasterLookups.declined).toBeGreaterThan(declined);
    expect(lookupTableCounts().made).toEqual(before.made);
    expect(Buffer.from(off.pdf).equals(Buffer.from(on.pdf))).toBe(true);
  });

  it('a method replaced in the process: not installed on the processors that use it, the same bytes', { timeout: 60_000 }, async () => {
    const { document, assets } = letter();
    const fonts = loadFonts();
    const on = await render(document, { fonts, assets, rememberFonts: false });
    const probe = fontkit.create(loadFont('Inter-Regular.ttf')) as Font;
    const gposClass = Object.getPrototypeOf(partsOf(probe).gpos!) as { applyLookup: (...args: unknown[]) => unknown };
    const original = gposClass.applyLookup;
    gposClass.applyLookup = function (this: unknown, ...args: unknown[]) {
      return original.apply(this, args);
    };
    try {
      const declined = fasterLookups.declined;
      const before = lookupTableCounts();
      const book = new FontBook(interFonts(), { lookupTables: true });
      const face = book.face('Inter', 400, false);
      book.measure(face, 'AVATAR To Wa office', 10);
      expect(fasterLookups.declined).toBeGreaterThan(declined);
      const { gsub, gpos, cmap } = partsOf(face._font as Font);
      // Not the copied code (which has its own coverageIndex): the work is counted by the methods fontkit's classes have.
      expect(Object.hasOwn(gsub!, 'coverageIndex')).toBe(false);
      expect(Object.hasOwn(gpos!, 'coverageIndex')).toBe(false);
      // The character map does not use the method: it is still made faster.
      expect(Object.hasOwn(cmap, 'lookup')).toBe(true);
      expect(lookupTableCounts().made.filter).toBe(before.made.filter);
      book.release();
      const changed = await render(document, { fonts, assets, rememberFonts: false });
      expect(Buffer.from(changed.pdf).equals(Buffer.from(on.pdf))).toBe(true);
    } finally {
      gposClass.applyLookup = original;
    }
  });
});

describe('the font subsets and ToUnicode maps pdfkit writes', () => {
  /** The font programs and the ToUnicode maps of a PDF, inflated, in the order they are written. */
  const embedded = (pdf: Uint8Array): { programs: Buffer[]; maps: string[] } => {
    const programs: Buffer[] = [];
    const maps: string[] = [];
    for (const object of objectsOf(pdf)) {
      if (!object.stream || !object.dict.includes('/Filter /FlateDecode')) continue;
      const data = inflateSync(object.stream);
      if (data.toString('latin1').includes('begincmap')) maps.push(data.toString('latin1'));
      else if (['true', 'OTTO', '\x00\x01\x00\x00'].includes(data.toString('latin1', 0, 4))) programs.push(data);
    }
    return { programs, maps };
  };

  for (const rememberFonts of [true, false]) {
    it(`are the same with the faster lookups on and off, for a letter${rememberFonts ? '' : ' without the font memory'}`, { timeout: 60_000 }, async () => {
      const { document, assets } = letter();
      const { on, off } = await bothWays(document, { fonts: loadFonts(), assets, rememberFonts });
      const a = embedded(on);
      const b = embedded(off);
      expect(a.programs.length).toBeGreaterThanOrEqual(3);
      expect(a.maps.length).toBe(a.programs.length);
      expect(a.programs.map((p) => p.toString('base64'))).toEqual(b.programs.map((p) => p.toString('base64')));
      expect(a.maps).toEqual(b.maps);
      expect(on.equals(off)).toBe(true);
    });
  }
});
