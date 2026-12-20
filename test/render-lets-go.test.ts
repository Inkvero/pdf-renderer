// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What a render reads of its fonts is held by the render, and by the font memory for the fonts it keeps; nothing else
// holds it once the render has ended. Renders run one after another without the event loop turning between them (a
// loop of awaited renders that never wait for anything else) must let go of what each read as well as renders with a
// turn between them do: the fonts the memory forgets are then gone, and so is every render's own state.

import { queryObjects, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as fontkit from 'fontkit';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FontSession } from '../src/font-reader.ts';
import { ShapingMeter } from '../src/text/shaping-meter.ts';
import { RenderError, clearMemory, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { gdefOf, withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');
const FONT_CLASS = Object.getPrototypeOf(fontkit.create(Buffer.from(INTER))).constructor as new () => unknown;
const GLYPHS = (fontkit.create(Buffer.from(INTER)) as unknown as { numGlyphs: number }).numGlyphs;
const counts = globalThis as { __fontCounts?: unknown };

/** Inter with one more table of its own: other bytes, so that the font memory takes it for another file. */
const fileOf = (n: number): Uint8Array => withTable(INTER, 'zz' + String(n).padStart(2, '0'), new Uint8Array([n & 255, n >> 8, 0, 0]));
const documentOf = (text: string): DocumentNode => ({
  meta: { title: 'Kept', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [{ type: 'paragraph', content: [text] }],
});
const optionsOf = (data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], ...more });

/** Objects of the class alive now, after a full collection. */
setFlagsFromString('--expose-gc');
// The optimizing compiler, working beside the tests, holds the objects it compiles code for until its job is installed:
// compiled where the tests run, nothing it holds is counted.
setFlagsFromString('--no-concurrent-recompilation');
setFlagsFromString('--no-concurrent-osr');
const collect = runInNewContext('gc') as () => void;
const alive = (type: abstract new (...args: never[]) => unknown): number => {
  collect();
  collect();
  return queryObjects(type as never, { format: 'count' }) as number;
};

/** One more than the font memory keeps. */
const FILES = 64 + 6;

beforeEach(() => {
  delete counts.__fontCounts;
  clearMemory();
});
afterAll(() => clearMemory());

describe('renders one after another', () => {
  for (const turn of [false, true]) {
    it(`let go of the fonts the memory forgets and of their own state${turn ? ', with a turn of the event loop between them' : ', in one turn'}`, { timeout: 60_000 }, async () => {
      // What the tests before left is let go at a turn of the event loop.
      await new Promise((resolve) => setImmediate(resolve));
      const sessions = alive(FontSession);
      const fonts = alive(FONT_CLASS);
      // Each render a file of its own: past 64 files the memory forgets the one used least recently.
      for (let n = 0; n < FILES; n += 1) {
        // A character the font does not have: the render ends at its first block, before it gives way to the event loop.
        const error = await render(documentOf('Seeds and bulbs ก.'), optionsOf(fileOf(n))).then(
          () => undefined,
          (rejected: unknown) => rejected,
        );
        expect((error as RenderError).code).toBe('MISSING_GLYPH');
        if (turn) await new Promise((resolve) => setImmediate(resolve));
      }
      // No session of a render is left; of the font objects, the 64 the memory keeps and no more.
      expect(alive(FontSession)).toBe(sessions);
      expect(alive(FONT_CLASS) - fonts).toBeLessThanOrEqual(64);
    });
  }
});

describe('renders without the font memory', () => {
  it('leave nothing of their fonts behind, in one turn', { timeout: 60_000 }, async () => {
    await new Promise((resolve) => setImmediate(resolve));
    const sessions = alive(FontSession);
    const fonts = alive(FONT_CLASS);
    // Pages and rejections in turn; the rejections are kept, as a caller that logs them later would.
    const kept: unknown[] = [];
    for (let n = 0; n < 8; n += 1) {
      kept.push(
        await render(documentOf(n % 2 === 0 ? 'Seeds and bulbs.' : 'Seeds and bulbs ก.'), optionsOf(fileOf(n), { rememberFonts: false })).then(
          () => undefined,
          (rejected: unknown) => rejected,
        ),
      );
    }
    expect(kept.filter((error) => error instanceof RenderError)).toHaveLength(4);
    expect(alive(FontSession)).toBe(sessions);
    // The last render's document may still be reachable from the stack of its caller until the event loop turns, but not
    // its fonts: the document let go of them once its output ended.
    expect(alive(FONT_CLASS)).toBe(fonts);
  });
});

describe('a render stopped as a run of its text begins', () => {
  it('leaves no meter of its own behind', { timeout: 60_000 }, async () => {
    // 2,048 class ranges: the first count of a run, made as it begins, soon passes the steps between two looks at the clock,
    // so the clock is read as a run begins; the signal reads as aborted only then.
    const font = withTable(INTER, 'GDEF', gdefOf(2_048, 0, GLYPHS));
    let beginning = false;
    const begin = ShapingMeter.prototype.begin;
    const spy = vi.spyOn(ShapingMeter.prototype, 'begin').mockImplementation(function (this: ShapingMeter, ...args: Parameters<ShapingMeter['begin']>) {
      beginning = true;
      try {
        return begin.apply(this, args);
      } finally {
        beginning = false;
      }
    });
    const signal = {
      addEventListener() {},
      removeEventListener() {},
      get aborted() {
        return beginning;
      },
    } as unknown as AbortSignal;
    await new Promise((resolve) => setImmediate(resolve));
    const meters = alive(ShapingMeter);
    try {
      const error = await render(documentOf('Seeds and bulbs for the garden. '.repeat(7).slice(0, 200)), optionsOf(font, { signal, rememberFonts: false })).then(
        () => undefined,
        (rejected: unknown) => rejected,
      );
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('ABORTED');
      // Stopped by the clock read as a run began.
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(alive(ShapingMeter)).toBe(meters);
  });
});
