// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A render (and a text check) keeps the outline of each glyph it makes until it ends, counted while it is kept, so that
// an outline asked for again is not made again. What is kept stays within a bound of its own: past it, everything kept
// is let go and each outline is made again when it is asked for. Before the render would be refused for memory, the
// kept outlines are let go first. The maps of the subroutines a CFF glyph's program calls are made once, with its check,
// and counted once, on the font.

import * as fontkit from 'fontkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { OUTLINES_KEPT } from '../src/font-guard.ts';
import { CHARGES } from '../src/font-limits.ts';
import type { FontCounts, OutlinesGiven } from '../src/font-limits.ts';
import { FontSession } from '../src/font-reader.ts';
import { clearMemory, createTextChecker, render } from '../src/index.ts';
import type { DocumentNode, FontInput, RenderOptions } from '../src/index.ts';
import { manyGlyphsFont, subroutinesFont } from './support/cff-font.ts';
import { glyphOf } from './support/font-build.ts';
import { loadFont } from './support/fixtures.ts';

const FIRST = 0x4e00;
const INTER = loadFont('Inter-Regular.ttf');
const counts = globalThis as { __fontCounts?: FontCounts };

const documentOf = (family: string, text: string, size = 4): DocumentNode => ({
  meta: { title: 'Seeds', author: 'Example Garden Supply', lang: 'zh', creationDate: '2026-12-01' },
  page: { width: 595, height: 842, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: family, size },
  content: [{ type: 'paragraph', content: [text] }],
});
const fontsOf = (family: string, data: Uint8Array): FontInput[] => [{ family, weight: 400, style: 'normal', data }];
const optionsOf = (family: string, data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: fontsOf(family, data), ...more });
/** Every character the font maps, `count` from `FIRST` on. */
const all = (count: number): string => String.fromCodePoint(...Array.from({ length: count }, (_, i) => FIRST + i));

interface PathLike {
  commands: { command: string; args: number[] }[];
  toSVG(): string;
  bbox: unknown;
}
interface CffGlyph {
  path: PathLike;
  _usedSubrs: object;
  _usedGsubrs: object;
}
const glyphsOf = (book: FontBook, family: string): { getGlyph(id: number, characters?: number[]): CffGlyph } =>
  book.face(family, 400, false)._font as unknown as { getGlyph(id: number, characters?: number[]): CffGlyph };

/** A font book whose session keeps outlines, as a render's does. */
const keeping = (family: string, data: Uint8Array): { book: FontBook; now: FontSession } => {
  const book = new FontBook(fontsOf(family, data), {});
  book.session.keepsOutlines = true;
  return { book, now: book.session };
};

/** The prototype of fontkit's CFF glyph objects, whose `_getPath` a test may replace so that the paths stay as kept. */
const cffGlyphPrototype = (): { _getPath: (...args: unknown[]) => unknown } => {
  const font = fontkit.create(Buffer.from(manyGlyphsFont('Probe', FIRST, 1, 1))) as unknown as { getGlyph(id: number): object };
  return Object.getPrototypeOf(font.getGlyph(1)) as { _getPath: (...args: unknown[]) => unknown };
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

/** The keys of a map, in the order a `for...in` gives them, as the subset reads them. */
const keysOf = (map: object): string[] => {
  const found: string[] = [];
  for (const key in map) found.push(key);
  return found;
};

/** What the maps of the subroutines the program of glyph `id` calls are counted for, by the keys fontkit makes. */
const mapsOf = (plain: { getGlyph(id: number): CffGlyph }, id: number): number => {
  const glyph = plain.getGlyph(id);
  void glyph.path;
  return 2 * CHARGES.subroutineMap + (keysOf(glyph._usedSubrs).length + keysOf(glyph._usedGsubrs).length) * CHARGES.subroutineKey;
};

afterEach(() => {
  vi.restoreAllMocks();
  delete counts.__fontCounts;
  clearMemory();
});

describe('the outlines a render keeps', () => {
  it('makes the outline of a glyph once, and keeps it counted until it is let go', () => {
    const data = manyGlyphsFont('Small', FIRST, 10, 40);
    const { book, now } = keeping('Small', data);
    const glyph = now.enter(() => glyphsOf(book, 'Small').getGlyph(1, [FIRST]));
    const held = vi.spyOn(now, 'hold');
    const before = now.programs;
    const first = now.enter(() => glyph.path);
    for (let i = 0; i < 100; i += 1) expect(now.enter(() => glyph.path)).toBe(first);
    // Counted once, before it was made; the maps of the subroutines its program called were counted on the font, with
    // its check.
    const path = 42 * CHARGES.pathCommand;
    expect(held.mock.calls).toEqual([[path]]);
    expect(now.outlineBytes).toBe(path);
    expect(now.outlines.size).toBe(1);
    expect(now.programs).toBe(before + path);
    // Let go: what it was counted for is given back.
    now.letOutlinesGo('end');
    expect(now.outlineBytes).toBe(0);
    expect(now.outlines.size).toBe(0);
    expect(now.programs).toBe(before);
    // Asked for again, it is made again, and kept again.
    const second = now.enter(() => glyph.path);
    expect(second).not.toBe(first);
    expect(now.outlineBytes).toBe(path);
    // The glyph object keeps no path of its own.
    expect(Object.getOwnPropertyDescriptor(glyph, 'path')?.get).toBeTypeOf('function');
  });

  it('keeps a path of its own with the commands and boxes fontkit makes', () => {
    for (const [family, data, ids] of [
      ['Small', manyGlyphsFont('Small', FIRST, 10, 40), [1, 5, 10]],
      ['Calls', subroutinesFont('Calls', FIRST, 2, 4, 8), [1, 2]],
      ['Inter', INTER, [...'Garden seeds, ÄÖÜ ß'].map((character) => glyphOf(INTER, character.codePointAt(0)!))],
    ] as const) {
      const plain = fontkit.create(Buffer.from(data)) as unknown as { getGlyph(id: number): CffGlyph };
      const { book, now } = keeping(family, data);
      for (const id of ids) {
        const glyph = now.enter(() => glyphsOf(book, family).getGlyph(id));
        const kept = now.enter(() => glyph.path);
        const own = plain.getGlyph(id).path;
        expect(kept.commands, `${family} ${id}`).toEqual(own.commands);
        expect(Object.getPrototypeOf(kept)).toBe(Object.getPrototypeOf(own));
        expect(kept.toSVG()).toBe(own.toSVG());
        expect(kept.bbox).toEqual(own.bbox);
        expect(now.enter(() => glyph.path)).toBe(kept);
      }
    }
  });

  it('lets every outline kept go once they pass their bound, and from then on makes each again when it is asked for', () => {
    // 600 glyphs of 102 path commands each: 548 of them fit within the bound.
    const bytes = 102 * CHARGES.pathCommand;
    expect(OUTLINES_KEPT).toBe(16_777_216);
    const fit = Math.floor(OUTLINES_KEPT / bytes);
    expect(fit).toBe(548);
    const given: [number, OutlinesGiven, number][] = [];
    counts.__fontCounts = { outlinesGiven: (counted, reason, outlines) => void given.push([counted, reason, outlines]) };
    const { book, now } = keeping('Many', manyGlyphsFont('Many', FIRST, 600, 100));
    const font = glyphsOf(book, 'Many');
    const glyphs = now.enter(() => Array.from({ length: 600 }, (_, i) => font.getGlyph(i + 1)));
    const before = now.programs;
    const paths = now.enter(() => glyphs.slice(0, fit).map((glyph) => glyph.path));
    expect(now.outlineBytes).toBe(fit * bytes);
    expect(given).toEqual([]);
    // One more passes the bound: all kept are let go, and none is kept after.
    now.enter(() => glyphs[fit]!.path);
    expect(given).toEqual([[fit * bytes, 'cap', fit]]);
    expect(now.outlineBytes).toBe(0);
    expect(now.outlines.size).toBe(0);
    expect(now.keepsOutlines).toBe(false);
    const held = vi.spyOn(now, 'hold');
    now.enter(() => {
      for (const glyph of glyphs.slice(fit + 1)) void glyph.path;
    });
    expect(now.outlines.size).toBe(0);
    // A glyph whose outline was kept makes it again, counted while it is made, each time it is asked for.
    held.mockClear();
    const again = now.enter(() => glyphs[0]!.path);
    const third = now.enter(() => glyphs[0]!.path);
    expect(again).not.toBe(paths[0]);
    expect(third).not.toBe(again);
    expect(held.mock.calls).toEqual([[bytes], [bytes]]);
    // Nothing of the outlines stays counted on the render.
    expect(now.programs).toBe(before);
  });

  it('lets the outlines kept go before the render would be refused for memory, and refuses only what is over without them', () => {
    const { book, now } = keeping('Small', manyGlyphsFont('Small', FIRST, 10, 40));
    const font = glyphsOf(book, 'Small');
    now.enter(() => {
      for (let id = 1; id <= 10; id += 1) void font.getGlyph(id).path;
    });
    const kept = 10 * 42 * CHARGES.pathCommand;
    expect(now.outlineBytes).toBe(kept);
    const letGo = vi.spyOn(now, 'letOutlinesGo');
    // One byte over what is left: the kept outlines are let go, and the render goes on.
    now.hold(now.left + 1);
    expect(letGo.mock.calls).toEqual([['memory']]);
    expect(now.outlineBytes).toBe(0);
    expect(now.outlines.size).toBe(0);
    expect(now.left).toBe(kept - 1);
    expect(now.stop).toBeUndefined();
    // None is kept after.
    expect(now.keepsOutlines).toBe(false);
    now.enter(() => void font.getGlyph(1).path);
    expect(now.outlines.size).toBe(0);
    // Over again, with nothing kept: refused.
    let refused: unknown;
    try {
      now.hold(now.left + 1);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: 'LIMIT_EXCEEDED', details: { limit: 'maxFontTables' } });
    expect(letGo.mock.calls).toEqual([['memory']]);
  });

  it('keeps nothing outside a render or a check', () => {
    const book = new FontBook(fontsOf('Small', manyGlyphsFont('Small', FIRST, 10, 40)), {});
    const now = book.session;
    const glyph = now.enter(() => glyphsOf(book, 'Small').getGlyph(1));
    const first = now.enter(() => glyph.path);
    expect(now.enter(() => glyph.path)).not.toBe(first);
    expect(now.outlines.size).toBe(0);
    expect(now.outlineBytes).toBe(0);
  });

  it('lets the outlines go when the render ends, however it ends', { timeout: 60_000 }, async () => {
    const font = manyGlyphsFont('Small', FIRST, 600, 40);
    for (const more of [{}, { rememberFonts: false }, { timeoutMs: 1 }, { signal: AbortSignal.abort() }] as Partial<RenderOptions>[]) {
      const sessions = new Set<FontSession>();
      const enter = FontSession.prototype.enter;
      vi.spyOn(FontSession.prototype, 'enter').mockImplementation(function (this: FontSession, ...args: Parameters<FontSession['enter']>) {
        sessions.add(this);
        return enter.apply(this, args);
      });
      const given: [number, OutlinesGiven, number][] = [];
      counts.__fontCounts = { outlinesGiven: (counted, reason, outlines) => void given.push([counted, reason, outlines]) };
      await render(documentOf('Small', all(600)), optionsOf('Small', font, more)).catch(() => undefined);
      vi.restoreAllMocks();
      clearMemory();
      const name = JSON.stringify(Object.keys(more));
      for (const session of sessions) {
        expect(session.outlines.size, name).toBe(0);
        expect(session.outlineBytes, name).toBe(0);
      }
      expect(given.every(([, reason]) => reason === 'end'), name).toBe(true);
      if (Object.keys(more).length === 0 || 'rememberFonts' in more) {
        // Each of the 600 glyphs drawn, its outline made once, kept until the end.
        expect(given, name).toHaveLength(1);
        expect(given[0]![2], name).toBeGreaterThanOrEqual(600);
        expect(given[0]![0], name).toBeGreaterThanOrEqual(600 * 42 * CHARGES.pathCommand);
      }
    }
  });

  it('lets the outlines go when the render is stopped after it kept some', { timeout: 60_000 }, async () => {
    const font = manyGlyphsFont('Small', FIRST, 600, 40);
    for (const stop of ['ABORTED', 'TIMEOUT'] as const) {
      // Stopped at the first look at the clock after the first outline is kept.
      const controller = new AbortController();
      let late = false;
      const now = performance.now.bind(performance);
      vi.spyOn(performance, 'now').mockImplementation(() => now() + (late ? 3_600_000 : 0));
      const hold = FontSession.prototype.hold;
      vi.spyOn(FontSession.prototype, 'hold').mockImplementation(function (this: FontSession, bytes: number) {
        hold.call(this, bytes);
        if (this.outlines.size === 0) return;
        if (stop === 'ABORTED') controller.abort();
        else late = true;
      });
      const given: [number, OutlinesGiven, number][] = [];
      counts.__fontCounts = { outlinesGiven: (counted, reason, outlines) => void given.push([counted, reason, outlines]) };
      const more: Partial<RenderOptions> = stop === 'ABORTED' ? { signal: controller.signal } : { timeoutMs: 60_000 };
      const error = await render(documentOf('Small', all(600)), optionsOf('Small', font, more)).catch((caught: unknown) => caught);
      vi.restoreAllMocks();
      delete counts.__fontCounts;
      clearMemory();
      expect(error, stop).toMatchObject({ code: stop });
      // What it kept until then, let go once, at its end.
      expect(given, stop).toHaveLength(1);
      expect(given[0]![1], stop).toBe('end');
      expect(given[0]![2], stop).toBeGreaterThanOrEqual(1);
      expect(given[0]![0], stop).toBeGreaterThanOrEqual(42 * CHARGES.pathCommand);
    }
  });

  it('gives the same PDF whether its outlines are kept, pass their bound, or stay with the glyph objects', { timeout: 60_000 }, async () => {
    for (const [family, data, text] of [
      ['Small', manyGlyphsFont('Small', FIRST, 600, 40), all(600)],
      ['Many', manyGlyphsFont('Many', FIRST, 700, 100), all(700)],
    ] as const) {
      const reasons: OutlinesGiven[] = [];
      counts.__fontCounts = { outlinesGiven: (_, reason) => void reasons.push(reason) };
      const kept = await render(documentOf(family, text), optionsOf(family, data));
      // 700 outlines of 102 path commands pass the bound; 600 of 42 do not.
      expect(reasons, family).toEqual([family === 'Many' ? 'cap' : 'end']);
      delete counts.__fontCounts;
      clearMemory();
      const aside = await standingAside(() => render(documentOf(family, text), optionsOf(family, data)));
      expect(Buffer.from(kept.pdf).equals(Buffer.from(aside.pdf)), family).toBe(true);
    }
  });
});

describe('the outlines a text check keeps', () => {
  it('are let go when the check ends, however it ends', async () => {
    const sessions = new Set<FontSession>();
    const enter = FontSession.prototype.enter;
    vi.spyOn(FontSession.prototype, 'enter').mockImplementation(function (this: FontSession, ...args: Parameters<FontSession['enter']>) {
      sessions.add(this);
      return enter.apply(this, args);
    });
    const checker = await createTextChecker({ fonts: fontsOf('Small', manyGlyphsFont('Small', FIRST, 10, 40)), rememberFonts: false });
    expect(sessions.size).toBe(1);
    const [now] = [...sessions] as [FontSession];
    // The check asks for the outline of each glyph it checks, as a layout would that positions marks by their boxes.
    const assertGlyphs = FontBook.prototype.assertGlyphs;
    vi.spyOn(FontBook.prototype, 'assertGlyphs').mockImplementation(function (this: FontBook, face, text) {
      const font = face._font as unknown as { glyphForCodePoint(codePoint: number): CffGlyph & { id: number } };
      for (const character of text) {
        const glyph = this.session.enter(() => font.glyphForCodePoint(character.codePointAt(0)!));
        if (glyph.id !== 0) this.session.enter(() => glyph.path);
      }
      assertGlyphs.call(this, face, text);
    });
    const kept = vi.spyOn(now.outlines, 'set');
    const check = (text: string): void => checker.check({ type: 'paragraph', content: [text] }, { style: { font: 'Small', size: 10 }, lang: 'zh' });
    // A check that passes, and one refused for a character after the outlines of the others were kept.
    for (const [text, refused] of [
      [all(3), undefined],
      [all(3) + String.fromCodePoint(0x3400), 'MISSING_GLYPH'],
    ] as const) {
      // Twice: the second time, the glyph objects are made already, and what the outlines were counted for is given back.
      let programs: number | undefined;
      for (let round = 0; round < 2; round += 1) {
        kept.mockClear();
        let error: unknown;
        try {
          check(text);
        } catch (caught) {
          error = caught;
        }
        expect((error as { code?: string } | undefined)?.code, text).toBe(refused);
        // It kept outlines while it ran, and none after.
        expect(kept.mock.calls.length, text).toBeGreaterThanOrEqual(3);
        expect(now.outlines.size, text).toBe(0);
        expect(now.outlineBytes, text).toBe(0);
        expect(now.keepsOutlines, text).toBe(false);
        expect(now.programs, text).toBe(programs ?? now.programs);
        programs = now.programs;
      }
    }
  });
});

describe('a document near the memory the fonts may take', () => {
  it('draws where only the outlines kept would take it over, by letting them go first', { timeout: 60_000 }, async () => {
    // 500 glyphs of 102 path commands, whose outlines are kept (15,300,000 bytes counted), then one glyph of 720,002:
    // made one at a time and none kept, the fonts of the render take 97 % of the memory they may at most; with the
    // outlines kept as well, more than all of it.
    const small = manyGlyphsFont('Small', FIRST, 500, 100);
    const large = manyGlyphsFont('Large', 0x3400, 1, 720_000);
    const document: DocumentNode = {
      ...documentOf('Small', all(500)),
      content: [{ type: 'paragraph', content: [all(500)] }, { type: 'paragraph', content: [{ text: String.fromCodePoint(0x3400), font: 'Large' }] }],
    };
    // The most the fonts of the render were counted for at any time, apart from the outlines kept, and with them.
    let most = 0;
    let mostWithKept = 0;
    let budget = 0;
    const take = FontSession.prototype.take;
    vi.spyOn(FontSession.prototype, 'take').mockImplementation(function (this: FontSession, ...args: Parameters<FontSession['take']>) {
      take.apply(this, args);
      if (this.budget !== CHARGES.budgetFloor) return;
      budget = this.budget;
      mostWithKept = Math.max(mostWithKept, this.budget - this.left);
      most = Math.max(most, this.budget - this.left - this.outlineBytes);
    });
    const letGo = vi.spyOn(FontSession.prototype, 'letOutlinesGo');
    const done = await render(document, { fonts: [...fontsOf('Small', small), ...fontsOf('Large', large)] });
    expect(done.pageCount).toBe(1);
    expect(budget).toBe(256_000_000);
    // The outlines kept were let go before the render would have been refused for memory.
    expect(letGo.mock.calls.map(([reason]) => reason)).toContain('memory');
    expect(mostWithKept / budget).toBeGreaterThan(0.99);
    expect(most / budget).toBeGreaterThanOrEqual(0.95);
    expect(most / budget).toBeLessThanOrEqual(0.99);
  });
});

describe('the maps of the subroutines a CFF glyph object keeps', () => {
  it('are counted once, on the font, when the glyph is checked, and not again when its outline is made', () => {
    const data = subroutinesFont('Calls', FIRST, 4, 4, 8, 0, 3);
    const plain = fontkit.create(Buffer.from(data)) as unknown as { getGlyph(id: number): CffGlyph };
    const { book, now } = keeping('Calls', data);
    const font = glyphsOf(book, 'Calls');
    // What the fonts are counted for, apart from what the render holds itself.
    const onFonts = (): number => now.charge - now.programs;
    // The first glyph reads the tables.
    now.enter(() => font.getGlyph(1));
    for (let id = 2; id <= 4; id += 1) {
      const before = onFonts();
      // Laid out, never drawn: its maps are counted, on the font.
      const glyph = now.enter(() => font.getGlyph(id));
      expect(onFonts() - before, `${id}`).toBe(mapsOf(plain, id));
      // Another object of the same glyph: not counted again.
      now.enter(() => font.getGlyph(id, [FIRST + id - 1, 0x301]));
      expect(onFonts() - before, `${id}`).toBe(mapsOf(plain, id));
      // Drawn afterwards: the outline is counted, the maps not a second time, on the font or on the render.
      const programs = now.programs;
      now.enter(() => glyph.path);
      expect(onFonts() - before, `${id}`).toBe(mapsOf(plain, id));
      expect(now.programs - programs, `${id}`).toBe(plain.getGlyph(id).path.commands.length * CHARGES.pathCommand);
    }
  });

  it('are counted, on the font, for the glyphs a text check lays out', async () => {
    const data = subroutinesFont('Calls', FIRST, 4, 4, 8, 0, 3);
    const plain = fontkit.create(Buffer.from(data)) as unknown as { getGlyph(id: number): CffGlyph };
    const sessions = new Set<FontSession>();
    const enter = FontSession.prototype.enter;
    vi.spyOn(FontSession.prototype, 'enter').mockImplementation(function (this: FontSession, ...args: Parameters<FontSession['enter']>) {
      sessions.add(this);
      return enter.apply(this, args);
    });
    const checker = await createTextChecker({ fonts: fontsOf('Calls', data), rememberFonts: false });
    const check = (text: string): void => checker.check({ type: 'paragraph', content: [text] }, { style: { font: 'Calls', size: 10 }, lang: 'zh' });
    // The first glyph reads the tables.
    check(String.fromCodePoint(FIRST));
    expect(sessions.size).toBe(1);
    const [now] = [...sessions] as [FontSession];
    const before = now.charge - now.programs;
    check(String.fromCodePoint(FIRST + 1, FIRST + 2, FIRST + 3));
    expect(now.charge - now.programs - before).toBe(mapsOf(plain, 2) + mapsOf(plain, 3) + mapsOf(plain, 4));
    // Checked again: not counted again.
    check(String.fromCodePoint(FIRST + 3, FIRST + 2, FIRST + 1));
    expect(now.charge - now.programs - before).toBe(mapsOf(plain, 2) + mapsOf(plain, 3) + mapsOf(plain, 4));
  });

  it('have the keys fontkit makes, in its order, made once with the check of the glyph', () => {
    for (const [family, data, glyphs] of [
      ['Calls', subroutinesFont('Calls', FIRST, 2, 4, 8), 2],
      ['Far', subroutinesFont('Far', FIRST, 1, 1, 1, 4_000), 1],
      ['Apart', subroutinesFont('Apart', FIRST, 20, 1, 31, 0, 100), 20],
      ['Small', manyGlyphsFont('Small', FIRST, 5, 40), 5],
    ] as const) {
      const plain = fontkit.create(Buffer.from(data)) as unknown as { getGlyph(id: number): CffGlyph };
      const book = new FontBook(fontsOf(family, data), {});
      const now = book.session;
      const font = glyphsOf(book, family);
      for (let id = 1; id <= glyphs; id += 1) {
        const glyph = now.enter(() => font.getGlyph(id));
        now.enter(() => glyph.path);
        const own = plain.getGlyph(id);
        void own.path;
        expect(keysOf(glyph._usedSubrs), `${family} ${id}`).toEqual(keysOf(own._usedSubrs));
        expect(keysOf(glyph._usedGsubrs), `${family} ${id}`).toEqual(keysOf(own._usedGsubrs));
        expect(Object.isFrozen(glyph._usedSubrs) && Object.isFrozen(glyph._usedGsubrs)).toBe(true);
        // Another object of the same glyph, and the same one made again, keep the same maps.
        const maps = [glyph._usedSubrs, glyph._usedGsubrs];
        const before = now.programs;
        now.enter(() => glyph.path);
        expect([glyph._usedSubrs, glyph._usedGsubrs]).toEqual(maps);
        expect(glyph._usedSubrs).toBe(maps[0]);
        expect(now.programs).toBe(before);
        const other = now.enter(() => font.getGlyph(id, [FIRST + id - 1, 0x301]));
        now.enter(() => other.path);
        expect(other._usedSubrs).toBe(maps[0]);
        expect(other._usedGsubrs).toBe(maps[1]);
      }
    }
  });
});
