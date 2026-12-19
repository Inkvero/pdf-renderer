// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Parsed fonts kept across renders: the same bytes as without them, keyed by the bytes, bounded, safe when
// renders fail or run at the same time, with the limits and errors of a render unchanged, and faster.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { FontBook, FontMemory, KNOWN_FONT_FIELDS, MAX_KEPT_FONTS, MAX_KEPT_FONT_BYTES, fontMemory, isKeepable } from '../src/fonts.ts';
import { RenderError, paragraph, render, text } from '../src/index.ts';
import type { DocumentNode, FontInput, RenderOptions } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';
import { formDocument, formFonts, formOptions, formWords } from './support/form.ts';
import { random } from './support/generated-text.ts';
import { pinnedHash } from './support/pinned.ts';

/**
 * The pinned bytes of the two forms, as 0.5.0 wrote them before fonts were kept; the long one with
 * a piece without letters shaped with the script of the text around it, and with a line holding only a character
 * from a fallback font placed by the metrics of the font of its text; both with a space at the end of each line that a
 * newline ends.
 */
const ONE_PAGE = '64032d2bb134f02f09318c07ebe5f266d2746d44db9f33951a3cf9ce6fc11cda';
const LONG = '553bed90e728e921bdf7c94ab0ef3b39bc493db82e643b3f3e928f1f97947288';

const run = async (document: DocumentNode, options: RenderOptions): Promise<string> => pinnedHash((await render(document, options)).pdf);

/** The error a render rejects with, as plain data. */
const failure = async (document: DocumentNode, options: RenderOptions): Promise<{ code: string; message: string; details: unknown }> => {
  try {
    await render(document, options);
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const { code, message, details } = error as RenderError;
    return { code, message, details };
  }
  throw new Error('expected the render to fail');
};

/** A short letter in the form's fonts, different for each seed: other words, ligatures, figures and ticks. */
const letter = (seed: number): DocumentNode => {
  const next = random(seed);
  const words = (n: number): string => formWords(n, next);
  return {
    meta: { title: `Brief ${seed}`, author: 'Stadtbibliothek Beispielstadt', lang: 'de', creationDate: '2026-12-01' },
    page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 10 },
    content: [
      paragraph([text(`Office fifty ${seed}: `, { weight: 700 }), words(20 + seed * 7)]),
      paragraph([text(`${(seed * 1234.5).toFixed(2)} EUR `, { features: ['tnum'] }), text(words(12), { italic: true }), ` ☐ ${words(3)} ✔`]),
      paragraph([text(words(15 + seed), { weight: 600 })]),
    ],
  };
};

beforeEach(() => {
  fontMemory.clear();
});

describe('kept fonts give the same bytes', () => {
  it('renders the one-page form as pinned, the first time, again, and with the memory off', { timeout: 60_000 }, async () => {
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    expect(fontMemory.size).toBe(5);
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    expect(fontMemory.hits).toBeGreaterThanOrEqual(5);
    expect(await run(formDocument(1), { ...formOptions(), rememberFonts: false })).toBe(ONE_PAGE);
  });

  it('renders the 30-page form as pinned, the first time, again, and with the memory off', { timeout: 120_000 }, async () => {
    const first = await render(formDocument(30), formOptions());
    expect(first.pageCount).toBe(30);
    expect(pinnedHash(first.pdf)).toBe(LONG);
    expect(await run(formDocument(30), formOptions())).toBe(LONG);
    expect(await run(formDocument(30), { ...formOptions(), rememberFonts: false })).toBe(LONG);
  });

  it('gives document X its bytes again after document Y was rendered with the same fonts', { timeout: 60_000 }, async () => {
    const y = letter(3);
    const ySolo = await run(y, { ...formOptions(), rememberFonts: false });
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    expect(await run(y, formOptions())).toBe(ySolo);
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    expect(await run(y, formOptions())).toBe(ySolo);
  });

  it('gives 8 renders at the same time in the same fonts the bytes each has alone', { timeout: 120_000 }, async () => {
    const documents = [formDocument(1), ...Array.from({ length: 7 }, (_, i) => letter(i + 1))];
    const solo: string[] = [];
    for (const document of documents) solo.push(await run(document, { ...formOptions(), rememberFonts: false }));
    expect(new Set(solo).size).toBe(8);
    expect(solo[0]).toBe(ONE_PAGE);
    // Started together with nothing kept, then again with every font kept.
    expect(await Promise.all(documents.map((document) => run(document, formOptions())))).toEqual(solo);
    expect(fontMemory.size).toBe(5);
    expect(await Promise.all(documents.map((document) => run(document, formOptions())))).toEqual(solo);
    // And mixed with renders that keep nothing.
    expect(
      await Promise.all(documents.map((document, i) => run(document, { ...formOptions(), rememberFonts: i % 2 === 0 }))),
    ).toEqual(solo);
  });
});

describe('kept fonts are found by their bytes', () => {
  it('finds the same bytes in another array, a Buffer or a view into a larger one', { timeout: 60_000 }, async () => {
    await render(formDocument(1), formOptions());
    expect(fontMemory.misses).toBe(5);
    const regular = loadFont('Inter-Regular.ttf');
    const larger = new Uint8Array(regular.length + 16);
    larger.set(regular, 8);
    for (const data of [new Uint8Array(regular), Buffer.from(regular), larger.subarray(8, 8 + regular.length)]) {
      const fonts = formFonts();
      fonts[0] = { ...fonts[0]!, data };
      expect(await run(formDocument(1), formOptions(fonts))).toBe(ONE_PAGE);
    }
    expect(fontMemory.misses).toBe(5);
    expect(fontMemory.size).toBe(5);
  });

  it('never takes one file for another of the same family, weight and style', { timeout: 60_000 }, async () => {
    const document = letter(5);
    const as400 = (file: string): FontInput[] => {
      const fonts = formFonts();
      fonts[0] = { ...fonts[0]!, data: loadFont(file) };
      return fonts;
    };
    const regularSolo = await run(document, { ...formOptions(as400('Inter-Regular.ttf')), rememberFonts: false });
    const boldSolo = await run(document, { ...formOptions(as400('Inter-Bold.ttf')), rememberFonts: false });
    expect(boldSolo).not.toBe(regularSolo);
    expect(await run(document, formOptions(as400('Inter-Regular.ttf')))).toBe(regularSolo);
    expect(await run(document, formOptions(as400('Inter-Bold.ttf')))).toBe(boldSolo);
    expect(await run(document, formOptions(as400('Inter-Regular.ttf')))).toBe(regularSolo);
  });

  it('is not changed by the caller changing the font bytes after a render', { timeout: 60_000 }, async () => {
    const fonts = formFonts();
    expect(await run(formDocument(1), formOptions(fonts))).toBe(ONE_PAGE);
    // The render kept its own copy: the caller's arrays are overwritten in place.
    for (const font of fonts) font.data.fill(0x41, 0, Math.min(font.data.length, 4096));
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    // The changed bytes are another file: read and refused, as without the memory.
    const changed = await failure(formDocument(1), formOptions(fonts));
    expect(changed.code).toBe('DOCUMENT_INVALID');
    expect(await failure(formDocument(1), { ...formOptions(fonts), rememberFonts: false })).toEqual(changed);
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
  });
});

describe('the bound of the font memory', () => {
  const files = ['Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-Italic.ttf'];
  const input = (file: string): FontInput => ({ family: 'Inter', weight: 400, style: 'normal', data: loadFont(file) });

  it('keeps at least the fonts of one render, and at most a fixed number', () => {
    expect(MAX_KEPT_FONTS).toBe(64);
    expect(MAX_KEPT_FONT_BYTES).toBe(16_000_000);
    expect(fontMemory.maxFonts).toBe(MAX_KEPT_FONTS);
    expect(fontMemory.maxBytes).toBe(MAX_KEPT_FONT_BYTES);
  });

  it('forgets the font used least recently past its number of fonts', () => {
    const memory = new FontMemory(2);
    const [a, b, c] = files.map(input) as [FontInput, FontInput, FontInput];
    memory.open(a);
    memory.open(b);
    memory.open(a);
    memory.open(c);
    expect(memory.size).toBe(2);
    expect(memory.misses).toBe(3);
    memory.open(a);
    memory.open(c);
    expect(memory.misses).toBe(3);
    memory.open(b);
    expect(memory.misses).toBe(4);
    expect(memory.size).toBe(2);
  });

  it('forgets the fonts used least recently past its bytes, and keeps no file larger than all of them', () => {
    const [a, b, c] = files.map(input) as [FontInput, FontInput, FontInput];
    const memory = new FontMemory(64, 2 * Math.max(a.data.length, b.data.length, c.data.length));
    memory.open(a);
    memory.open(b);
    expect(memory.size).toBe(2);
    memory.open(c);
    expect(memory.bytes).toBeLessThanOrEqual(memory.maxBytes);
    expect(memory.size).toBe(2);
    const small = new FontMemory(64, 1000);
    expect(small.open(a).font.unitsPerEm).toBe(2048);
    expect(small.size).toBe(0);
    expect(small.bytes).toBe(0);
    const none = new FontMemory(0);
    none.open(a);
    expect(none.size).toBe(0);
  });

  it('keeps fonts of no other format than plain TrueType and OpenType, and nothing that was refused', () => {
    const memory = new FontMemory();
    expect(() => memory.open(input('InterVariable.ttf'))).toThrow(RenderError);
    expect(() => memory.open({ ...input('Inter-Regular.ttf'), data: new Uint8Array(4_000).fill(7) })).toThrow(RenderError);
    expect(memory.size).toBe(0);
  });
});

describe('what the font memory keeps', () => {
  type Inner = Font & Record<string, unknown>;

  it('keeps no glyph, layout or character map of any render: each use gets its own font object', { timeout: 120_000 }, async () => {
    await render(formDocument(30), formOptions());
    await render(letter(2), formOptions());
    const kept = fontMemory.kept() as Inner[];
    expect(kept).toHaveLength(5);
    for (const font of kept) {
      expect(Object.keys(font._glyphs as object)).toHaveLength(0);
      expect(Object.keys(font._glyphsByCharacters as object)).toHaveLength(0);
      for (const name of ['_layoutEngine', '_cmapProcessor', 'characterSet', '_getMetrics', 'bbox']) expect(Object.hasOwn(font, name)).toBe(false);
    }
    // Two books of the same fonts share the tables, and nothing else that fontkit fills while it works.
    const one = new FontBook(formFonts(), { memory: fontMemory });
    const two = new FontBook(formFonts(), { memory: fontMemory });
    const a = one.face('Inter', 400, false);
    const b = two.face('Inter', 400, false);
    const [fa, fb, da] = [a._font, b._font, a._draw] as Inner[];
    expect(fa).not.toBe(fb);
    expect(da).not.toBe(fa);
    expect(fa!._tables).toBe(fb!._tables);
    expect(fa!._glyphs).not.toBe(fb!._glyphs);
    one.measure(a, 'Office', 10);
    expect(Object.keys(fb!._glyphs as object)).toHaveLength(0);
    expect(Object.hasOwn(fb!, '_layoutEngine')).toBe(false);
  });

  it('is used by a font book only when given one', () => {
    const memory = new FontMemory();
    new FontBook(formFonts());
    expect(fontMemory.size).toBe(0);
    const book = new FontBook(formFonts(), { memory });
    expect(memory.size).toBe(5);
    expect(book.face('Inter', 400, false)._draw).toBeDefined();
    // Drawn from the checked font object also without the memory, so that embedding reads it as the layout did.
    expect(new FontBook(formFonts()).face('Inter', 400, false)._draw).toBeDefined();
  });
});

describe('fonts that can be kept', () => {
  const read = (file: string): Font => fontkit.create(loadFont(file)) as Font;

  it('has exactly the known own fields on every test font, besides a getter for each table', () => {
    for (const file of ['Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-Italic.ttf', 'Inter-SemiBold.ttf', 'Inter-BoldItalic.ttf', 'DejaVuSansMono.ttf']) {
      const font = read(file);
      const properties = Object.getOwnPropertyDescriptors(font);
      const fields = Object.keys(properties).filter((name) => properties[name]!.get === undefined);
      const getters = Object.keys(properties).filter((name) => properties[name]!.get !== undefined);
      expect(fields.sort()).toEqual([...KNOWN_FONT_FIELDS].sort());
      for (const name of getters) expect(Object.hasOwn(font.directory.tables, name)).toBe(true);
      expect(isKeepable(font)).toBe(true);
    }
  });

  it('keeps no font with an own property it does not know, or with tables or glyphs already read', () => {
    const cached = read('Inter-Regular.ttf');
    (cached as unknown as Record<string, unknown>)._cache = {};
    expect(isKeepable(cached)).toBe(false);
    const symbol = read('Inter-Regular.ttf');
    (symbol as unknown as Record<symbol, unknown>)[Symbol('cache')] = {};
    expect(isKeepable(symbol)).toBe(false);
    const used = read('Inter-Regular.ttf');
    void used.unitsPerEm;
    expect(isKeepable(used)).toBe(false);
    const glyphs = read('Inter-Regular.ttf');
    glyphs.glyphForCodePoint(0x41);
    expect(isKeepable(glyphs)).toBe(false);
    const missing = read('Inter-Regular.ttf');
    delete (missing as unknown as Record<string, unknown>)._glyphsByCharacters;
    expect(isKeepable(missing)).toBe(false);
  });
});

describe('the option rememberFonts', () => {
  it('keeps and uses nothing when false', { timeout: 60_000 }, async () => {
    await render(formDocument(1), { ...formOptions(), rememberFonts: false });
    expect(fontMemory.size).toBe(0);
    await render(formDocument(1), formOptions());
    const { hits, misses } = fontMemory;
    await render(formDocument(1), { ...formOptions(), rememberFonts: false });
    expect([fontMemory.hits, fontMemory.misses]).toEqual([hits, misses]);
    await render(formDocument(1), { ...formOptions(), rememberFonts: true });
    expect(fontMemory.hits).toBe(hits + 5);
  });

  it('must be true or false, and a misspelt key is still refused', { timeout: 60_000 }, async () => {
    const wrong = await failure(formDocument(1), { ...formOptions(), rememberFonts: 'yes' as unknown as boolean });
    expect(wrong).toEqual({
      code: 'DOCUMENT_INVALID',
      message: 'options.rememberFonts: must be true or false',
      details: { path: 'options.rememberFonts' },
    });
    const misspelt = await failure(formDocument(1), { ...formOptions(), rememberFont: false } as RenderOptions);
    expect(misspelt.details).toEqual({ path: 'options.rememberFont' });
    // null is refused, as it is for the other options.
    expect(await failure(formDocument(1), { ...formOptions(), rememberFonts: null as unknown as boolean })).toEqual(wrong);
    expect((await failure(formDocument(1), { ...formOptions(), timeoutMs: null as unknown as number })).details).toEqual({ path: 'options.timeoutMs' });
  });

  it('is absent when set to undefined, as the other options are', { timeout: 60_000 }, async () => {
    const options = { ...formOptions(), rememberFonts: undefined, timeoutMs: undefined, signal: undefined, limits: undefined, fallbackFonts: undefined };
    expect(await run(formDocument(1), { ...options, fallbackFonts: ['Mono'] })).toBe(ONE_PAGE);
    expect(fontMemory.size).toBe(5);
  });
});

describe('a render that stops leaves the kept fonts usable', () => {
  it('after a limit, a time limit and an abort, the next renders give their bytes', { timeout: 120_000 }, async () => {
    const limit = await failure(formDocument(30), { ...formOptions(), limits: { maxShapedCharacters: 2_000 } });
    expect(limit.code).toBe('LIMIT_EXCEEDED');
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    const timeout = await failure(formDocument(30), { ...formOptions(), timeoutMs: 40 });
    expect(timeout.code).toBe('TIMEOUT');
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    const controller = new AbortController();
    const stopped = failure(formDocument(30), { ...formOptions(), signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    expect((await stopped).code).toBe('ABORTED');
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    expect(await run(formDocument(30), formOptions())).toBe(LONG);
  });
});

describe('limits and errors with kept fonts', () => {
  it('counts shaped characters as without the memory, for the first render and for later ones', { timeout: 120_000 }, async () => {
    const document = formDocument(1);
    const passes = async (maxShapedCharacters: number, rememberFonts: boolean): Promise<boolean> => {
      try {
        await render(document, { ...formOptions(), rememberFonts, limits: { maxShapedCharacters } });
        return true;
      } catch (error) {
        expect((error as RenderError).details).toEqual({ limit: 'maxShapedCharacters', value: maxShapedCharacters });
        return false;
      }
    };
    // The least limit the form passes, found without the memory.
    let [low, high] = [0, 100_000];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (await passes(middle, false)) high = middle;
      else low = middle + 1;
    }
    expect(low).toBeGreaterThan(1_000);
    fontMemory.clear();
    expect(await passes(low - 1, true)).toBe(false);
    fontMemory.clear();
    expect(await passes(low, true)).toBe(true);
    expect(await passes(low - 1, true)).toBe(false);
    expect(await passes(low, true)).toBe(true);
    expect(fontMemory.hits).toBeGreaterThan(0);
  });

  it('refuses a variable font, a broken file, a missing face, a face twice and a bad fallback alike with and without it', { timeout: 120_000 }, async () => {
    const document = formDocument(1);
    const replaced = (data: Uint8Array): FontInput[] => {
      const fonts = formFonts();
      fonts[1] = { ...fonts[1]!, data };
      return fonts;
    };
    const cases: RenderOptions[] = [
      formOptions(replaced(loadFont('InterVariable.ttf'))),
      formOptions(replaced(loadFont('Inter-SemiBold.ttf').subarray(0, 5_000))),
      formOptions(replaced(new Uint8Array(4_000).fill(7))),
      formOptions(formFonts().filter((font) => font.weight !== 700)),
      formOptions([...formFonts(), formFonts()[0]!]),
      { ...formOptions(), fallbackFonts: ['Symbols'] },
    ];
    for (const options of cases) {
      const off = await failure(document, { ...options, rememberFonts: false });
      fontMemory.clear();
      expect(await failure(document, options)).toEqual(off);
      expect(await failure(document, options)).toEqual(off);
      // With the other fonts already kept.
      await render(document, formOptions());
      expect(await failure(document, options)).toEqual(off);
    }
  });
});

describe('a font broken past what reading it checks', () => {
  /** Offset of a table of the file. */
  const tableAt = (data: Uint8Array, tag: string): number => {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < view.getUint16(4); i += 1) {
      const at = 12 + i * 16;
      if (String.fromCharCode(...data.subarray(at, at + 4)) === tag) return view.getUint32(at + 8);
    }
    throw new Error(`no ${tag} table`);
  };
  /** The head table moved past the end of the file in the table directory. */
  const headGone = (source: Uint8Array): Uint8Array => {
    const data = new Uint8Array(source);
    const view = new DataView(data.buffer);
    const head = tableAt(data, 'head');
    for (let i = 0; i < view.getUint16(4); i += 1) if (view.getUint32(12 + i * 16 + 8) === head) view.setUint32(12 + i * 16 + 8, data.length + 1000);
    return data;
  };
  /** Every GPOS lookup of an unknown type: the table is read, and each lookup fails when it is first used. */
  const gposBroken = (source: Uint8Array): Uint8Array => {
    const data = new Uint8Array(source);
    const view = new DataView(data.buffer);
    const gpos = tableAt(data, 'GPOS');
    const list = gpos + view.getUint16(gpos + 8);
    for (let i = 0; i < view.getUint16(list); i += 1) view.setUint16(list + view.getUint16(list + 2 + i * 2), 99);
    return data;
  };
  const document: DocumentNode = {
    meta: { title: 'Kaputt', author: 'Stadtbibliothek Beispielstadt', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 10 },
    content: [paragraph(['AVATAR WAVE To office']), paragraph([text('AVATAR 1/2', { weight: 700, features: ['tnum'] })])],
  };

  it('is kept once accepted, and fails alike on the first render, a later one and without the memory', { timeout: 60_000 }, async () => {
    for (const broken of [gposBroken]) {
      const fonts = (): FontInput[] => {
        const list = formFonts();
        list[0] = { ...list[0]!, data: broken(loadFont('Inter-Regular.ttf')) };
        return list;
      };
      const off = await failure(document, { ...formOptions(fonts()), rememberFonts: false });
      // As in 0.5.0: fontkit fails where it reads the broken table, which is a defect of the file.
      expect(off.code).toBe('INTERNAL');
      fontMemory.clear();
      expect(await failure(document, formOptions(fonts()))).toEqual(off);
      // The broken file was accepted when it was read, so it is kept: the second render finds it.
      expect(fontMemory.size).toBeGreaterThanOrEqual(1);
      expect(await failure(document, formOptions(fonts()))).toEqual(off);
      expect(fontMemory.hits).toBeGreaterThanOrEqual(1);
      // The whole fonts give their bytes after it.
      expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
    }
  });

  it('is refused where it is read when a table lies past the end of the file, alike with and without the memory', { timeout: 60_000 }, async () => {
    const fonts = (): FontInput[] => {
      const list = formFonts();
      list[0] = { ...list[0]!, data: headGone(loadFont('Inter-Regular.ttf')) };
      return list;
    };
    const off = await failure(document, { ...formOptions(fonts()), rememberFonts: false });
    expect(off).toEqual({
      code: 'DOCUMENT_INVALID',
      message: 'Font "Inter" cannot be used: the table "head" passes the end of the file.',
      details: { family: 'Inter', reason: 'the table "head" passes the end of the file' },
    });
    fontMemory.clear();
    expect(await failure(document, formOptions(fonts()))).toEqual(off);
    expect(await failure(document, formOptions(fonts()))).toEqual(off);
    expect(await run(formDocument(1), formOptions())).toBe(ONE_PAGE);
  });
});

describe('work of renders with kept fonts', () => {
  /**
   * The bytes of font tables fontkit decodes in a render (its `_decodeTable`, on the prototype every font from a
   * file shares): the reading of a font file that a kept font saves. Counted, not timed.
   */
  const decoded = async (rememberFonts: boolean, forget: boolean): Promise<number> => {
    if (forget) fontMemory.clear();
    const proto = Object.getPrototypeOf(fontkit.create(formFonts()[0]!.data as Buffer)) as { _decodeTable: (table: { length: number }) => unknown };
    const decode = proto._decodeTable;
    let bytes = 0;
    const spy = vi.spyOn(proto, '_decodeTable').mockImplementation(function (this: unknown, table: { length: number }) {
      bytes += table.length;
      return decode.call(this, table);
    });
    try {
      await render(formDocument(1), { ...formOptions(), rememberFonts });
    } finally {
      spy.mockRestore();
    }
    return bytes;
  };

  it('reads at most 0.6 times the font tables of its first render, and of a render without the memory, for the one-page form again', { timeout: 120_000 }, async () => {
    const first = await decoded(true, true);
    const again = await decoded(true, false);
    const offFirst = await decoded(false, true);
    const offAgain = await decoded(false, false);
    console.log(`one-page form, bytes of font tables read: first ${first}, again ${again}; without the memory ${offFirst} and ${offAgain}`);
    expect(first).toBeGreaterThan(0);
    // Without the memory every render reads what a first one does.
    expect(offAgain).toBe(offFirst);
    expect(again).toBeLessThanOrEqual(first * 0.6);
    expect(again).toBeLessThanOrEqual(offAgain * 0.6);
  });
});
