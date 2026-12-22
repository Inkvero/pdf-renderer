// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Apple's layout tables (`morx`) are run by fontkit's state machines, which hold each layout to a limit of their own on
// steps that do not advance. The work of each run must still be held to the bound on layout work and to the time limit:
// a run is checked before it starts as if it used all the steps left, and every glyph moved in the run's array, and every
// character a ligature gathers, is counted as it is moved.

import { readFileSync } from 'node:fs';
import * as fontkit from 'fontkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FontBook, fingerprint } from '../src/fonts.ts';
import { clearMemory, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { COUNTED_ARRAY_METHODS, FONTKIT_APPLE_CODE, ShapingMeter } from '../src/text/shaping-meter.ts';
import { glyphOf } from './support/font-build.ts';
import { morxInsertingReordering, morxLigature, morxLigatureThenContextual, morxReordering, withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');
const [A, B, Z] = [0x61, 0x62, 0x7a].map((code) => glyphOf(INTER, code)) as [number, number, number];
const REORDERING = withTable(INTER, 'morx', morxReordering([B, Z]));
const GLYPHS = (fontkit.create(Buffer.from(INTER)) as unknown as { numGlyphs: number }).numGlyphs;
const counts = globalThis as { __fontCounts?: Record<string, number> };

const documentOf = (texts: string[], size = 10): DocumentNode => ({
  meta: { title: 'Order', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size },
  content: texts.map((text) => ({ type: 'paragraph', content: [text] })),
});
const optionsOf = (more: Partial<RenderOptions> = {}, data: Uint8Array = REORDERING): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], ...more });
/** A word the table reorders from its first glyph to its last, `middle` glyphs between. */
const word = (middle: number): string => `bb${'a'.repeat(middle)}zz`;

afterEach(() => {
  vi.restoreAllMocks();
  delete counts.__fontCounts;
  clearMemory();
});

describe('layout by Apple layout tables', () => {
  it('checks each run of a subtable before it starts, as if it took every step the library still allows', async () => {
    const checked = vi.spyOn(ShapingMeter.prototype, 'ahead');
    await render(documentOf([word(4)]), optionsOf());
    // Eight glyphs: one step for each and one more, and the library's limit for a short text.
    expect(checked.mock.calls.map(([width]) => width)).toContain(1 + 8 + 65_536);
  });

  it('leaves the array of a run a plain array once it is laid out', () => {
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: REORDERING }], {});
    const font = book.face('Inter', 400, false)._font as unknown as { layout(text: string): { glyphs: unknown[] } };
    const run = book.session.enter(() => font.layout(word(40)));
    expect(run.glyphs.length).toBeGreaterThan(40);
    // The methods that count its moves were the array's for the time of the layout only.
    expect(Object.getPrototypeOf(run.glyphs)).toBe(Array.prototype);
    expect(Object.getOwnPropertyNames(run.glyphs).filter((name) => name !== 'length' && !/^\d+$/.test(name))).toEqual([]);
  });

  it('counts every glyph a reordering moves', async () => {
    counts.__fontCounts = {};
    await render(documentOf([word(100)]), optionsOf());
    // Each of the library's 4,096 steps a glyph counts the 104 glyphs it reorders.
    expect(counts.__fontCounts.steps).toBeGreaterThan(4_096 * 104 * 100);
  });

  it('answers inside the time limit for a long text laid out with reordering', { timeout: 30_000 }, async () => {
    const timeoutMs = 400;
    const started = performance.now();
    await expect(render(documentOf(Array.from({ length: 40 }, (_, i) => word(200 + i))), optionsOf({ timeoutMs }))).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(performance.now() - started).toBeLessThan(1.25 * timeoutMs);
  });

  it('answers inside the time limit for one long run laid out with reordering', { timeout: 30_000 }, async () => {
    const timeoutMs = 400;
    const font = withTable(INTER, 'morx', morxReordering([B, Z], 3));
    const started = performance.now();
    // At this size the whole text is one line, and one run.
    await expect(render(documentOf([`bz${'a'.repeat(2_000)}z`], 0.1), optionsOf({ timeoutMs }, font))).rejects.toMatchObject({ code: expect.stringMatching(/^(TIMEOUT|DOCUMENT_INVALID)$/) });
    expect(performance.now() - started).toBeLessThan(1.25 * timeoutMs);
  });

  for (const [name, count, verb, middle] of [
    ['one', 7, 3, 2_000],
    ['another', 15, 1, 500],
  ] as const) {
    it(`answers inside the time limit when a run is lengthened and reordered (${name})`, { timeout: 30_000 }, async () => {
      const timeoutMs = 400;
      const font = withTable(INTER, 'morx', morxInsertingReordering(A, B, Z, count, verb));
      const started = performance.now();
      await expect(render(documentOf([`bz${'a'.repeat(middle)}`], 0.1), optionsOf({ timeoutMs }, font))).rejects.toMatchObject({ code: expect.stringMatching(/^(TIMEOUT|DOCUMENT_INVALID)$/) });
      expect(performance.now() - started).toBeLessThan(1.25 * timeoutMs);
    });
  }

  it('reads the clock inside a run whose steps do not advance', async () => {
    const ticks = vi.spyOn(ShapingMeter.prototype, 'tick');
    const font = withTable(INTER, 'morx', morxReordering([B, Z], 0));
    const done = await render(documentOf([`bz${'a'.repeat(2_000)}z`], 0.1), optionsOf({}, font));
    expect(done.pageCount).toBe(1);
    // Each of the library's 4,096 steps a glyph is counted, also when it moves no glyph.
    const steps = ticks.mock.calls.reduce((sum, [count]) => sum + count, 0);
    expect(steps).toBeGreaterThan(4_000 * 2_000);
  });

  it('counts, once a run is done, every step it took, also the steps that do not advance', async () => {
    const ticks = vi.spyOn(ShapingMeter.prototype, 'tick');
    const added = vi.spyOn(ShapingMeter.prototype, 'add');
    const font = withTable(INTER, 'morx', morxReordering([B, Z], 0));
    const done = await render(documentOf([`bz${'a'.repeat(2_000)}z`], 0.1), optionsOf({}, font));
    expect(done.pageCount).toBe(1);
    const sum = (calls: number[][]): number => calls.reduce((total, [count]) => total + count!, 0);
    // The clock was read at every so many steps; the work counted is at least every step taken, advancing or not.
    expect(sum(ticks.mock.calls)).toBeGreaterThan(4_000 * 2_000);
    expect(sum(added.mock.calls)).toBeGreaterThanOrEqual(sum(ticks.mock.calls));
  });

  it('counts every glyph the last pass moves when it takes deleted glyphs out', async () => {
    counts.__fontCounts = {};
    const font = withTable(INTER, 'morx', morxInsertingReordering(A, B, Z, 15, 0, 0xffff));
    const done = await render(documentOf(['a'.repeat(500)], 0.1), optionsOf({}, font));
    expect(done.pageCount).toBe(1);
    // Fifteen deleted glyphs after each `a`, taken out from the end: each moves the glyphs kept after it.
    expect(counts.__fontCounts.steps).toBeGreaterThan(15 * ((500 * 499) / 2));
  });

  it('counts every character a ligature gathers, with the copied ligature step and with fontkit\'s own', async () => {
    const font = withTable(INTER, 'morx', morxLigature(A, Z, GLYPHS));
    const text = `a${'z'.repeat(1_500)}`;
    const laid = async (): Promise<[number, Uint8Array]> => {
      counts.__fontCounts = {};
      const done = await render(documentOf([text], 0.1), optionsOf({}, font));
      clearMemory();
      return [counts.__fontCounts.steps ?? 0, done.pdf];
    };
    const [copied, pdf] = await laid();
    // Each `z` joins the glyph before it, which holds every character so far.
    expect(copied).toBeGreaterThan((1_500 * 1_499) / 2);
    // fontkit's own ligature step, as when its code is not the code copied: counted as it reads the characters.
    const made = fontkit.create(Buffer.from(font)) as unknown as { layout(text: string): unknown; _layoutEngine: { engine: { morxProcessor: object } } };
    made.layout('az');
    const prototype = Object.getPrototypeOf(made._layoutEngine.engine.morxProcessor) as { processLigature: (...args: unknown[]) => unknown };
    const own = prototype.processLigature;
    prototype.processLigature = function (this: unknown, ...args: unknown[]) {
      return own.apply(this, args);
    };
    try {
      const [counted, again] = await laid();
      expect(counted).toBeGreaterThan((1_500 * 1_499) / 2);
      expect(Buffer.from(again).equals(Buffer.from(pdf))).toBe(true);
    } finally {
      prototype.processLigature = own;
    }
  });

  describe('the characters of a glyph, counted at each step of a run that sets it', () => {
    const X = glyphOf(INTER, 0x62);
    const font = withTable(INTER, 'morx', morxLigatureThenContextual(A, Z, X, GLYPHS));
    /** fontkit's own ligature step in place of the copy, as when its code is not the code copied. */
    const withOwnLigature = async <T,>(run: () => Promise<T>): Promise<T> => {
      const made = fontkit.create(Buffer.from(font)) as unknown as { layout(text: string): unknown; _layoutEngine: { engine: { morxProcessor: object } } };
      made.layout('az');
      const prototype = Object.getPrototypeOf(made._layoutEngine.engine.morxProcessor) as { processLigature: (...args: unknown[]) => unknown };
      const own = prototype.processLigature;
      prototype.processLigature = function (this: unknown, ...args: unknown[]) {
        return own.apply(this, args);
      };
      try {
        return await run();
      } finally {
        prototype.processLigature = own;
      }
    };

    for (const [name, around] of [
      ['with the copied ligature step', <T,>(run: () => Promise<T>): Promise<T> => run()],
      ["with fontkit's own", withOwnLigature],
    ] as const) {
      it(`counts the characters of the glyph at each step (${name})`, async () => {
        const added = vi.spyOn(ShapingMeter.prototype, 'add');
        const done = await around(() => render(documentOf([`a${'z'.repeat(100)}`], 0.1), optionsOf({}, font)));
        expect(done.pageCount).toBe(1);
        // Each of the library's 4,096 steps a glyph counts the 101 characters of the glyph it sets.
        const steps = added.mock.calls.reduce((sum, [count]) => sum + count, 0);
        expect(steps).toBeGreaterThan(4_000 * 101 * 101);
      });

      it(`counts the characters of the glyph at each step where that glyph was made before for other characters (${name})`, async () => {
        const added = vi.spyOn(ShapingMeter.prototype, 'add');
        // The glyph put in is made first for its own character, so each step makes another object of it for the 101.
        const done = await around(() => render(documentOf(['b', `a${'z'.repeat(100)}`], 0.1), optionsOf({}, font)));
        expect(done.pageCount).toBe(1);
        const steps = added.mock.calls.reduce((sum, [count]) => sum + count, 0);
        // Counted where the step asks for the glyph, and again where the other object of it is made.
        expect(steps).toBeGreaterThan(1.5 * 4_000 * 101 * 101);
      });

      it(`answers inside the time limit for a long text (${name})`, { timeout: 30_000 }, async () => {
        const timeoutMs = 400;
        const started = performance.now();
        await around(() =>
          expect(render(documentOf([`a${'z'.repeat(1_500)}`], 0.1), optionsOf({ timeoutMs }, font))).rejects.toMatchObject({ code: expect.stringMatching(/^(TIMEOUT|DOCUMENT_INVALID)$/) }),
        );
        expect(performance.now() - started).toBeLessThan(1.25 * timeoutMs);
      });
    }
  });

  it('copies the ligature step only from the fontkit code it was copied from', () => {
    const made = fontkit.create(Buffer.from(withTable(INTER, 'morx', morxLigature(A, Z, GLYPHS)))) as unknown as { layout(text: string): unknown; _layoutEngine: { engine: { morxProcessor: object } } };
    made.layout('az');
    const prototype = Object.getPrototypeOf(made._layoutEngine.engine.morxProcessor) as Record<string, object>;
    for (const [key, code] of Object.entries(FONTKIT_APPLE_CODE)) expect(fingerprint(Function.prototype.toString.call(prototype[key.slice(key.indexOf('.') + 1)])), key).toBe(code);
  });

  it("counts every array method by which fontkit's code for Apple's tables changes an array", () => {
    const source = readFileSync(new URL('formats/TTFFont.js', import.meta.resolve('fontkit')), 'utf8');
    const start = source.indexOf('//#region src/aat/');
    const end = source.indexOf('//#endregion', source.lastIndexOf('//#region src/aat/'));
    expect(start).toBeGreaterThan(0);
    const code = source.slice(start, end);
    expect(code).toContain('AATMorxProcessor = class');
    // Every method of an array that changes it, called anywhere in that code, is one the run's array counts.
    const changing = ['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift'];
    const called = new Set([...code.matchAll(/\.([A-Za-z]+)\s*\(/g)].map((match) => match[1]!).filter((name) => changing.includes(name)));
    expect([...called].filter((name) => !(COUNTED_ARRAY_METHODS as readonly string[]).includes(name))).toEqual([]);
    expect(called).toContain('splice');
    // Nor is an array changed through its length, or by an array method borrowed from elsewhere.
    expect(code).not.toMatch(/\.length\s*=[^=]/);
    expect(code).not.toMatch(/Array\.prototype|\.(apply|call)\s*\(/);
    for (const name of changing) expect(COUNTED_ARRAY_METHODS).toContain(name);
  });
});
