// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A text checker lives for many checks, and what its checks make of the fonts (a glyph object for each code point
// a font maps, counted against the memory the fonts may take) stays with its fonts. Past half of that memory the
// checker opens its fonts again and lets go of what was made: its verdicts stay those of a new checker, its memory
// does not grow, the opening is bounded by the clock and the signal of the check under way, and one check that alone
// makes more than the memory allows is still refused.
//
// A font that maps every code point to one glyph reaches that half over enough code points. Most tests here make each
// glyph object count for more, so that a few checks reach it: they run where the paths of the glyphs are counted as
// kept with their glyph objects (fontkit's code for paths is not the code the library rests on, see
// `glyph-paths.test.ts`).

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as fontkit from 'fontkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHARGES } from '../src/font-limits.ts';
import { FontSession } from '../src/font-reader.ts';
import { createTextChecker, paragraph, RenderError, text } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, TextChecker } from '../src/index.ts';
import { manyToOneFont } from './support/cff-font.ts';

type TextBlock = Extract<Block, { type: 'paragraph' | 'heading' }>;

/** The CJK Unified Ideographs, all mapped to one glyph by the fonts here. */
const FIRST = 0x4e00;
const LAST = 0x9fff;
/** Lines of the drawn glyph: each code point of a check then makes a glyph object counted, with its path, as 25,320 bytes. */
const LINES = 78;
const GLYPH_CHARGE = CHARGES.glyphCFF + 16 + CHARGES.pathCommand * (LINES + 2);
/** The memory the fonts of a checker may take with the default `maxInputBytes`. */
const BUDGET = 256_000_000;

const face = (family: string): FontInput => ({ family, weight: 400, style: 'normal', data: manyToOneFont(family, [[FIRST, LAST]], LINES) });
const ONE = 'Generated One';
const TWO = 'Generated Two';
const fonts = [face(ONE), face(TWO)];
const STYLE: DocumentNode['style'] = { font: ONE, size: 10 };
const OPTIONS = { style: STYLE, lang: 'zh' };

/** `count` code points of the range from `from` on, wrapping round, as a string. */
const ideographs = (from: number, count: number): string =>
  String.fromCodePoint(...Array.from({ length: count }, (_, i) => FIRST + ((from + i) % (LAST - FIRST + 1))));

/** Checks of 4,000 code points each, each on code points the one before did not use. */
const PER_CHECK = 4_000;
const nth = (n: number): TextBlock => paragraph([ideographs(n * PER_CHECK, PER_CHECK)]) as TextBlock;
/** A character no font here maps. */
const MISSING = paragraph(['ก']) as TextBlock;

/** Where the paths of the glyphs are counted as kept: fontkit's `_getPath` of CFF glyphs replaced by one that calls it. */
const prototype = Object.getPrototypeOf(
  (fontkit.create(Buffer.from(manyToOneFont('Probe', [[FIRST, FIRST]], 1))) as unknown as { getGlyph(id: number): object }).getGlyph(1),
) as { _getPath: (...args: unknown[]) => unknown };
const ownPath = prototype._getPath;
const keepPaths = (): void => {
  prototype._getPath = function (this: unknown, ...args: unknown[]) {
    return ownPath.apply(this, args);
  };
};
const letPathsGo = (): void => {
  prototype._getPath = ownPath;
};

/** What a check gives: `ok`, or the code, message and details of what it threw. */
const verdict = (checker: TextChecker, block: TextBlock): unknown => {
  try {
    checker.check(block, OPTIONS);
    return 'ok';
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return { code: error.code, message: error.message, details: error.details };
  }
};

const errorOf = (run: () => unknown): RenderError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

// The tests after the first run where the paths are counted as kept.
beforeAll(keepPaths);
afterAll(letPathsGo);

describe('a text checker on a font that maps every code point to one glyph', () => {
  beforeAll(letPathsGo);
  afterAll(keepPaths);

  // Planes 2 to 13, every code point but the last two of each plane: 786,408 code points, in checks of 8,000.
  const PLANE = 65_534;
  const astral = (from: number, count: number): string =>
    String.fromCodePoint(
      ...Array.from({ length: count }, (_, i) => {
        const at = (from + i) % (12 * PLANE);
        return 0x20000 + Math.floor(at / PLANE) * 0x10000 + (at % PLANE);
      }),
    );
  const EACH = 8_000;
  const wide: FontInput[] = [{ family: ONE, weight: 400, style: 'normal', data: manyToOneFont(ONE, [[0x20000, 0xdffff]], LINES) }];

  it('opens its fonts again once its checks have made half of what they may take, and checks on', { timeout: 120_000 }, async () => {
    // 160 checks make more than the fonts may take: past half of it, the fonts are opened again.
    const each = EACH * (CHARGES.glyphCFF + 16);
    expect(160 * each).toBeGreaterThan(BUDGET);
    for (const rememberFonts of [true, false]) {
      const checker = await createTextChecker({ fonts: wide, rememberFonts });
      const entered = vi.spyOn(FontSession.prototype, 'enter');
      const opened: number[] = [];
      let before: unknown;
      try {
        for (let n = 0; n < 160; n += 1) {
          expect(verdict(checker, paragraph([astral(n * EACH, EACH)]) as TextBlock)).toBe('ok');
          // The session the check read its fonts in: another one than the check before's when they were opened again.
          const session = entered.mock.contexts.at(-1);
          if (before !== undefined && session !== before) opened.push(n);
          before = session;
          entered.mockClear();
        }
      } finally {
        entered.mockRestore();
      }
      // The first opening comes once the checks before have made half of what the fonts may take.
      expect(opened.length).toBeGreaterThanOrEqual(2);
      expect(opened[0]! * each).toBeGreaterThan(BUDGET / 2 - 2 * each - 2 * CHARGES.fixed);
      expect(opened[0]! * each).toBeLessThan(BUDGET / 2 + each);
      expect(verdict(checker, MISSING)).toEqual(verdict(await createTextChecker({ fonts: wide, rememberFonts }), MISSING));
    }
  });
});

describe('a text checker whose checks together make more of its fonts than they may take', () => {
  it('checks as a new checker does, check after check, past the memory the fonts may take', { timeout: 120_000 }, async () => {
    expect(PER_CHECK * GLYPH_CHARGE).toBeLessThan(BUDGET / 2);
    for (const rememberFonts of [true, false]) {
      const checker = await createTextChecker({ fonts, rememberFonts });
      // Fifteen checks make more than five times the memory the fonts may take.
      expect(15 * PER_CHECK * GLYPH_CHARGE).toBeGreaterThan(5 * BUDGET);
      for (let n = 0; n < 15; n += 1) {
        expect(verdict(checker, nth(n))).toBe('ok');
        const fresh = await createTextChecker({ fonts, rememberFonts });
        expect(verdict(checker, MISSING)).toEqual(verdict(fresh, MISSING));
      }
    }
  });
});

/** The heap in use after a full collection. */
setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
const heap = (): number => {
  collect();
  collect();
  return process.memoryUsage().heapUsed;
};

describe('a check that the checks before leave too little of the memory for', () => {
  it('is checked again on the fonts read again, as a new checker checks it', { timeout: 120_000 }, async () => {
    // The first check makes less than half of what the fonts may take, so the second starts on the same fonts; the
    // second alone fits, but not with what the first made.
    expect(PER_CHECK * GLYPH_CHARGE).toBeLessThan(BUDGET / 2);
    expect(3 * PER_CHECK * GLYPH_CHARGE).toBeGreaterThan(BUDGET);
    const longer = paragraph([ideographs(PER_CHECK, 2 * PER_CHECK)]) as TextBlock;
    for (const rememberFonts of [true, false]) {
      const fresh = await createTextChecker({ fonts, rememberFonts });
      expect(verdict(fresh, longer)).toBe('ok');
      const checker = await createTextChecker({ fonts, rememberFonts });
      expect(verdict(checker, nth(0))).toBe('ok');
      expect(verdict(checker, longer)).toBe('ok');
    }
  });
});

describe('the memory of a text checker', () => {
  it('stays level over ten openings of its fonts', { timeout: 120_000 }, async () => {
    for (const rememberFonts of [true, false]) {
      const checker = await createTextChecker({ fonts, rememberFonts });
      // Two checks make more than half of what the fonts may take: the fonts are opened again before every second check.
      expect(2 * PER_CHECK * GLYPH_CHARGE).toBeGreaterThan(BUDGET / 2);
      const levels: number[] = [];
      const kept: TextChecker[] = [];
      for (let n = 0; n < 21; n += 1) {
        checker.check(nth(n), OPTIONS);
        if (n % 2 === 0) levels.push(heap());
      }
      // For scale: ten checkers kept, of two checks each, as the books would be if none were let go.
      const before = heap();
      for (let i = 0; i < 10; i += 1) {
        const other = await createTextChecker({ fonts, rememberFonts });
        other.check(nth(2 * i), OPTIONS);
        other.check(nth(2 * i + 1), OPTIONS);
        kept.push(other);
      }
      const tenBooks = heap() - before;
      console.info(`rememberFonts ${rememberFonts}: levels ${levels.map((l) => (l / 1e6).toFixed(1)).join(' ')} MB; ten books hold ${(tenBooks / 1e6).toFixed(1)} MB`);
      // The level after the tenth opening is that after the first, within less than what one book holds.
      expect(levels.at(-1)! - levels[1]!).toBeLessThan(tenBooks / 10);
      expect(kept.length).toBe(10);
    }
  });
});

/** A signal that reads as aborted from its `at`-th read of `aborted` on, and counts its reads. */
const turning = (at: number): { signal: AbortSignal; reads: () => number } => {
  let reads = 0;
  const signal = {
    addEventListener() {},
    removeEventListener() {},
    get aborted() {
      reads += 1;
      return reads >= at;
    },
  } as unknown as AbortSignal;
  return { signal, reads: () => reads };
};

/** The paragraph of check `n`, counting the reads of its content. */
const watched = (n: number): { block: TextBlock; reads: () => number } => {
  let reads = 0;
  const content = nth(n).content;
  const block = {
    type: 'paragraph',
    get content() {
      reads += 1;
      return content;
    },
  } as unknown as TextBlock;
  return { block, reads: () => reads };
};

describe('the opening of the fonts again, within a check', () => {
  /** A checker after two checks: the next check opens its fonts again before anything else. */
  const due = async (rememberFonts: boolean): Promise<TextChecker> => {
    const checker = await createTextChecker({ fonts, rememberFonts });
    checker.check(nth(0), OPTIONS);
    checker.check(nth(1), OPTIONS);
    return checker;
  };

  it('reads the signal of the check: each read while the fonts are opened again can stop it', { timeout: 120_000 }, async () => {
    for (const rememberFonts of [true, false]) {
      // How often a check reads its signal while the fonts are opened, and before its paragraph is read.
      const counted = turning(Infinity);
      const paragraph = watched(2);
      const checker = await due(rememberFonts);
      let before = 0;
      const signal = {
        addEventListener() {},
        get aborted() {
          if (paragraph.reads() === 0) before += 1;
          return counted.signal.aborted;
        },
      } as unknown as AbortSignal;
      checker.check(paragraph.block, { ...OPTIONS, signal });
      expect(paragraph.reads()).toBe(1);
      // Its read when the options are read, one before each font is opened, and those while the fonts are read.
      expect(before).toBeGreaterThanOrEqual(1 + fonts.length);
      for (let at = 2; at <= before; at += 1) {
        const stopped = await due(rememberFonts);
        const turned = turning(at);
        const block = watched(2);
        const error = errorOf(() => stopped.check(block.block, { ...OPTIONS, signal: turned.signal }));
        expect([error.code, error.message]).toEqual(['ABORTED', 'the check was aborted']);
        expect(block.reads()).toBe(0);
        expect(turned.reads()).toBe(at);
        // The checker goes on: the next check opens the fonts and checks.
        expect(verdict(stopped, nth(2))).toBe('ok');
      }
    }
  });

  it('reads the signal of the check when the fonts are read again for a check made once more', { timeout: 120_000 }, async () => {
    // A check that fits alone but not with what the check before left, so it is made once more on the fonts read again.
    const longer = (): { block: TextBlock; reads: () => number } => {
      let reads = 0;
      const content = paragraph([ideographs(PER_CHECK, 2 * PER_CHECK)]).content;
      const block = {
        type: 'paragraph',
        get content() {
          reads += 1;
          return content;
        },
      } as unknown as TextBlock;
      return { block, reads: () => reads };
    };
    const ready = async (): Promise<TextChecker> => {
      const checker = await createTextChecker({ fonts, rememberFonts: false });
      checker.check(nth(0), OPTIONS);
      return checker;
    };
    const checker = await ready();
    // The sessions the fonts are read in, and the checks begun on them: a read of the signal in a session other than
    // the first, before the second check begins, is one of the second reading.
    const entered = vi.spyOn(FontSession.prototype, 'enter');
    const begun = vi.spyOn(FontSession.prototype, 'renew');
    const during: number[] = [];
    let read = 0;
    const block = longer();
    const signal = {
      addEventListener() {},
      get aborted() {
        read += 1;
        if (begun.mock.calls.length === 1 && new Set(entered.mock.contexts).size > 1) during.push(read);
        return false;
      },
    } as unknown as AbortSignal;
    try {
      checker.check(block.block, { ...OPTIONS, signal });
    } finally {
      entered.mockRestore();
      begun.mockRestore();
    }
    // Checked twice: once on the fonts as they were, once on the fonts read again.
    expect(block.reads()).toBe(2);
    expect(during.length).toBeGreaterThan(0);
    // An abort at any of them stops the check before it is made again, and the checker goes on.
    for (const at of during) {
      const stopped = await ready();
      const turned = turning(at);
      const again = longer();
      const error = errorOf(() => stopped.check(again.block, { ...OPTIONS, signal: turned.signal }));
      expect([error.code, error.message]).toEqual(['ABORTED', 'the check was aborted']);
      expect(again.reads()).toBe(1);
      expect(verdict(stopped, nth(3))).toBe('ok');
    }
  });

  it('is within the time limit of the check', { timeout: 120_000 }, async () => {
    for (const rememberFonts of [true, false]) {
      const checker = await due(rememberFonts);
      const block = watched(2);
      const error = errorOf(() => checker.check(block.block, { ...OPTIONS, timeoutMs: 0.000_001 }));
      expect([error.code, error.message]).toEqual(['TIMEOUT', 'the check took longer than 0.000001 ms']);
      expect(block.reads()).toBe(0);
      expect(verdict(checker, nth(2))).toBe('ok');
    }
  });
});

describe('one check that makes more of the fonts than they may take', () => {
  /** 16,000 code points, half in each of the two fonts: each half under the memory, both over it. */
  const both = paragraph([text(ideographs(0, 8_000), { font: ONE }), text(ideographs(8_000, 8_000), { font: TWO })]) as TextBlock;
  const refusal = { code: 'LIMIT_EXCEEDED', message: `the tables read from the fonts take more than ${BUDGET} bytes`, details: { limit: 'maxFontTables', value: BUDGET } };

  it('is refused, on a new checker and on one whose fonts were opened again', { timeout: 120_000 }, async () => {
    expect(8_000 * GLYPH_CHARGE).toBeLessThan(BUDGET);
    expect(16_000 * GLYPH_CHARGE).toBeGreaterThan(BUDGET);
    for (const rememberFonts of [true, false]) {
      const checker = await createTextChecker({ fonts, rememberFonts });
      expect(verdict(checker, both)).toEqual(refusal);
      for (let n = 0; n < 6; n += 1) {
        expect(verdict(checker, nth(n))).toBe('ok');
        expect(verdict(checker, both)).toEqual(refusal);
      }
      // Each half alone is checked.
      expect(verdict(checker, paragraph([text(ideographs(0, 8_000), { font: ONE })]) as TextBlock)).toBe('ok');
      expect(verdict(checker, paragraph([text(ideographs(8_000, 8_000), { font: TWO })]) as TextBlock)).toBe('ok');
    }
  });

  it('does not stop the checks after it', { timeout: 120_000 }, async () => {
    const checker = await createTextChecker({ fonts });
    expect(verdict(checker, both)).toEqual(refusal);
    for (let n = 0; n < 4; n += 1) expect(verdict(checker, nth(n))).toBe('ok');
  });
});
