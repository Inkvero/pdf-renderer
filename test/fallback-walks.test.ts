// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// When fontkit's code is not the pinned one, the copied lookup code stands aside and fontkit's own runs, counted from
// outside (the fallback). Its counts must hold every glyph a lookup walks past, also glyphs the lookup ignores, so that
// the bound on layout work and the time limit hold on that path as on the copied one.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import { OTProcessor } from 'fontkit/shapers/DefaultShaper';
import { clearMemory } from '../src/index.ts';
import { TABLE_SIZES as S } from '../src/font-limits.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { glyphOf, gsubTable } from './support/font-build.ts';
import { withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

type Methods = Record<string, unknown>;
const INTER = loadFont('Inter-Regular.ttf');
const Q = glyphOf(INTER, 0x71);
const Z = glyphOf(INTER, 0x7a);


/** Big-endian 16-bit numbers. */
const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const tagOf = (tag: string): number[] => [...tag].map((c) => c.charCodeAt(0));
const coverageOf = (...glyphs: number[]): number[] => u16(1, glyphs.length, ...glyphs);

/**
 * A GSUB or GPOS table whose scripts `DFLT` and `latn` apply one feature, `feature`, with one lookup of `type` that
 * ignores marks, `subtables` times the same subtable (`subtable`, with offsets from its own start).
 */
const layoutTable = (feature: string, type: number, subtable: number[], subtables = 1): Uint8Array => {
  const scripts = [...u16(2), ...tagOf('DFLT'), ...u16(14), ...tagOf('latn'), ...u16(14), ...u16(4, 0), ...u16(0, 0xffff, 1, 0)];
  const features = [...u16(1), ...tagOf(feature), ...u16(8), ...u16(0, 1, 0)];
  const lookup = [...u16(type, 0x0008, subtables), ...u16(...Array.from({ length: subtables }, () => 6 + 2 * subtables)), ...subtable];
  const lookups = [...u16(1, 4), ...lookup];
  const head = u16(1, 0, 10, 10 + scripts.length, 10 + scripts.length + features.length);
  return new Uint8Array([...head, ...scripts, ...features, ...lookups]);
};

const counts = globalThis as { __fontCounts?: Record<string, number> };

/** The render function of a fresh copy of the package, with fontkit's code changed so that the fallback is used. */
const fallback = async (): Promise<{ render: typeof import('../src/index.ts').render; fontLookups: typeof import('../src/index.ts').fontLookups; restore: () => void }> => {
  const owner = OTProcessor.prototype as Methods;
  const applyLookups = owner.applyLookups as (...args: unknown[]) => unknown;
  owner.applyLookups = function (this: unknown, ...args: unknown[]) {
    return applyLookups.apply(this, args);
  };
  vi.resetModules();
  const entry = await import('../src/index.ts');
  return { render: entry.render, fontLookups: entry.fontLookups, restore: () => void (owner.applyLookups = applyLookups) };
};

/** The glyphs fontkit's glyph iterator walks while `work` runs, past the glyphs a lookup ignores too. */
const walksDuring = async (work: () => Promise<unknown>): Promise<number> => {
  // fontkit's iterator class, as a layout of the pinned fontkit makes it.
  const font = fontkit.create(INTER) as unknown as { layout(text: string): unknown; _layoutEngine: { engine: { GSUBProcessor: { glyphIterator: object } } } };
  font.layout('a');
  const prototype = Object.getPrototypeOf(font._layoutEngine.engine.GSUBProcessor.glyphIterator) as { move(direction: number): unknown; index: number };
  const move = prototype.move;
  let walked = 0;
  prototype.move = function (this: { index: number }, direction: number) {
    const from = this.index;
    const glyph = move.call(this, direction);
    walked += Math.abs(this.index - from);
    return glyph;
  };
  try {
    await work();
  } finally {
    prototype.move = move;
  }
  return walked;
};

const documentOf = (text: string): DocumentNode => ({
  meta: { title: 'Walks', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [{ type: 'paragraph', content: [text] }],
});
const optionsOf = (data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], ...more });

afterEach(() => {
  vi.restoreAllMocks();
  delete counts.__fontCounts;
  clearMemory();
});

describe('the counts of layout when fontkit runs its own lookup code', () => {
  it('hold every glyph a ligature lookup that ignores marks walks past, for each ligature it tries', { timeout: 60_000 }, async () => {
    // Many ligatures for `q`, none of which is found, each looked for past all the marks after it.
    const font = withTable(INTER, 'GSUB', gsubTable([{ ligatures: { glyph: Q, count: 20_000, components: [Z], ignoreMarks: true } }]));
    const text = `q${'\u0323'.repeat(500)}b`;
    const { render, fontLookups, restore } = await fallback();
    try {
      expect(fontLookups()).toStrictEqual({ fast: false, reason: 'version' });
      counts.__fontCounts = {};
      const walked = await walksDuring(() => render(documentOf(text), optionsOf(font)));
      expect(walked).toBeGreaterThan(20_000 * 500);
      expect(counts.__fontCounts.steps).toBeGreaterThanOrEqual(walked);
    } finally {
      restore();
    }
  });

  it('count a twin of a kept font into the render that lays the text out', { timeout: 60_000 }, async () => {
    const font = withTable(INTER, 'GSUB', gsubTable([{ ligatures: { glyph: Q, count: 20_000, components: [Z], ignoreMarks: true } }]));
    const text = `q${'\u0323'.repeat(500)}b`;
    const { render, restore } = await fallback();
    try {
      const seen: number[] = [];
      for (let i = 0; i < 2; i += 1) {
        counts.__fontCounts = {};
        await render(documentOf(text), optionsOf(font));
        seen.push(counts.__fontCounts.steps!);
      }
      expect(seen[0]).toBeGreaterThan(20_000 * 500);
      expect(seen[1]).toBe(seen[0]);
    } finally {
      restore();
    }
  });

  // One kind of lookup each, at a `q` with marks after it (or before it, for what looks back), every lookup ignoring
  // marks: what the lookup walks past is the marks, as often as its subtables and rules make it look.
  const B = glyphOf(INTER, 0x62);
  const marks = '\u0323'.repeat(400);
  const after = `q${marks}b`;
  const before = `b${marks}q`;
  // A set of `count` rules, each the same rule written once after the offsets.
  const rules = (count: number, rule: number[]): number[] => [...u16(count), ...u16(...Array.from({ length: count }, () => 2 + 2 * count)), ...rule];
  const gsub = (type: number, subtable: number[], subtables = 1) => () => withTable(INTER, 'GSUB', layoutTable('ccmp', type, subtable, subtables));
  const gpos = (type: number, subtable: number[], subtables = 1) => () => withTable(INTER, 'GPOS', layoutTable('kern', type, subtable, subtables));
  const kinds: [string, () => Uint8Array, string][] = [
    // Context, by glyphs: rules of `q` and a glyph that is not there.
    ['context by glyphs', gsub(5, [...u16(1, 8, 1, 14), ...coverageOf(Q), ...rules(2_000, u16(2, 0, Z))]), after],
    // Context, by classes: every glyph in class 0, rules asking for class 1 after it.
    ['context by classes', gsub(5, [...u16(2, 10, 16, 1, 22), ...coverageOf(Q), ...u16(1, 0, 0), ...rules(2_000, u16(2, 0, 1))]), after],
    // Context, by coverages: `q` and a glyph that is not there, the same subtable many times.
    ['context by coverages', gsub(5, [...u16(3, 2, 0, 10, 16), ...coverageOf(Q), ...coverageOf(Z)], 2_000), after],
    // Chaining context, by glyphs: rules asking for a glyph before `q`, or after it, that is not there.
    ['chaining context by glyphs, looking back', gsub(6, [...u16(1, 8, 1, 14), ...coverageOf(Q), ...rules(2_000, u16(1, Z, 1, 0, 0))]), before],
    ['chaining context by glyphs, looking ahead', gsub(6, [...u16(1, 8, 1, 14), ...coverageOf(Q), ...rules(2_000, u16(0, 1, 1, Z, 0))]), after],
    // Chaining context, by classes: every glyph in class 0, rules asking for class 1 before it.
    ['chaining context by classes', gsub(6, [...u16(2, 14, 20, 20, 20, 1, 26), ...coverageOf(Q), ...u16(1, 0, 0), ...rules(2_000, u16(1, 1, 1, 0, 0))]), before],
    // Chaining context, by coverages: `b` before `q` and a glyph after it that is not there, the same subtable many times.
    ['chaining context by coverages', gsub(6, [...u16(3, 1, 16, 1, 22, 1, 28, 0), ...coverageOf(B), ...coverageOf(Q), ...coverageOf(Z)], 2_000), before],
    // Pair positioning: from `q` to the next glyph that is not a mark, the same subtable many times.
    ['pair positioning', gpos(2, [...u16(1, 12, 4, 0, 1, 18), ...coverageOf(Q), ...u16(1, Z, 0)], 2_000), after],
    // Cursive attachment: from `q` to the next glyph that is not a mark, the same subtable many times.
    ['cursive attachment', gpos(3, [...u16(1, 10, 1, 0, 0), ...coverageOf(Q)], 2_000), after],
  ];
  for (const [kind, build, text] of kinds) {
    it(`hold every glyph a lookup walks past: ${kind}`, { timeout: 60_000 }, async () => {
      const font = build();
      const { render, restore } = await fallback();
      try {
        counts.__fontCounts = {};
        const walked = await walksDuring(() => render(documentOf(text), optionsOf(font)));
        expect(walked).toBeGreaterThan(400 * 1_000);
        expect(counts.__fontCounts.steps).toBeGreaterThanOrEqual(walked);
      } finally {
        restore();
      }
    });
  }

  // The lists of a subtable the lookup goes through at each glyph: the glyphs one becomes, the ligatures that start
  // with it, the pairs it is the first of.
  const A = glyphOf(INTER, 0x61);
  /** Pair positioning by glyphs: for `q` and for `z` a set of `count` pairs, each with a glyph that is not in the text. */
  const pairSets = (count: number): number[] => {
    const set = u16(count, ...Array.from({ length: count }, () => A));
    const [first, second] = Q < Z ? [Q, Z] : [Z, Q];
    return [...u16(1, 14 + 2 * set.length, 0, 0, 2, 14, 14 + set.length), ...set, ...set, ...coverageOf(first, second)];
  };
  const gone: [string, (count: number) => Uint8Array, string][] = [
    ['ligatures', (count) => withTable(INTER, 'GSUB', gsubTable([{ ligatures: { glyph: Q, count, components: [Z] } }])), 'q'],
    ['pairs', (count) => gpos(2, pairSets(count))(), 'qz'],
  ];
  const listed = 15_000;
  for (const [kind, build, unit] of gone) {
    it(`hold each item of the lists gone through at each glyph: ${kind}`, { timeout: 60_000 }, async () => {
      const { render, restore } = await fallback();
      try {
        // Each glyph more goes through its list once more: the steps it adds, beside a font whose lists are of one.
        const added = async (count: number): Promise<number> => {
          const steps: number[] = [];
          for (const glyphs of [20, 60]) {
            counts.__fontCounts = {};
            await render(documentOf(unit.repeat(glyphs / unit.length)), optionsOf(build(count)));
            steps.push(counts.__fontCounts.steps!);
          }
          return steps[1]! - steps[0]!;
        };
        expect((await added(listed)) - (await added(1))).toBeGreaterThanOrEqual(40 * (listed - 1));
      } finally {
        restore();
      }
    });
  }

  it('count what they keep to count the lists of a layout table with the table', { timeout: 60_000 }, async () => {
    const { render, restore } = await fallback();
    const { TableReader } = await import('../src/font-reader.ts');
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    try {
      await render(documentOf('qzqz'), optionsOf(gone[1]![1](3)));
      // Kept by the count of work alone: no object of the table, so no step.
      const kept = held.mock.calls.filter(([, steps]) => steps === 0).map(([bytes]) => bytes);
      expect(kept.filter((bytes) => bytes === S.layoutList).length).toBeGreaterThanOrEqual(1);
      expect(kept.filter((bytes) => bytes === S.layoutItem).length).toBeGreaterThanOrEqual(2);
      expect(kept.filter((bytes) => bytes === S.lookupWeight).length).toBeGreaterThanOrEqual(1);
    } finally {
      restore();
    }
  });

  it('hold the glyphs of a run to their bound where a lookup makes many of one', { timeout: 60_000 }, async () => {
    const multiplied = (count: number): Uint8Array => withTable(INTER, 'GSUB', gsubTable([{ multiple: { glyph: A, into: Array.from({ length: count }, () => B) } }]));
    const { render, restore } = await fallback();
    try {
      // Four characters: at most 16 x 4 + 64 = 128 glyphs.
      await render(documentOf('aaaa'), optionsOf(multiplied(32)));
      await expect(render(documentOf('aaaa'), optionsOf(multiplied(33)))).rejects.toThrow('its layout rules make too many glyphs of a text');
    } finally {
      restore();
    }
  });
});
