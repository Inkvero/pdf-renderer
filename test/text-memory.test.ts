// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Shaped texts kept across renders (`rememberText`): the same bytes and errors as without them, whatever was rendered
// before and in any order; the font objects left as shaping leaves them; keyed by the font file, its features, the
// script and the text; bounded; emptied by clearMemory; off unless asked for; and nothing of a kept text readable.

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { FontBook, FontMemory, MAX_TEXT_MEMORY_BYTES, TextMemory, fontMemory, textMemory, textMemoryOpen } from '../src/fonts.ts';
import type { Face, FontInput } from '../src/fonts.ts';
import * as entry from '../src/index.ts';
import { A4, RenderError, clearMemory, heading, paragraph, render, table, text } from '../src/index.ts';
import type { Block, DocumentNode, RenderOptions } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';
import { withScriptList, withScriptsRenamed, withTablesRenamed } from './support/font-tables.ts';
import { formDocument, formOptions } from './support/form.ts';
import { random } from './support/generated-text.ts';
import { pinnedHash } from './support/pinned.ts';
import { generateItems } from './support/text-check-documents.ts';

/** The seed of the documents of the text checks' tests (`check-text.test.ts`). */
const TEXT_CHECK_SEED = 20_261_216;

/** The one-page form as pinned (see the font memory's test). */
const ONE_PAGE = '64032d2bb134f02f09318c07ebe5f266d2746d44db9f33951a3cf9ce6fc11cda';

const FILES: [string, FontInput['weight'], FontInput['style'], string][] = [
  ['Inter', 400, 'normal', 'Inter-Regular.ttf'],
  ['Inter', 600, 'normal', 'Inter-SemiBold.ttf'],
  ['Inter', 700, 'normal', 'Inter-Bold.ttf'],
  ['Inter', 400, 'italic', 'Inter-Italic.ttf'],
  ['Mono', 400, 'normal', 'DejaVuSansMono.ttf'],
  ['Noto Sans Hebrew', 400, 'normal', 'NotoSansHebrew-Regular.ttf'],
  ['Noto Sans Arabic', 400, 'normal', 'NotoSansArabic-Regular.ttf'],
];
const DATA = new Map(FILES.map(([, , , file]) => [file, loadFont(file)]));
const fonts = (): FontInput[] => FILES.map(([family, weight, style, file]) => ({ family, weight, style, data: new Uint8Array(DATA.get(file)!) }));
const FALLBACK = ['Mono', 'Noto Sans Hebrew', 'Noto Sans Arabic'];
const options = (more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: fonts(), fallbackFonts: FALLBACK, ...more });
const kept = (more: Partial<RenderOptions> = {}): RenderOptions => options({ rememberText: true, ...more });

const WORDS = [
  'order', 'invoice', 'delivery', 'notebook', 'envelope', 'stapler', 'office', 'affiliate', 'shipment', 'quantity', 'payment', 'account',
  'reference', 'printer', 'paper', 'folder', 'binder', 'pencil', 'marker', 'calendar', 'the', 'of', 'and', 'to', 'for', 'with', 'your', 'our',
  'we', 'please', 'thank', 'you', 'within', 'days', 'first', 'flow', 'official', 'waffle', 'well-known', 'A4', '10:30', '2x3', '->',
];

/** A letter of a made-up paper shop, different for each seed: words, figures with features, italic, symbols, Hebrew and Arabic names. */
const letter = (seed: number): DocumentNode => {
  const next = random(seed);
  const words = (n: number): string => Array.from({ length: n }, () => WORDS[Math.floor(next() * WORDS.length)]!).join(' ');
  const content: Block[] = [
    paragraph([text('Example Paper Goods', { weight: 700 }), ' · 1 Market Street · Example Town']),
    heading(1, [`Invoice ${1000 + seed}`]),
    paragraph([`Dear customer, ${words(30 + (seed % 5) * 9)}.`], { hyphenate: seed % 2 === 0 }),
    paragraph([text(`${(seed * 1234.5).toFixed(2)} EUR`, { features: ['tnum', 'zero'] }), ` due within 14 days. `, text(words(10), { italic: true })]),
    paragraph([`☐ ${words(3)} ✔ ${words(2)}`]),
    table({
      columns: [{ fr: 1 }, { width: 80, align: 'right' }],
      rows: Array.from({ length: 3 + (seed % 3) }, (_, i) => [paragraph([words(2)]), paragraph([text(`${(i + seed) * 3}.50`, { features: ['tnum'] })])]),
    }),
    paragraph(seed % 3 === 0 ? ['Name: ', 'דוד כהן', ' / ', 'مريم', ` ${words(4)}`] : [words(6)], { weight: seed % 4 === 0 ? 600 : 400 }),
    paragraph(['Αθήνα 2026, Москва 2026 · Kind regards']),
  ];
  return {
    meta: { title: `Invoice ${seed}`, author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
    page: { ...A4, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
    style: { font: 'Inter', size: 10 },
    content,
  };
};

const sha = async (document: DocumentNode, with_: RenderOptions): Promise<string> => (await render(document, with_)).sha256;

/** The error a render rejects with, as plain data. */
const failure = async (document: DocumentNode, with_: RenderOptions): Promise<{ code: string; message: string; details: unknown }> => {
  try {
    await render(document, with_);
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const { code, message, details } = error as RenderError;
    return { code, message, details };
  }
  throw new Error('expected the render to fail');
};

// The memory keeps and finds texts in these tests: fontkit's layout code is the published one (`textMemoryOpen`),
// read once for the file before any test watches a function of fontkit's.
beforeAll(() => {
  expect(textMemoryOpen()).toBe(true);
});

beforeEach(() => {
  fontMemory.clear();
  textMemory.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('kept texts give the same bytes', () => {
  it('renders the one-page form as pinned, cold and warm', { timeout: 60_000 }, async () => {
    expect(pinnedHash((await render(formDocument(1), { ...formOptions(), rememberText: true })).pdf)).toBe(ONE_PAGE);
    expect(textMemory.size).toBeGreaterThan(0);
    const hits = textMemory.hits;
    expect(pinnedHash((await render(formDocument(1), { ...formOptions(), rememberText: true })).pdf)).toBe(ONE_PAGE);
    expect(textMemory.hits).toBeGreaterThan(hits);
  });

  it('gives each letter the bytes it has alone, in any order, side by side, and mixed with renders that keep nothing', { timeout: 180_000 }, async () => {
    const seeds = Array.from({ length: 12 }, (_, i) => i + 1);
    const solo = new Map<number, string>();
    for (const seed of seeds) solo.set(seed, await sha(letter(seed), options()));
    expect(new Set(solo.values()).size).toBe(seeds.length);
    expect(textMemory.size).toBe(0);
    for (const order of [seeds, [...seeds].reverse(), seeds.map((_, i) => seeds[(i * 5) % seeds.length]!)]) {
      for (const seed of order) expect(await sha(letter(seed), kept())).toBe(solo.get(seed));
    }
    expect(textMemory.hits).toBeGreaterThan(textMemory.misses);
    // Started together, some with the memory and some without.
    const together = await Promise.all(seeds.map((seed, i) => sha(letter(seed), i % 3 === 0 ? options() : kept())));
    expect(together).toEqual(seeds.map((seed) => solo.get(seed)));
    // With the memory emptied between them, and without the font memory, which the text memory needs.
    clearMemory({ fonts: false });
    expect(await sha(letter(7), kept())).toBe(solo.get(7));
    expect(await sha(letter(7), kept({ rememberFonts: false }))).toBe(solo.get(7));
  });

  it('shapes far less in a render after one with the same texts', { timeout: 60_000 }, async () => {
    const proto = Object.getPrototypeOf(fontkit.create(DATA.get('Inter-Regular.ttf')!)) as { layout: (...args: unknown[]) => unknown };
    const count = async (with_: RenderOptions): Promise<number> => {
      const spy = vi.spyOn(proto, 'layout');
      try {
        await render(letter(3), with_);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const off = await count(options());
    const cold = await count(kept());
    const warm = await count(kept());
    // A text measured at two sizes is shaped once with the memory, even in its first render.
    expect(cold).toBeLessThanOrEqual(off);
    expect(cold).toBeGreaterThan(off * 0.8);
    expect(warm).toBeLessThan(off * 0.3);
    expect(await count(options())).toBe(off);
  });

  it('gives the bytes again after renders that failed, timed out, were aborted or stopped at a limit', { timeout: 120_000 }, async () => {
    const solo = await sha(letter(5), options());
    expect((await failure(letter(5), kept({ limits: { maxShapedCharacters: 300 } }))).code).toBe('LIMIT_EXCEEDED');
    expect(await sha(letter(5), kept())).toBe(solo);
    const missing = { ...letter(5), content: [...letter(5).content, paragraph(['office 中'])] };
    expect((await failure(missing, kept())).code).toBe('MISSING_GLYPH');
    expect(await sha(letter(5), kept())).toBe(solo);
    const controller = new AbortController();
    const stopped = failure(letter(6), kept({ signal: controller.signal }));
    controller.abort();
    expect((await stopped).code).toBe('ABORTED');
    expect((await failure(letter(8), kept({ timeoutMs: 1 }))).code).toBe('TIMEOUT');
    expect(await sha(letter(5), kept())).toBe(solo);
    expect(await sha(letter(6), kept())).toBe(await sha(letter(6), options()));
  });
});

describe('what a kept text is found by', () => {
  /** A book of one face, Inter Regular unless said, with the memories given. */
  const bookOf = (file = 'Inter-Regular.ttf', memories: { memory?: FontMemory; textMemory?: TextMemory } = {}): { book: FontBook; face: Face } => {
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(DATA.get(file)!) }], { memory: fontMemory, ...memories });
    return { book, face: book.face('Inter', 400, false) };
  };

  it('the features the font has: the same figures with and without them are two texts', { timeout: 60_000 }, async () => {
    const plain = (features: string[]): DocumentNode => ({ ...letter(1), content: [paragraph([text('0 1 0 2 0 3', { features })])] });
    const zero = await sha(plain(['zero']), options());
    const none = await sha(plain([]), options());
    expect(zero).not.toBe(none);
    expect(await sha(plain([]), kept())).toBe(none);
    expect(await sha(plain(['zero']), kept())).toBe(zero);
    expect(await sha(plain([]), kept())).toBe(none);
    // A feature the font does not have keys like none: it shapes alike.
    const memory = new TextMemory();
    const { book, face } = bookOf('Inter-Regular.ttf', { textMemory: memory });
    book.measure(face, 'office', 10, ['ss99']);
    book.measure(face, 'office', 12, []);
    expect([memory.size, memory.hits]).toEqual([1, 1]);
  });

  it('the font file, never its family, weight or style', { timeout: 60_000 }, async () => {
    const memory = new TextMemory();
    const widths = (file: string, textMemory?: TextMemory): number => {
      const { book, face } = bookOf(file, textMemory ? { textMemory } : {});
      return book.measure(face, 'Invoice', 10);
    };
    const regular = widths('Inter-Regular.ttf');
    const bold = widths('Inter-Bold.ttf');
    expect(bold).not.toBe(regular);
    expect(widths('Inter-Regular.ttf', memory)).toBe(regular);
    expect(widths('Inter-Bold.ttf', memory)).toBe(bold);
    expect(widths('Inter-Regular.ttf', memory)).toBe(regular);
    expect([memory.size, memory.hits]).toEqual([2, 1]);
  });

  it('the bytes of the file: the same bytes given again, in the same arrays or in new ones, find the same texts', { timeout: 60_000 }, async () => {
    const given = fonts();
    const solo = await sha(letter(9), options());
    expect(await sha(letter(9), kept({ fonts: given }))).toBe(solo);
    const { size } = textMemory;
    expect(size).toBeGreaterThan(0);
    // The same arrays again (the render takes the copies it compared with them), then new arrays of the same bytes.
    for (const again of [given, fonts(), given.map((font) => ({ ...font, data: Buffer.from(font.data) }))]) {
      const misses = textMemory.misses;
      expect(await sha(letter(9), kept({ fonts: again }))).toBe(solo);
      expect([textMemory.size, textMemory.misses]).toEqual([size, misses]);
    }
    // Two faces of one file share its texts; another file under the same family, weight and style does not.
    const regular = new Uint8Array(DATA.get('Inter-Regular.ttf')!);
    const twice: FontInput[] = [...fonts().filter((font) => !(font.family === 'Inter' && font.weight === 700)), { family: 'Inter', weight: 700, style: 'normal', data: regular }];
    const bold: DocumentNode = { ...letter(9), content: [paragraph([text('Dear customer, thank you for your order', { weight: 700 })])] };
    const plain: DocumentNode = { ...letter(9), content: [paragraph(['Dear customer, thank you for your order'])] };
    await render(plain, kept({ fonts: twice }));
    const misses = textMemory.misses;
    expect(await sha(bold, kept({ fonts: twice }))).toBe(await sha(bold, options({ fonts: twice })));
    expect(textMemory.misses).toBe(misses);
    const other = textMemory.size;
    expect(await sha(bold, kept())).toBe(await sha(bold, options()));
    expect(textMemory.size).toBeGreaterThan(other);
  });

  it('the script of a piece without one of its own', () => {
    const memory = new TextMemory();
    const { book, face } = bookOf('Inter-Regular.ttf', { textMemory: memory });
    book.measure(face, ' 2026, ', 10, [], undefined, 'grek');
    book.measure(face, ' 2026, ', 10, [], undefined, 'cyrl');
    book.measure(face, ' 2026, ', 10);
    expect(memory.size).toBe(3);
    book.measure(face, ' 2026, ', 11, [], undefined, 'grek');
    expect(memory.hits).toBe(1);
  });

  it('not the size: a text kept at one size gives its width at any other', () => {
    const memory = new TextMemory();
    const { book, face } = bookOf('Inter-Regular.ttf', { textMemory: memory });
    const { book: plain, face: plainFace } = bookOf();
    for (const size of [10, 7.5, 13, 10]) expect(book.measure(face, 'Kind regards', size)).toBe(plain.measure(plainFace, 'Kind regards', size));
    expect([memory.size, memory.hits]).toEqual([1, 2]);
  });

  it('a number for each font file that is never given twice in a process, also after the font memory dropped a file and read it again', () => {
    const input = (file: string): FontInput => ({ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(DATA.get(file)!) });
    const one = new FontMemory(1);
    const numbers: (number | undefined)[] = [];
    for (const file of ['Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-Regular.ttf', 'Inter-Bold.ttf']) numbers.push(one.open(input(file)).file);
    expect(one.misses).toBe(4);
    // Found again, a file keeps its number.
    expect(one.open(input('Inter-Bold.ttf')).file).toBe(numbers[3]);
    numbers.push(new FontMemory().open(input('Inter-Regular.ttf')).file);
    one.clear();
    numbers.push(one.open(input('Inter-Bold.ttf')).file);
    expect(numbers.every((n) => typeof n === 'number')).toBe(true);
    expect(new Set(numbers).size).toBe(numbers.length);
    // A file a memory does not keep has none, and its texts are not kept.
    expect(new FontMemory(0).open(input('Inter-Regular.ttf')).file).toBeUndefined();
    expect(new FontMemory(64, 1000).open(input('Inter-Regular.ttf')).file).toBeUndefined();
    // The text of a file read again is shaped again: a number of a file gone is never another file's.
    const memory = new TextMemory();
    const regular = new FontBook([input('Inter-Regular.ttf')], { memory: one, textMemory: memory });
    const width = regular.measure(regular.face('Inter', 400, false), 'Invoice', 10);
    const bold = new FontBook([input('Inter-Bold.ttf')], { memory: one, textMemory: memory });
    expect(bold.measure(bold.face('Inter', 400, false), 'Invoice', 10)).not.toBe(width);
    const again = new FontBook([input('Inter-Regular.ttf')], { memory: one, textMemory: memory });
    expect(again.measure(again.face('Inter', 400, false), 'Invoice', 10)).toBe(width);
    expect(memory.hits).toBe(0);
  });
});

describe('the font objects after a kept text', () => {
  type Cache = Record<string, { id: number; codePoints: number[] }>;
  /** What fontkit keeps of the glyphs it made on the face's font: their keys in order, ids and code points. */
  const glyphsOf = (face: Face): { glyphs: string[]; byCharacters: string[] } => {
    const font = face._font as unknown as { _glyphs: Cache; _glyphsByCharacters: Cache };
    const list = (cache: Cache): string[] => Object.entries(cache).map(([key, glyph]) => `${key}=${glyph.id}:${glyph.codePoints.join(',')}`);
    return { glyphs: list(font._glyphs), byCharacters: list(font._glyphsByCharacters) };
  };
  const regular = (): FontInput[] => [{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(DATA.get('Inter-Regular.ttf')!) }];

  /** Two printable characters Inter draws with one glyph, found in its character map. */
  const shared = (): [string, string] => {
    const font = fontkit.create(DATA.get('Inter-Regular.ttf')!) as Font;
    const seen = new Map<number, number>();
    for (let codePoint = 0x21; codePoint < 0x2400; codePoint += 1) {
      if (/\p{C}|\p{Z}/u.test(String.fromCodePoint(codePoint))) continue;
      const id = font.glyphForCodePoint(codePoint).id;
      if (id === 0) continue;
      const first = seen.get(id);
      if (first !== undefined) return [String.fromCodePoint(first), String.fromCodePoint(codePoint)];
      seen.set(id, codePoint);
    }
    throw new Error('no glyph for two characters');
  };

  it('holds the glyphs, with their code points, that shaping the same texts in the same order makes', () => {
    const [a, b] = shared();
    const texts: [string, string[]][] = [
      ['Invoice', []], ['10:30', []], ['2x3', []], ['->', []], [`${b}${a}`, []], ['0 1 0', ['zero']], ['Kind regards, Ms Example', []], [`x${a}`, []],
      ['office', []], ['affiliate', ['ss01']], ['well-known', []],
    ];
    const memory = new TextMemory();
    // Shaped once, in another book and another order, so that the memory holds every text.
    const first = new FontBook(regular(), { memory: fontMemory, textMemory: memory });
    for (const [t, features] of [...texts].reverse()) first.measure(first.face('Inter', 400, false), t, 10, features);
    expect(memory.size).toBe(texts.length);
    const hits = memory.hits;
    const warm = new FontBook(regular(), { memory: fontMemory, textMemory: memory });
    const plain = new FontBook(regular(), { memory: fontMemory });
    const widths: number[][] = [];
    for (const book of [warm, plain]) {
      const face = book.face('Inter', 400, false);
      const row: number[] = [];
      for (const [i, [t, features]] of texts.entries()) {
        // Glyphs made outside shaping between the texts, as the layout's checks make them.
        if (i % 3 === 1) book.has(face, b.codePointAt(0)!);
        row.push(book.measure(face, t, 10, features));
      }
      widths.push(row);
    }
    expect(memory.hits - hits).toBe(texts.length);
    expect(widths[0]).toEqual(widths[1]);
    const [w, p] = [glyphsOf(warm.face('Inter', 400, false)), glyphsOf(plain.face('Inter', 400, false))];
    expect(w.byCharacters.length).toBeGreaterThan(0);
    expect(w).toEqual(p);
  });

  it('keeps for the writer the glyph objects shaping gives', () => {
    const memory = new TextMemory();
    const first = new FontBook(regular(), { memory: fontMemory, textMemory: memory });
    first.measure(first.face('Inter', 400, false), 'Invoice 1001', 10);
    const book = new FontBook(regular(), { memory: fontMemory, textMemory: memory });
    const face = book.face('Inter', 400, false);
    book.measure(face, 'Invoice 1001', 10);
    book.keepForDrawing(face, 'Invoice 1001', 10, []);
    const run = book.keptRun(face, 'Invoice 1001', 10, [])!;
    expect(memory.hits).toBe(1);
    const font = face._font as Font & { getGlyph: (id: number, codePoints?: number[]) => unknown };
    for (const glyph of run.glyphs) expect(font.getGlyph(glyph.id, glyph.codePoints)).toBe(glyph);
    const plain = new FontBook(regular(), { memory: fontMemory });
    const plainFace = plain.face('Inter', 400, false);
    plain.measure(plainFace, 'Invoice 1001', 10);
    plain.keepForDrawing(plainFace, 'Invoice 1001', 10, []);
    const shaped = plain.keptRun(plainFace, 'Invoice 1001', 10, [])!;
    expect(run.glyphs.map((g) => [g.id, g.codePoints])).toEqual(shaped.glyphs.map((g) => [g.id, g.codePoints]));
    expect([...run.positions]).toEqual([...shaped.positions]);
  });

  it('leaves the font objects as fontkit makes them when the memory is off', () => {
    const book = new FontBook(regular(), { memory: fontMemory });
    const face = book.face('Inter', 400, false);
    book.measure(face, 'Invoice', 10);
    expect(Object.hasOwn(face._font as object, 'getGlyph')).toBe(false);
    expect(textMemory.size).toBe(0);
  });

  it('leaves the font objects of renders without the memory with no getGlyph of their own', { timeout: 60_000 }, async () => {
    const made = new Set<unknown>();
    const measure = FontBook.prototype.measure;
    vi.spyOn(FontBook.prototype, 'measure').mockImplementation(function (this: FontBook, face, ...rest) {
      made.add(face._font).add(face._draw);
      return measure.call(this, face, ...rest);
    });
    for (const with_ of [options(), options({ rememberText: false }), kept({ rememberFonts: false })]) await render(letter(1), with_);
    made.delete(undefined);
    expect(made.size).toBeGreaterThan(4);
    expect([...made].filter((font) => Object.hasOwn(font as object, 'getGlyph'))).toEqual([]);
    await render(letter(1), kept());
    expect([...made].some((font) => font !== undefined && Object.hasOwn(font as object, 'getGlyph'))).toBe(true);
  });
});

describe('what is kept', () => {
  const bookOf = (textMemory: TextMemory, file = 'Inter-Regular.ttf'): { book: FontBook; face: Face } => {
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(DATA.get(file)!) }], { memory: fontMemory, textMemory });
    return { book, face: book.face('Inter', 400, false) };
  };

  it('only a run whose glyphs spell its text in order and whose positions are whole numbers', () => {
    const memory = new TextMemory();
    const { book, face } = bookOf(memory, 'NotoSansHebrew-Regular.ttf');
    // Shaped right to left by itself: its glyphs are in the order they are drawn.
    book.measure(face, 'שלום', 10);
    expect(memory.size).toBe(0);
    book.measure(face, 'office', 10);
    expect(memory.size).toBe(1);
    const { book: inter, face: interFace } = bookOf(memory);
    const font = interFace._font as Font;
    const layout = font.layout.bind(font);
    // A position that is not a whole number, as no test font gives: not kept.
    vi.spyOn(font, 'layout').mockImplementation(((text: string, ...rest: unknown[]) => {
      const run = (layout as (...args: unknown[]) => ReturnType<Font['layout']>)(text, ...rest);
      run.positions[0]!.xAdvance += 0.5;
      return run;
    }) as Font['layout']);
    inter.measure(interFace, 'invoice', 10);
    expect(memory.size).toBe(1);
  });

  it('nothing of a text whose shaping fails, and the same error again', { timeout: 60_000 }, async () => {
    const tableAt = (data: Uint8Array, tag: string): number => {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let i = 0; i < view.getUint16(4); i += 1) {
        const at = 12 + i * 16;
        if (String.fromCharCode(...data.subarray(at, at + 4)) === tag) return view.getUint32(at + 8);
      }
      throw new Error(`no ${tag} table`);
    };
    // Every GPOS lookup of an unknown type: each fails when it is first used.
    const broken = new Uint8Array(DATA.get('Inter-Regular.ttf')!);
    const view = new DataView(broken.buffer);
    const gpos = tableAt(broken, 'GPOS');
    const list = gpos + view.getUint16(gpos + 8);
    for (let i = 0; i < view.getUint16(list); i += 1) view.setUint16(list + view.getUint16(list + 2 + i * 2), 99);
    const document: DocumentNode = { ...letter(1), content: [paragraph(['AVATAR WAVE To office'])] };
    const with_ = (more: Partial<RenderOptions>): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: broken }], ...more });
    const off = await failure(document, with_({}));
    expect(off.code).toBe('INTERNAL');
    expect(await failure(document, with_({ rememberText: true }))).toEqual(off);
    expect(textMemory.size).toBe(0);
    expect(await failure(document, with_({ rememberText: true }))).toEqual(off);
  });

  it('charges every text to maxShapedCharacters as if it were shaped, cold and warm', { timeout: 120_000 }, async () => {
    const document = letter(4);
    const passes = async (maxShapedCharacters: number, rememberText: boolean): Promise<boolean> => {
      try {
        await render(document, options({ rememberText, limits: { maxShapedCharacters } }));
        return true;
      } catch (error) {
        expect((error as RenderError).details).toEqual({ limit: 'maxShapedCharacters', value: maxShapedCharacters });
        return false;
      }
    };
    let [low, high] = [0, 100_000];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (await passes(middle, false)) high = middle;
      else low = middle + 1;
    }
    expect(low).toBeGreaterThan(500);
    textMemory.clear();
    expect(await passes(low - 1, true)).toBe(false);
    expect(await passes(low, true)).toBe(true);
    const hits = textMemory.hits;
    expect(await passes(low - 1, true)).toBe(false);
    expect(await passes(low, true)).toBe(true);
    expect(textMemory.hits).toBeGreaterThan(hits);
  });

  it('charges a text met at two sizes in one render twice, though the memory shapes it once, cold and warm', { timeout: 120_000 }, async () => {
    // The same text at two sizes in one face: the render's own widths are by size, the text memory's are not.
    const same = 'Thank you for your order of twelve notebooks and three boxes of envelopes, sent today from our office';
    const document: DocumentNode = {
      ...letter(1),
      content: [paragraph([same]), paragraph([same], { size: 14 }), paragraph(['Kind regards'], { size: 7 }), paragraph(['Kind regards'])],
    };
    const passes = async (maxShapedCharacters: number, rememberText: boolean): Promise<boolean> => {
      try {
        await render(document, options({ rememberText, limits: { maxShapedCharacters } }));
        return true;
      } catch (error) {
        expect((error as RenderError).code).toBe('LIMIT_EXCEEDED');
        expect((error as RenderError).details).toEqual({ limit: 'maxShapedCharacters', value: maxShapedCharacters });
        return false;
      }
    };
    let [low, high] = [0, 100_000];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (await passes(middle, false)) high = middle;
      else low = middle + 1;
    }
    expect(low).toBeGreaterThan(2 * same.length);
    // Cold: the render finds in the memory what it shaped at the other size.
    textMemory.clear();
    expect(await passes(low, true)).toBe(true);
    expect(textMemory.hits).toBeGreaterThan(0);
    textMemory.clear();
    expect(await passes(low - 1, true)).toBe(false);
    // Warm.
    expect(await passes(low, true)).toBe(true);
    expect(await passes(low - 1, true)).toBe(false);
    expect(await passes(low, true)).toBe(true);
  });
});

describe('a font whose layout tables list scripts but none of the default ones', () => {
  // fontkit lays a text out with the script a layout table lists for it, else with DFLT, dflt or latn; a table that
  // lists scripts but none of those keeps the script of the text laid out before. A text found in the memory is not
  // laid out, so the texts of such a font are not kept.
  const REGULAR = DATA.get('Inter-Regular.ttf')!;
  // Inter Regular lists DFLT and latn in GSUB, and DFLT, cyrl, grek and latn in GPOS.
  const NO_DEFAULT = withScriptsRenamed(REGULAR, { DFLT: 'zz00', latn: 'zz01' });
  /** Fonts whose texts are not kept: neither table lists a default script, or GSUB alone (it lists cyrl), or GPOS alone. */
  const REFUSED: [string, Uint8Array][] = [
    ['neither table', NO_DEFAULT],
    ['GSUB', withScriptsRenamed(REGULAR, { DFLT: 'cyrl', latn: 'zz01' }, ['GSUB'])],
    ['GPOS', withScriptsRenamed(REGULAR, { DFLT: 'zz00', latn: 'zz03' }, ['GPOS'])],
  ];
  /** Fonts whose texts are kept: as it is, with DFLT or latn alone, without layout tables, without script lists, with empty ones. */
  const KEPT: [string, Uint8Array][] = [
    ['Inter', new Uint8Array(REGULAR)],
    ['DFLT alone', withScriptsRenamed(REGULAR, { latn: 'zz01' })],
    ['latn alone', withScriptsRenamed(REGULAR, { DFLT: 'zz00' })],
    ['no layout tables', withTablesRenamed(REGULAR, ['GSUB', 'GPOS'])],
    ['no script lists', withScriptList(REGULAR, 'absent')],
    ['empty script lists', withScriptList(REGULAR, 'empty')],
  ];
  const GREEK = 'Αθήνα';
  const LATIN = 'AVATAR WAVE To';
  const CYRILLIC = 'Москва';
  /** With a ligature of Inter's GSUB, the arrow. */
  const ARROW = 'office -> affiliate';
  /** Each a text, then one laid out with the script of the text before it where a table lists neither. */
  const PAIRS = [[GREEK, LATIN], [CYRILLIC, ARROW]];
  const doc = (texts: string[]): DocumentNode => ({ ...letter(1), content: texts.map((t) => paragraph([t])) });
  const set = (data: Uint8Array, rememberText = false): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(data) }], rememberText });
  /** Whether a render found texts in the memory, as it must for a font whose texts are kept, and must not otherwise. */
  const expectFound = async (kept: boolean, run: () => Promise<void>): Promise<void> => {
    const hits = textMemory.hits;
    await run();
    expect(textMemory.hits > hits, 'texts found').toBe(kept);
  };

  it('gives the bytes it gives without the memory after a render of its first text, which is then found first', { timeout: 60_000 }, async () => {
    for (const [name, data, kept] of [...REFUSED.map(([n, d]) => [n, d, false] as const), ...KEPT.map(([n, d]) => [n, d, true] as const)]) {
      for (const texts of PAIRS) {
        textMemory.clear();
        const off = await sha(doc(texts), set(data));
        await render(doc(texts.slice(0, 1)), set(data, true));
        await expectFound(kept, async () => expect(await sha(doc(texts), set(data, true)), name).toBe(off));
      }
    }
  });

  it('gives the bytes it gives without the memory after a render of its last text', { timeout: 60_000 }, async () => {
    for (const [name, data, kept] of [...REFUSED.map(([n, d]) => [n, d, false] as const), ...KEPT.map(([n, d]) => [n, d, true] as const)]) {
      for (const texts of PAIRS) {
        textMemory.clear();
        const off = await sha(doc(texts), set(data));
        await render(doc(texts.slice(1)), set(data, true));
        await expectFound(kept, async () => expect(await sha(doc(texts), set(data, true)), name).toBe(off));
      }
    }
  });

  it('gives the bytes it gives without the memory in renders of its texts in alternating orders', { timeout: 120_000 }, async () => {
    const orders = [[GREEK, LATIN], [LATIN, GREEK], [GREEK, CYRILLIC, ARROW, LATIN], [ARROW, LATIN, CYRILLIC, GREEK, ARROW], [CYRILLIC, ARROW, GREEK]];
    for (const [name, data] of [...REFUSED, ...KEPT]) {
      textMemory.clear();
      const off: string[] = [];
      for (const texts of orders) off.push(await sha(doc(texts), set(data)));
      expect(new Set(off).size).toBe(orders.length);
      for (let round = 0; round < 2; round += 1) {
        for (const [i, texts] of orders.entries()) expect(await sha(doc(texts), set(data, true)), `${name}, ${round} ${i}`).toBe(off[i]);
      }
    }
  });

  it('keeps none of its texts, also when only one of its tables lists no default', { timeout: 60_000 }, async () => {
    for (const [name, data] of REFUSED) {
      for (const texts of [[GREEK, LATIN], [CYRILLIC, ARROW], [LATIN, GREEK, ARROW]]) await render(doc(texts), set(data, true));
      expect([textMemory.size, textMemory.hits], name).toEqual([0, 0]);
    }
  });

  it('still keeps the texts of a font that lists DFLT or latn, has no layout tables, or lists no script', { timeout: 60_000 }, async () => {
    for (const [name, data] of KEPT) {
      textMemory.clear();
      await render(doc([GREEK, ARROW]), set(data, true));
      expect(textMemory.size, name).toBeGreaterThan(0);
      await expectFound(true, async () => void (await render(doc([ARROW, GREEK]), set(data, true))));
    }
  });

  it('keeps nothing of a face whose layout engine is not as fontkit 3.0.0 leaves it', () => {
    type Engine = { engine?: { GSUBProcessor?: { table?: object } | null; GPOSProcessor?: { table?: object } | null } };
    const changes: ((engine: Engine) => void)[] = [
      (engine) => {
        engine.engine!.GPOSProcessor!.table = { ...engine.engine!.GPOSProcessor!.table, scriptList: {} };
      },
      (engine) => {
        delete engine.engine!.GPOSProcessor!.table;
      },
      (engine) => {
        delete engine.engine!.GSUBProcessor;
      },
      (engine) => {
        delete engine.engine;
      },
    ];
    for (const change of [...changes, undefined]) {
      const memory = new TextMemory();
      const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(REGULAR) }], { memory: fontMemory, textMemory: memory });
      const face = book.face('Inter', 400, false);
      const font = face._font as Font & { _layoutEngine: Engine };
      // Without a change, laid out by another font object, so that this one has no layout engine.
      const other = fontkit.create(REGULAR) as Font;
      const layout = (change ? font.layout.bind(font) : other.layout.bind(other)) as (...args: unknown[]) => ReturnType<Font['layout']>;
      vi.spyOn(font, 'layout').mockImplementation(((...args: unknown[]) => {
        const run = layout(...args);
        change?.(font._layoutEngine);
        return run;
      }) as Font['layout']);
      book.measure(face, 'invoice', 10);
      expect(memory.size).toBe(0);
    }
  });
});

describe('the bound of the text memory', () => {
  const inter = (): FontInput[] => [{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(DATA.get('Inter-Regular.ttf')!) }];

  /** `count` distinct texts of about `length` characters, from `seed`. */
  const textsOf = (count: number, seed: number, length = 24): string[] => {
    const next = random(seed);
    return Array.from({ length: count }, (_, i) => {
      let t = `${seed}-${i} `;
      while (t.length < length) t += WORDS[Math.floor(next() * WORDS.length)]!;
      return t;
    });
  };

  /** Measures `t` in a new book with `memory`, so that no width the book remembers answers first. */
  const measureIn = (memory: TextMemory, t: string): void => {
    const book = new FontBook(inter(), { memory: fontMemory, textMemory: memory });
    book.measure(book.face('Inter', 400, false), t, 10);
  };

  /** Shapes `count` distinct texts of about `length` characters into `memory`, from `seed`, each in a book of its own. */
  const fill = (memory: TextMemory, count: number, seed: number, length = 24): string[] => {
    const texts = textsOf(count, seed, length);
    for (const t of texts) {
      measureIn(memory, t);
      expect(memory.bytes).toBeLessThanOrEqual(memory.maxBytes);
    }
    return texts;
  };

  it('is 4,000,000 bytes, counted as 2 bytes a code unit of the key, the packed run and 320 bytes an entry', () => {
    expect(MAX_TEXT_MEMORY_BYTES).toBe(4_000_000);
    expect(textMemory.maxBytes).toBe(MAX_TEXT_MEMORY_BYTES);
    const t = 'Kind regards from our office';
    const memory = new TextMemory();
    measureIn(memory, t);
    expect(memory.size).toBe(1);
    // The glyphs of the run, as shaping gives them.
    const plain = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(DATA.get('Inter-Regular.ttf')!) }], { memory: fontMemory });
    const face = plain.face('Inter', 400, false);
    plain.measure(face, t, 10);
    plain.keepForDrawing(face, t, 10, []);
    const n = plain.keptRun(face, t, 10, [])!.glyphs.length;
    // The packed run: 5 numbers a glyph, and 2 for each call of the shaper: one for each character, one for each glyph
    // it gives, and one for the space it looks up after every text.
    const packed = 4 * (5 * n + 2 * (t.length + n + 1));
    // The key: the file's number (a few digits), the features (`[]`), no script and the text, with three separators.
    const keyLength = (memory.bytes - packed - 320) / 2 - (t.length + 2 + 3);
    expect(keyLength).toBeGreaterThanOrEqual(1);
    expect(keyLength).toBeLessThanOrEqual(6);
  });

  it('drops an unused text once two generations of other texts were kept after its last use, and never counts above its bound', () => {
    const memory = new TextMemory(40_000);
    const [early] = fill(memory, 1, 1);
    // A generation is half the bound, about 16 of these texts: each time `early` has gone into the older one, it is
    // used, moved back into the recent one, and stays.
    for (let round = 0; round < 3; round += 1) {
      fill(memory, 20, 10 + round);
      const hits = memory.hits;
      measureIn(memory, early!);
      expect(memory.hits).toBe(hits + 1);
    }
    // Two generations of other texts, and it is gone.
    const later = fill(memory, 40, 20);
    const misses = memory.misses;
    measureIn(memory, early!);
    expect(memory.misses).toBe(misses + 1);
    // The last texts are still there.
    const hits = memory.hits;
    measureIn(memory, later.at(-1)!);
    expect(memory.hits).toBe(hits + 1);
    expect(memory.bytes).toBeLessThanOrEqual(40_000);
    expect(memory.bytes).toBeGreaterThan(20_000);
  });

  it('keeps no text larger than half the bound', () => {
    const memory = new TextMemory(4_000);
    fill(memory, 1, 1, 400);
    expect(memory.size).toBe(0);
    fill(memory, 1, 1, 24);
    expect(memory.size).toBe(1);
  });

  it('is not used further by a book that kept half of it without finding a text, which measures as shaping does', () => {
    const memory = new TextMemory(40_000);
    const texts = textsOf(40, 30);
    const book = new FontBook(inter(), { memory: fontMemory, textMemory: memory });
    const plain = new FontBook(inter(), { memory: fontMemory });
    for (const t of texts) expect(book.measure(book.face('Inter', 400, false), t, 10)).toBe(plain.measure(plain.face('Inter', 400, false), t, 10));
    // The texts kept fill no more than half the bound; the first one past it is shaped and not kept, and the texts
    // after it are not looked for.
    const keptTexts = memory.size;
    expect(keptTexts).toBeGreaterThan(10);
    expect(keptTexts).toBeLessThan(texts.length);
    expect(memory.bytes * 2).toBeLessThanOrEqual(memory.maxBytes);
    expect([memory.hits, memory.misses]).toEqual([0, keptTexts + 1]);
    // A later book finds the texts kept, and keeps those after them.
    const later = new FontBook(inter(), { memory: fontMemory, textMemory: memory });
    for (const t of texts) expect(later.measure(later.face('Inter', 400, false), t, 10)).toBe(plain.measure(plain.face('Inter', 400, false), t, 10));
    expect(memory.hits).toBe(keptTexts);
    expect(memory.size).toBeGreaterThan(keptTexts);
  });

  it('is counted again from each text a book finds, so that a book that finds texts goes on keeping and looking up', () => {
    const memory = new TextMemory(40_000);
    const [found, ...texts] = textsOf(21, 32);
    // An earlier book keeps one text.
    measureIn(memory, found!);
    const first = memory.bytes;
    // Less than half the bound kept, then that text found, then as much again: more than half in all, less since.
    const book = new FontBook(inter(), { memory: fontMemory, textMemory: memory });
    const face = book.face('Inter', 400, false);
    for (const t of texts.slice(0, 10)) book.measure(face, t, 10);
    book.measure(face, found!, 10);
    for (const t of texts.slice(10)) book.measure(face, t, 10);
    expect((memory.bytes - first) * 2).toBeGreaterThan(memory.maxBytes);
    // Every text was looked up, and every new one kept.
    expect([memory.hits, memory.misses, memory.size]).toEqual([1, 1 + texts.length, 1 + texts.length]);
  });

  it('gives the bytes of shaping every text to a document with more text than it holds, render after render', { timeout: 120_000 }, async () => {
    const next = random(31);
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const word = (): string => Array.from({ length: 2 + Math.floor(next() * 9) }, () => letters[Math.floor(next() * 26)]).join('');
    const document: DocumentNode = {
      meta: { title: 'Distinct words', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
      page: { ...A4, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
      style: { font: 'Inter', size: 10 },
      content: Array.from({ length: 300 }, () => paragraph([Array.from({ length: 90 }, word).join(' ') + '.'])),
    };
    const shaped = await sha(document, options());
    expect(await sha(document, kept())).toBe(shaped);
    // The first render kept about half the bound and no more; the next one finds the texts it kept.
    expect(textMemory.bytes * 2).toBeLessThanOrEqual(MAX_TEXT_MEMORY_BYTES);
    expect(textMemory.bytes * 4).toBeGreaterThan(MAX_TEXT_MEMORY_BYTES);
    const firstKept = textMemory.size;
    expect(await sha(document, kept())).toBe(shaped);
    expect(textMemory.hits).toBe(firstKept);
    for (let round = 0; round < 3; round += 1) {
      expect(await sha(document, kept())).toBe(shaped);
      expect(textMemory.bytes).toBeLessThanOrEqual(MAX_TEXT_MEMORY_BYTES);
    }
  });

  it('stays within its bound over many letters', { timeout: 180_000 }, async () => {
    for (let seed = 100; seed < 130; seed += 1) {
      await render(letter(seed), kept());
      expect(textMemory.bytes).toBeLessThanOrEqual(MAX_TEXT_MEMORY_BYTES);
    }
    expect(textMemory.size).toBeGreaterThan(100);
  });
});

describe('the text memory is off unless asked for, and emptied when asked', () => {
  it('keeps and uses nothing by default, with rememberText false, and with rememberFonts false', { timeout: 60_000 }, async () => {
    await render(letter(1), options());
    await render(letter(1), options({ rememberText: false }));
    await render(letter(1), kept({ rememberFonts: false }));
    expect(textMemory.size).toBe(0);
    await render(letter(1), kept());
    const { size, hits, misses } = textMemory;
    expect(size).toBeGreaterThan(0);
    await render(letter(1), options());
    expect([textMemory.size, textMemory.hits, textMemory.misses]).toEqual([size, hits, misses]);
  });

  it('once emptied, holds nothing, and the memory in use drops by about what it counted', { timeout: 120_000 }, async () => {
    const script = fileURLToPath(new URL('./support/text-memory-heap.ts', import.meta.url));
    const flags = process.features.typescript ? ['--no-warnings'] : ['--no-warnings', '--experimental-strip-types'];
    const output = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [...flags, '--expose-gc', script], { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stderr}`));
        else resolve(stdout);
      });
    });
    interface Memory {
      heap: number;
      buffers: number;
    }
    const report = JSON.parse(output.trim().split('\n').pop()!) as {
      renders: number; entries: number; counted: number; most: number; maxBytes: number; entriesAfter: number; bytesAfter: number; fontsKept: number;
      before: Memory; full: Memory; emptied: Memory;
    };
    const total = (m: Memory): number => m.heap + m.buffers;
    const dropped = total(report.full) - total(report.emptied);
    console.info(`text memory: ${report.entries} texts of ${report.renders} letters counted ${(report.counted / 1e6).toFixed(2)} MB; memory in use ${(total(report.before) / 1e6).toFixed(2)}, full ${(total(report.full) / 1e6).toFixed(2)}, emptied ${(total(report.emptied) / 1e6).toFixed(2)} MB (heap and array buffers)`);
    expect(report.counted).toBeGreaterThan(report.maxBytes * 0.5);
    expect(report.most).toBeLessThanOrEqual(report.maxBytes);
    expect([report.entriesAfter, report.bytesAfter]).toEqual([0, 0]);
    expect(report.fontsKept).toBeGreaterThan(0);
    // The count is an upper bound of what the texts hold (measured 0.99 of it here), and emptying gives back most of
    // it; the margin above is the noise of the collections.
    expect(dropped).toBeGreaterThan(report.counted * 0.6);
    expect(dropped).toBeLessThan(report.counted * 1.05);
  });

  it('is emptied by clearMemory, with the fonts or without them', { timeout: 60_000 }, async () => {
    await render(letter(2), kept());
    expect(textMemory.size).toBeGreaterThan(0);
    clearMemory({ fonts: false });
    expect([textMemory.size, textMemory.bytes]).toEqual([0, 0]);
    expect(fontMemory.size).toBeGreaterThan(0);
    await render(letter(2), kept());
    expect(textMemory.size).toBeGreaterThan(0);
    clearMemory();
    expect([textMemory.size, textMemory.bytes, fontMemory.size]).toEqual([0, 0, 0]);
  });
});

describe('nothing of a kept text can be read', () => {
  /** Words that only the earlier renders hold. */
  const SECRET = ['Quillfeather', 'Marrowdale', 'Thistlewick', 'Brannoch', 'Ellingsworth-Vane'];
  const secretLetter = (i: number): DocumentNode => ({
    ...letter(i),
    content: [paragraph([`Dear Mr ${SECRET[i % SECRET.length]}, your account ${SECRET[(i + 2) % SECRET.length]} 7731 is ${SECRET[(i + 3) % SECRET.length]}.`]), ...letter(i).content],
  });

  it('is in no error, message or details of a later render, with the memory full of other texts', { timeout: 120_000 }, async () => {
    for (let i = 0; i < 10; i += 1) await render(secretLetter(i), kept());
    expect(textMemory.size).toBeGreaterThan(0);
    const page = { ...A4, margins: { top: 56, right: 56, bottom: 56, left: 56 } };
    const meta = { title: 'Refused', author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' };
    // A few refusals of its own, then the documents of the text checks' tests (in their font sets), most refused.
    const refused: [DocumentNode, RenderOptions][] = [
      [{ meta, page, style: { font: 'Inter', size: 10 }, content: [paragraph(['Dear Mr office 中'])] }, options()],
      [{ meta, page, style: { font: 'Inter', size: 10 }, content: [paragraph(['Dear Mr \u{e000}'])] }, options()],
      [{ meta, page, style: { font: 'Inter', size: 10 }, content: [paragraph([text('Dear Mr', { weight: 300 as never })])] }, options()],
      [{ meta, page, style: { font: 'Missing', size: 10 }, content: [paragraph(['Dear Mr'])] }, options()],
      [secretLetter(1), options({ limits: { maxShapedCharacters: 20 } })],
      [secretLetter(2), options({ limits: { maxItems: 3 } })],
      [{ meta, page, style: { font: 'Inter', size: 10 }, content: [table({ columns: [{ width: 2_000 }], rows: [[paragraph(['Dear Mr'])]] })] }, options()],
      [{ meta, page, style: { font: 'Inter', size: 10 }, content: [paragraph(['Dear Mr'])] }, options({ fonts: [] })],
    ];
    const sets = new Map<string, FontInput[]>([['', fonts()]]);
    for (const item of generateItems(TEXT_CHECK_SEED, 1_200)) {
      refused.push([item.document, item.renderOptions]);
      sets.set(item.variant, item.renderOptions.fonts);
    }
    // The memory filled to its bound, in both generations, with texts in every face of those renders, each with a
    // mark of its own (`MARK` and a number), and filled again every 300 renders.
    const MARK = 'Vexkolq';
    // Books of their own for each filling: a book that has kept half the bound without finding a text keeps no more,
    // and every mark is new. A filling that has not reached the bound after `MAX_MARKS` marks stops, and fails below.
    const booksOf = (): { book: FontBook; face: Face }[] =>
      [...sets.values()].flatMap((inputs) => {
        const book = new FontBook(inputs, { memory: fontMemory, textMemory });
        return inputs.map((input) => ({ book, face: book.face(input.family, input.weight, input.style === 'italic') }));
      });
    const MAX_MARKS = 20_000;
    let marked = 0;
    const fill = (): void => {
      const faces = booksOf();
      for (let k = 0; k < MAX_MARKS && textMemory.bytes <= MAX_TEXT_MEMORY_BYTES - 20_000; k += 1) {
        const { book, face } = faces[marked % faces.length]!;
        marked += 1;
        book.measure(face, `${MARK}${marked.toString(36)} Dear Ms Rivera, thank you for your order`, 10);
      }
    };
    let errors = 0;
    for (const [i, [document, without]] of refused.entries()) {
      if (i % 300 === 0) {
        fill();
        expect(textMemory.bytes).toBeGreaterThan(MAX_TEXT_MEMORY_BYTES - 20_000);
      }
      let error: { code: string; message: string; details: unknown } | undefined;
      try {
        await render(document, { ...without, rememberText: true });
      } catch (thrown) {
        expect(thrown).toBeInstanceOf(RenderError);
        const { code, message, details } = thrown as RenderError;
        error = { code, message, details };
      }
      if (error === undefined) continue;
      errors += 1;
      const said = `${error.message} ${JSON.stringify(error.details)}`;
      for (const word of [...SECRET, MARK]) expect(said).not.toContain(word);
      // The same error without the memory.
      expect(await failure(document, without)).toEqual(error);
    }
    expect(errors).toBeGreaterThan(700);
    expect(marked).toBeGreaterThan(2_000);
  });

  it('is not exported, and no export returns it', () => {
    for (const name of Object.keys(entry)) expect(name.toLowerCase()).not.toContain('textmemory');
    expect(Object.keys(entry)).not.toContain('fontMemory');
    expect(clearMemory()).toBeUndefined();
  });
});
