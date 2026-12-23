// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A glyph's path is made only where it is used (the subset of a CFF font asks for each glyph it writes), and counted
// against the memory the fonts may take while it is alive: before it is made, given back once it is handed over. The
// glyph objects themselves are counted for what they hold. Where fontkit's code is not the code this rests on, each
// path stays counted with its glyph object, as kept.

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as fontkit from 'fontkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FontBook, fingerprint } from '../src/fonts.ts';
import { FONTKIT_PATH_CODE } from '../src/font-guard.ts';
import { CHARGES } from '../src/font-limits.ts';
import { FontSession } from '../src/font-reader.ts';
import { clearMemory, render, RenderError } from '../src/index.ts';
import type { DocumentNode, FontInput, RenderOptions } from '../src/index.ts';
import { manyGlyphsFont, subroutinesFont } from './support/cff-font.ts';
import { glyphCount, glyphOf, withSpacedGlyphs } from './support/font-build.ts';
import { loadFont } from './support/fixtures.ts';

const FIRST = 0x4e00;
const INTER = loadFont('Inter-Regular.ttf');
const counts = globalThis as { __fontCounts?: { programs?: number; charge?: number } };
const inter = (): FontInput[] => [{ family: 'Inter', weight: 400, style: 'normal', data: INTER }];

const documentOf = (family: string, text: string, size = 4): DocumentNode => ({
  meta: {
    title: 'Seeds',
    author: 'Example Garden Supply',
    lang: 'zh',
    creationDate: '2026-12-01',
  },
  page: {
    width: 595,
    height: 842,
    margins: { top: 40, right: 40, bottom: 40, left: 40 },
  },
  style: { font: family, size },
  content: [{ type: 'paragraph', content: [text] }],
});
const optionsOf = (family: string, data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({
  fonts: [{ family, weight: 400, style: 'normal', data }],
  ...more,
});
/** Every character the font maps, `count` from `FIRST` on. */
const all = (count: number): string => String.fromCodePoint(...Array.from({ length: count }, (_, i) => FIRST + i));

/** The prototype of fontkit's CFF glyph objects, whose `_getPath` a test may replace so that the paths stay as kept. */
const cffGlyphPrototype = (): { _getPath: (...args: unknown[]) => unknown } => {
  const font = fontkit.create(Buffer.from(manyGlyphsFont('Probe', FIRST, 1, 1))) as unknown as { getGlyph(id: number): object };
  return Object.getPrototypeOf(font.getGlyph(1)) as {
    _getPath: (...args: unknown[]) => unknown;
  };
};
/** Runs `work` with fontkit's CFF `_getPath` replaced by a function that calls it: not the code the guard rests on. */
const standingAside = async <T>(work: () => Promise<T>): Promise<T> => {
  const prototype = cffGlyphPrototype();
  const own = prototype._getPath;
  prototype._getPath = function (this: unknown, ...args: unknown[]) {
    return own.apply(this, args);
  };
  try {
    return await work();
  } finally {
    prototype._getPath = own;
  }
};

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
/** Whether `target` is let go: collected after full collections, with a turn of the event loop between them. */
const letGo = async (target: WeakRef<object>): Promise<boolean> => {
  for (let i = 0; i < 4 && target.deref() !== undefined; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    collect();
  }
  return target.deref() === undefined;
};

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

describe('the paths of the glyphs of a font', () => {
  it('rests on the fontkit code it was written for', () => {
    const code = (fn: unknown): string => fingerprint(Function.prototype.toString.call(fn));
    const cff = cffGlyphPrototype() as unknown as { _getPath: unknown };
    const ttf = Object.getPrototypeOf(
      (
        fontkit.create(Buffer.from(INTER)) as unknown as {
          getGlyph(id: number): object;
        }
      ).getGlyph(1),
    ) as { _getPath: unknown };
    let at: object | null = cff;
    while (at !== null && !Object.hasOwn(at, 'path')) at = Object.getPrototypeOf(at) as object | null;
    expect({
      'Glyph.path': code(Object.getOwnPropertyDescriptor(at!, 'path')?.get),
      'CFFGlyph._getPath': code(cff._getPath),
      'TTFGlyph._getPath': code(ttf._getPath),
    }).toEqual(FONTKIT_PATH_CODE);
  });

  it('lets a document draw every glyph of a large CFF font', { timeout: 60_000 }, async () => {
    // Nine thousand glyphs of 102 path commands each, every one drawn: their paths together would take more than the
    // fonts may, but they are made one at a time.
    expect(9_000 * 102 * CHARGES.pathCommand).toBeGreaterThan(CHARGES.budgetFloor);
    const font = manyGlyphsFont('Large', FIRST, 9_000, 100);
    const done = await render(documentOf('Large', all(9_000)), optionsOf('Large', font));
    expect(done.pageCount).toBeGreaterThanOrEqual(1);
  });

  it('counts the paths as kept with their glyph objects where fontkit is not the code it rests on', { timeout: 60_000 }, async () => {
    const font = manyGlyphsFont('Large', FIRST, 9_000, 100);
    const error = await standingAside(() => render(documentOf('Large', all(9_000)), optionsOf('Large', font))).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { limit: 'maxFontTables' },
    });
  });

  it('gives the same PDF whether the paths are let go or kept', { timeout: 60_000 }, async () => {
    const cff = manyGlyphsFont('Small', FIRST, 600, 40);
    for (const [family, data, text] of [
      ['Small', cff, all(600)],
      ['Inter', INTER, 'Fine seeds for every garden, sown by hand: ÄÖÜ äöü ß 0123456789.'],
    ] as const) {
      for (const rememberFonts of [true, false]) {
        const options = optionsOf(family, data, { rememberFonts });
        const first = (await render(documentOf(family, text), options)).pdf;
        const second = (await render(documentOf(family, text), options)).pdf;
        clearMemory();
        const kept = (await standingAside(() => render(documentOf(family, text), options))).pdf;
        expect(Buffer.from(second).equals(Buffer.from(first)), `${family} ${rememberFonts}`).toBe(true);
        expect(Buffer.from(kept).equals(Buffer.from(first)), `${family} ${rememberFonts}`).toBe(true);
      }
    }
  });

  it('refuses a glyph whose path alone takes more than the fonts may, before its path is made', { timeout: 60_000 }, async () => {
    // One glyph of 900,002 path commands: within the checks of a glyph, but its path alone is over the memory.
    const lines = 900_000;
    expect((lines + 2) * CHARGES.pathCommand).toBeGreaterThan(CHARGES.budgetFloor);
    const font = manyGlyphsFont('Huge', FIRST, 1, lines);
    const held = vi.spyOn(FontSession.prototype, 'hold');
    const before = process.memoryUsage().heapUsed;
    const error = await render(documentOf('Huge', all(1)), optionsOf('Huge', font)).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { limit: 'maxFontTables' },
    });
    expect(held.mock.calls.map(([bytes]) => bytes)).toContain((lines + 2) * CHARGES.pathCommand);
    // Its path would take well over 100 MB.
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(100_000_000);
  });

  it('counts a path while it is alive, with the numbers its program reads, once, however often it is asked for', () => {
    let clock = 0;
    const book = new FontBook(optionsOf('Small', manyGlyphsFont('Small', FIRST, 10, 40)).fonts, { checkpoint: () => (clock += 1) });
    const now = book.session;
    const font = book.face('Small', 400, false)._font as { getGlyph(id: number, codePoints?: number[]): { path: { commands: unknown[] } } };
    const glyph = now.enter(() => font.getGlyph(1, [FIRST]));
    const held = vi.spyOn(now, 'hold');
    const given = vi.spyOn(now, 'giveBack');
    const before = now.programs;
    const clockBefore = clock;
    for (let i = 0; i < 100; i += 1) expect(now.enter(() => glyph.path.commands.length)).toBe(42);
    // Counted before each path was made, its numbers as they were read; all given back once, when it was handed over.
    // The maps of the subroutines its program called (none here) were counted on the font, with its check.
    const path = 42 * CHARGES.pathCommand;
    expect(held.mock.calls).toEqual(Array.from({ length: 100 }, () => [path]));
    expect(given.mock.calls).toHaveLength(100);
    const back = given.mock.calls[0]![0];
    expect(back).toBeGreaterThan(path);
    expect(given.mock.calls).toEqual(Array.from({ length: 100 }, () => [back]));
    expect(now.programs).toBe(before);
    // The work is not given back: the numbers read are steps, and the clock is read as they pass.
    const numbers = (100 * (back - path)) / CHARGES.programNumber;
    expect(clock - clockBefore).toBeGreaterThanOrEqual(Math.floor(numbers / 1025));
    // The glyph object keeps no path.
    expect(Object.getOwnPropertyDescriptor(glyph, 'path')?.get).toBeTypeOf('function');
  });

  it('keeps counted what making a path leaves for good: the subroutines a CFF glyph object keeps, once, on the font', () => {
    const book = new FontBook(optionsOf('Calls', subroutinesFont('Calls', FIRST, 2, 4, 8)).fonts, {});
    const now = book.session;
    const font = book.face('Calls', 400, false)._font as { getGlyph(id: number): { path: { commands: unknown[] } } };
    const onFonts = (): number => now.charge - now.programs;
    // The first glyph reads the tables.
    now.enter(() => font.getGlyph(0));
    const fonts = onFonts();
    const glyph = now.enter(() => font.getGlyph(1));
    // The maps of the 4 global and 32 local subroutines its program calls: counted on the font, with its check.
    const maps = 2 * CHARGES.subroutineMap + (4 + 32) * CHARGES.subroutineKey;
    expect(onFonts() - fonts).toBe(maps);
    const given = vi.spyOn(now, 'giveBack');
    const before = now.programs;
    expect(now.enter(() => glyph.path.commands.length)).toBe(2);
    // The path and the numbers read are given back; the maps are counted neither on the render nor on the font again.
    expect(given.mock.calls).toHaveLength(1);
    expect(now.programs).toBe(before);
    expect(onFonts() - fonts).toBe(maps);
    // Asked again, the path keeps the same maps: nothing more is kept.
    for (let i = 0; i < 10; i += 1) now.enter(() => glyph.path);
    expect(now.programs).toBe(before);
    expect(onFonts() - fonts).toBe(maps);
  });

  it('keeps counted the maps of the subroutines a CFF glyph object keeps by the subroutines its program called', () => {
    // One global subroutine, and through it the one local subroutine numbered 4,000, of 4,001.
    const book = new FontBook(optionsOf('Far', subroutinesFont('Far', FIRST, 1, 1, 1, 4_000)).fonts, {});
    const now = book.session;
    const font = book.face('Far', 400, false)._font as { getGlyph(id: number): { path: { commands: unknown[] }; _usedSubrs: object; _usedGsubrs: object } };
    const onFonts = (): number => now.charge - now.programs;
    // The first glyph reads the tables.
    now.enter(() => font.getGlyph(0));
    const fonts = onFonts();
    const glyph = now.enter(() => font.getGlyph(1));
    now.enter(() => glyph.path);
    // Each map, and each key in it, whatever the number of the subroutine: one in each, counted on the font.
    expect(onFonts() - fonts).toBe(2 * CHARGES.subroutineMap + 2 * CHARGES.subroutineKey);
    expect(CHARGES.subroutineMap).toBe(256);
    expect(CHARGES.subroutineKey).toBe(80);
    // The maps keep the subroutines called, and only those, as the subset reads them.
    const keys = (map: object): string[] => {
      const found: string[] = [];
      for (const key in map) found.push(key);
      return found;
    };
    expect(keys(glyph._usedGsubrs)).toEqual(['0']);
    expect(keys(glyph._usedSubrs)).toEqual(['4000']);
    expect((glyph._usedSubrs as Record<string, unknown>)['4000']).toBe(true);
  });

  it('keeps the maps of the subroutines a CFF glyph object keeps in memory by the subroutines its program called', () => {
    // 200 glyphs, each calling one global subroutine and through it 31 local ones, 100 numbers apart: 0 to 3,000.
    const book = new FontBook(optionsOf('Apart', subroutinesFont('Apart', FIRST, 200, 1, 31, 0, 100)).fonts, {});
    const now = book.session;
    const font = book.face('Apart', 400, false)._font as { getGlyph(id: number): { path: unknown; _usedSubrs: object } };
    const onFonts = (): number => now.charge - now.programs;
    // The first glyph reads the tables.
    now.enter(() => font.getGlyph(0));
    const fonts = onFonts();
    const before = now.programs;
    collect();
    const heap = process.memoryUsage().heapUsed;
    const glyphs = now.enter(() => Array.from({ length: 200 }, (_, i) => font.getGlyph(i + 1)));
    now.enter(() => {
      for (const glyph of glyphs) void glyph.path;
    });
    collect();
    const kept = process.memoryUsage().heapUsed - heap;
    // Counted on the font for each map and each key in it, and held, with the glyph objects, within what they are all
    // counted for, not by the highest key (3,000 for each glyph).
    expect(onFonts() - fonts).toBe(200 * (2 * CHARGES.subroutineMap + 32 * CHARGES.subroutineKey));
    expect(kept).toBeLessThan(onFonts() - fonts + now.programs - before);
    expect(Object.keys(glyphs[0]!._usedSubrs)).toEqual(Array.from({ length: 31 }, (_, i) => String(i * 100)));
  });

  it('counts the maps of the subroutines a CFF glyph object may call as fontkit makes them where its path is not let go', async () => {
    const counted = async (): Promise<number> => {
      const book = new FontBook(optionsOf('Calls', subroutinesFont('Calls', FIRST, 2, 4, 8)).fonts, {});
      const now = book.session;
      const font = book.face('Calls', 400, false)._font as { getGlyph(id: number): object };
      now.enter(() => font.getGlyph(1));
      const before = now.programs;
      now.enter(() => font.getGlyph(2));
      return now.programs - before;
    };
    const letGo = await counted();
    const kept = await standingAside(counted);
    // A slot for each of the 4 global and 32 local subroutines, and each map; the path of 2 commands is kept besides.
    expect(kept - letGo).toBe(2 * CHARGES.subroutineMapAsMade + (4 + 32) * CHARGES.subroutineSlot + 2 * CHARGES.pathCommand);
  });

  it('counts the subroutines kept by the CFF glyph objects of a render against the memory the fonts may take', { timeout: 60_000 }, async () => {
    const font = subroutinesFont('Calls', FIRST, 200, 16, 64);
    counts.__fontCounts = {};
    try {
      const done = await render(documentOf('Calls', all(200)), optionsOf('Calls', font));
      expect(done.pageCount).toBe(1);
      // Counted on the font, with the glyphs' checks.
      expect(counts.__fontCounts.charge! - counts.__fontCounts.programs!).toBeGreaterThanOrEqual(200 * (2 * CHARGES.subroutineMap + 1_040 * CHARGES.subroutineKey));
    } finally {
      delete counts.__fontCounts;
    }
  });

  it('counts a glyph object by its kind, with its entries in what is kept by glyph, each id up to it, and 16 bytes for each of its characters', () => {
    // The charge of glyph `id` made after glyph 1, and of glyph 1 made first.
    const made = (fonts: FontInput[], family: string, id: number, characters?: number[]): [number, number] => {
      const book = new FontBook(fonts, {});
      const now = book.session;
      const font = book.face(family, 400, false)._font as { getGlyph(id: number, characters?: number[]): unknown };
      const held = vi.spyOn(now, 'hold');
      now.enter(() => font.getGlyph(1));
      const first = held.mock.calls[0]![0];
      held.mockClear();
      now.enter(() => font.getGlyph(id, characters));
      return [held.mock.calls[0]![0], first];
    };
    // Each id above the highest one made before: 1 here, and 14 below id 0 before the first.
    const ids = (id: number): number => Math.max(0, id - 1) * CHARGES.glyphIdSlot;
    // A glyph with an outline of its own, one made of parts, an empty one: TrueType; and a CFF glyph.
    const entries = CHARGES.glyphEntries;
    const [letter, first] = made(inter(), 'Inter', glyphOf(INTER, 0x61), [0x61]);
    expect(letter).toBe(CHARGES.glyphSimple + entries + ids(glyphOf(INTER, 0x61)) + 16);
    expect(first).toBe(CHARGES.glyphOther + entries + 15 * CHARGES.glyphIdSlot);
    expect(made(inter(), 'Inter', glyphOf(INTER, 0xe9), [0xe9, 0x301])[0]).toBe(CHARGES.glyphOther + entries + ids(glyphOf(INTER, 0xe9)) + 32);
    expect(made(inter(), 'Inter', glyphOf(INTER, 0x20))[0]).toBe(CHARGES.glyphOther + entries + ids(glyphOf(INTER, 0x20)));
    expect(made(optionsOf('Calls', subroutinesFont('Calls', FIRST, 2, 4, 8)).fonts, 'Calls', 2)[0]).toBe(CHARGES.glyphCFF + entries + CHARGES.glyphIdSlot);
    // An id below the highest one made before adds none.
    expect(made(inter(), 'Inter', 0)[0]).toBe(CHARGES.glyphSimple + entries);
    expect([CHARGES.glyphCFF, CHARGES.glyphSimple, CHARGES.glyphOther, entries, CHARGES.glyphIdSlot]).toEqual([1_304, 776, 712, 192, 36]);
  });

  it('counts what the stores kept by glyph id hold at no less than they hold, glyph ids 16 and 11 apart, in a first font object and one after it', () => {
    const count = 2_000;
    // Full collections until the heap stops falling (at least three, at most twenty): the engine keeps the maps of
    // unused objects through two, and with them what those objects reach, so after two a font object made before can
    // still be freed while this one is measured.
    const settle = (): void => {
      let last = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 20; i += 1) {
        collect();
        const now = process.memoryUsage().heapUsed;
        if (i >= 2 && last - now < 1_024) return;
        last = now;
      }
    };
    // What a font object holds and is counted for once `ids` of its glyphs are made.
    const made = (font: Uint8Array, ids: readonly number[]): { charged: number; held: number } => {
      const book = new FontBook([{ family: 'Apart', weight: 400, style: 'normal', data: font }], {});
      const now = book.session;
      const face = book.face('Apart', 400, false)._font as { getGlyph(id: number): unknown };
      now.enter(() => face.getGlyph(0));
      const before = now.programs;
      settle();
      const heap = process.memoryUsage().heapUsed;
      now.enter(() => {
        for (const id of ids) face.getGlyph(id);
      });
      settle();
      const held = process.memoryUsage().heapUsed - heap;
      const charged = now.programs - before;
      expect(face.getGlyph(ids.at(-1)!)).toBeDefined();
      return { charged, held };
    };
    for (const spacing of [16, 11]) {
      const total = glyphCount(INTER) + spacing * count;
      const { font, ids } = withSpacedGlyphs(INTER, spacing, count, total);
      const dense = Array.from({ length: count }, (_, k) => ids[0]! + k);
      for (const turn of ['first', 'after']) {
        const apart = made(font, ids);
        const close = made(font, dense);
        const name = `${spacing} apart, ${turn}: ${apart.charged} counted for ${apart.held} held; ${close.charged} for ${close.held} side by side`;
        expect(apart.charged, name).toBeGreaterThanOrEqual(apart.held);
        // What ids apart add is counted at no less than what they add.
        expect(apart.charged - close.charged, name).toBeGreaterThanOrEqual(apart.held - close.held);
      }
    }
  });

  it('keeps counted what making a path leaves for good: the glyph objects of the parts of a glyph', () => {
    const book = new FontBook(inter(), {});
    const now = book.session;
    const font = book.face('Inter', 400, false)._font as { getGlyph(id: number): { path: { commands: unknown[] } } };
    // An accented letter of Inter is put together from parts: its first path makes their glyph objects, which stay.
    const glyph = now.enter(() => font.getGlyph(glyphOf(INTER, 0xe9)));
    const held = vi.spyOn(now, 'hold');
    const given = vi.spyOn(now, 'giveBack');
    const before = { programs: now.programs, fonts: now.charge - now.programs };
    expect(now.enter(() => glyph.path.commands.length)).toBeGreaterThan(0);
    const parts = held.mock.calls.slice(1).map(([bytes]) => bytes);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    // Each part, with each id above the highest one made before.
    expect(parts.every((bytes) => bytes >= CHARGES.glyphSimple + CHARGES.glyphEntries && (bytes - CHARGES.glyphSimple - CHARGES.glyphEntries) % CHARGES.glyphIdSlot === 0)).toBe(true);
    expect(given.mock.calls).toHaveLength(1);
    // What is given back is the path and the numbers read for it; the parts stay counted, and so does what the fonts read.
    expect(now.programs).toBe(before.programs + parts.reduce((sum, bytes) => sum + bytes, 0));
    expect(now.charge - now.programs).toBeGreaterThanOrEqual(before.fonts);
    // Asked again, the path makes no new part: it is all given back.
    held.mockClear();
    given.mockClear();
    const again = now.programs;
    now.enter(() => glyph.path);
    expect(held.mock.calls.slice(1)).toEqual([]);
    expect(now.programs).toBe(again);
  });

  it('counts the numbers a glyph program reads while it runs, and gives them back once when it has ended', () => {
    const book = new FontBook(inter(), {});
    const now = book.session;
    type Decoded = { _decode(): unknown };
    const font = book.face('Inter', 400, false)._font as { getGlyph(id: number): Decoded };
    const glyph = now.enter(() => font.getGlyph(glyphOf(INTER, 0x61)));
    // Something the render holds besides, which stays counted.
    now.hold(1_000_000);
    const before = now.programs;
    const given = vi.spyOn(now, 'giveBack');
    const running = now.enter(() => {
      glyph._decode();
      return now.programs - before;
    });
    expect(running).toBeGreaterThan(10 * CHARGES.programNumber);
    expect(given.mock.calls).toEqual([[running]]);
    expect(now.programs).toBe(before);
    expect(now.programNumbers).toBe(0);
  });

  it('gives back what the program of each glyph the subset of a document adds read once it is added', () => {
    const book = new FontBook(inter(), {});
    const now = book.session;
    type Subset = { includeGlyph(id: number): number; encode(): Uint8Array };
    const font = book.face('Inter', 400, false)._font as { createSubset(): Subset };
    const ids = [...'Garden seeds'].map((character) => glyphOf(INTER, character.codePointAt(0)!));
    now.hold(1_000_000);
    const before = now.programs;
    const given = vi.spyOn(now, 'giveBack');
    const left = now.enter(() => {
      const subset = font.createSubset();
      for (const id of ids) subset.includeGlyph(id);
      expect(subset.encode().length).toBeGreaterThan(0);
      return now.programNumbers;
    });
    // Each glyph's numbers are given back when it is added, before the document is done with the font.
    expect(left).toBe(0);
    expect(given.mock.calls.length).toBeGreaterThanOrEqual(new Set(ids).size);
    // The bytes the subset copied of the glyphs stay counted.
    expect(now.programs).toBeGreaterThan(before);
    expect(now.programNumbers).toBe(0);
  });

  it('gives back exactly what it counted when making a path is stopped half way', () => {
    for (const stop of [
      new RenderError('ABORTED', 'the render was aborted'),
      new RenderError('TIMEOUT', 'the render took longer than 1 ms', { limit: 'timeoutMs', value: 1 }),
    ]) {
      let armed = false;
      const book = new FontBook(optionsOf('Long', manyGlyphsFont('Long', FIRST, 2, 20_000)).fonts, {
        checkpoint: () => {
          if (armed) throw stop;
        },
      });
      const now = book.session;
      const font = book.face('Long', 400, false)._font as { getGlyph(id: number): { path: unknown } };
      const glyph = now.enter(() => font.getGlyph(1));
      const given = vi.spyOn(now, 'giveBack');
      const before = now.programs;
      armed = true;
      expect(() => now.enter(() => glyph.path)).toThrow(stop);
      // Stopped while its numbers were read: the path and the numbers read so far, given back once. The maps of the
      // subroutines its program called, which the glyph object keeps, stay counted on the font.
      expect(given.mock.calls).toHaveLength(1);
      expect(given.mock.calls[0]![0]).toBeGreaterThan(20_002 * CHARGES.pathCommand);
      expect(now.programs).toBe(before);
      given.mockRestore();
    }
  });
  it('are let go with the glyph objects and fonts of a render once it is over, whatever its end', { timeout: 60_000 }, async () => {
    const font = manyGlyphsFont('Small', FIRST, 600, 40);
    for (const more of [{}, { rememberFonts: false }, { timeoutMs: 1 }, { signal: AbortSignal.abort() }] as Partial<RenderOptions>[]) {
      let seen: WeakRef<object> | undefined;
      const enter = FontSession.prototype.enter;
      const spy = vi.spyOn(FontSession.prototype, 'enter').mockImplementation(function (
        this: FontSession,
        ...args: Parameters<FontSession['enter']>
      ) {
        seen ??= new WeakRef(this);
        return enter.apply(this, args);
      });
      await render(documentOf('Small', all(600)), optionsOf('Small', font, more)).catch(() => undefined);
      spy.mockRestore();
      clearMemory();
      if (seen !== undefined) expect(await letGo(seen), JSON.stringify(Object.keys(more))).toBe(true);
    }
  });
});
