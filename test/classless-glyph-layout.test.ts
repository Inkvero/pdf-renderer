// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// In a font whose GDEF table gives no glyph classes, fontkit finds whether a glyph is a mark from its code points, each
// time a substitution sets the glyph: for a glyph made of many characters, that is work in proportion to them. It is
// counted for the layout under way, by the copied lookup code and by the meter of fontkit's own, so that the bound on
// layout work and the time limit hold.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { OTProcessor } from 'fontkit/shapers/DefaultShaper';
import { clearMemory, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { ShapingMeter } from '../src/text/shaping-meter.ts';
import { glyphOf } from './support/font-build.ts';
import { withTable, withTablesRenamed } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

type Methods = Record<string, unknown>;
const INTER = loadFont('Inter-Regular.ttf');
/** U+0301, a combining mark. */
const MARK = 0x301;
const M = glyphOf(INTER, MARK);
const counts = globalThis as { __fontCounts?: Record<string, number> };

/** The substitutions that set the id of the glyph they are at, and a ligature of that glyph alone, which makes it anew. */
type Kind = 'single' | 'multiple' | 'alternate' | 'reverse' | 'ligature';

/**
 * A GSUB table whose feature `ccmp` applies, in this order: a ligature of `length` glyphs `M` into one `M`, which holds
 * all their code points; then `lists` times a chaining context at glyph `M` that calls, `calls` times over, a
 * substitution of `kind` of `M` by itself.
 */
const gsubOf = (length: number, lists: number, calls: number, kind: Kind = 'single'): Uint8Array => {
  const out: number[] = [];
  const u16 = (...values: number[]): void => {
    for (const value of values) out.push((value >> 8) & 0xff, value & 0xff);
  };
  const tag = (value: string): void => {
    for (const c of value) out.push(c.charCodeAt(0));
  };
  const later = (from: number): (() => void) => {
    const place = out.length;
    u16(0);
    return () => {
      const value = out.length - from;
      out[place] = (value >> 8) & 0xff;
      out[place + 1] = value & 0xff;
    };
  };
  u16(1, 0);
  const scriptList = later(0);
  const featureList = later(0);
  const lookupList = later(0);
  scriptList();
  const scripts = out.length;
  u16(2);
  const records = ['DFLT', 'latn'].map((name) => {
    tag(name);
    return later(scripts);
  });
  for (const record of records) {
    record();
    const script = out.length;
    const langSys = later(script);
    u16(0);
    langSys();
    u16(0, 0xffff, 1, 0);
  }
  featureList();
  const features = out.length;
  u16(1);
  tag('ccmp');
  const feature = later(features);
  feature();
  u16(0, 1 + lists, 0, ...Array.from({ length: lists }, () => 1));
  lookupList();
  const list = out.length;
  u16(3);
  const [ligature, chain, single] = [later(list), later(list), later(list)];
  // Lookup 2 first, so that every offset to a lookup fits in 16 bits.
  single();
  {
    const start = out.length;
    u16({ single: 1, multiple: 2, alternate: 3, reverse: 8, ligature: 4 }[kind], 0, 1);
    const subtable = later(start);
    subtable();
    const at = out.length;
    u16(1);
    const coverage = later(at);
    if (kind === 'single') u16(0);
    else if (kind === 'reverse') u16(0, 0, 1, M);
    else if (kind === 'ligature') {
      // One set of one ligature: the glyph alone.
      u16(1);
      const set = later(at);
      set();
      const setAt = out.length;
      u16(1);
      const entry = later(setAt);
      entry();
      u16(M, 1);
    } else {
      // One sequence, or one set of alternates, of the glyph itself.
      u16(1);
      const one = later(at);
      one();
      u16(1, M);
    }
    coverage();
    u16(1, 1, M);
  }
  ligature();
  {
    const start = out.length;
    u16(4, 0, 1);
    const subtable = later(start);
    subtable();
    const at = out.length;
    u16(1);
    const coverage = later(at);
    u16(1);
    const set = later(at);
    coverage();
    u16(1, 1, M);
    set();
    const setAt = out.length;
    u16(1);
    const entry = later(setAt);
    entry();
    u16(M, length, ...Array.from({ length: length - 1 }, () => M));
  }
  chain();
  {
    const start = out.length;
    u16(6, 0, 1);
    const subtable = later(start);
    subtable();
    const at = out.length;
    u16(3, 0, 1);
    const coverage = later(at);
    u16(0, calls);
    for (let i = 0; i < calls; i += 1) u16(0, 2);
    coverage();
    u16(1, 1, M);
  }
  return new Uint8Array(out);
};

/** Inter with that GSUB table and without GPOS and (unless `classes`) GDEF tables (found by no reader). */
const fontOf = (length: number, lists: number, calls: number, kind: Kind = 'single', classes = false): Uint8Array =>
  withTablesRenamed(withTable(INTER, 'GSUB', gsubOf(length, lists, calls, kind)), classes ? ['GPOS'] : ['GDEF', 'GPOS']);

const documentOf = (length: number): DocumentNode => ({
  meta: { title: 'Marks', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  // At this size the whole text is one line, and one run.
  style: { font: 'Inter', size: 0.1 },
  content: [{ type: 'paragraph', content: [String.fromCodePoint(MARK).repeat(length)] }],
});
const optionsOf = (data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], ...more });

/** The render function of a fresh copy of the package, with fontkit's code changed so that its own lookup code runs. */
const fallback = async (): Promise<{ render: typeof render; fontLookups: typeof import('../src/index.ts').fontLookups; restore: () => void }> => {
  const owner = OTProcessor.prototype as Methods;
  const applyLookups = owner.applyLookups as (...args: unknown[]) => unknown;
  owner.applyLookups = function (this: unknown, ...args: unknown[]) {
    return applyLookups.apply(this, args);
  };
  vi.resetModules();
  const entry = await import('../src/index.ts');
  return { render: entry.render, fontLookups: entry.fontLookups, restore: () => void (owner.applyLookups = applyLookups) };
};

afterEach(() => {
  vi.restoreAllMocks();
  delete counts.__fontCounts;
  clearMemory();
});

describe('a glyph of many characters in a font whose GDEF table gives no glyph classes', () => {
  for (const kind of ['single', 'multiple', 'alternate', 'reverse', 'ligature'] as const) {
    it(`has its characters counted at each ${kind} substitution that sets it, by the copied lookup code`, async () => {
      const added = vi.spyOn(ShapingMeter.prototype, 'add');
      const done = await render(documentOf(100), optionsOf(fontOf(100, 1, 500, kind)));
      expect(done.pageCount).toBe(1);
      const steps = added.mock.calls.reduce((sum, [count]) => sum + count, 0);
      expect(steps).toBeGreaterThan(500 * 100);
    });

    it(`has its characters counted at each ${kind} substitution that sets it, by the meter of fontkit's own lookup code`, { timeout: 60_000 }, async () => {
      const { render: fallbackRender, fontLookups, restore } = await fallback();
      try {
        expect(fontLookups()).toStrictEqual({ fast: false, reason: 'version' });
        counts.__fontCounts = {};
        const done = await fallbackRender(documentOf(100), optionsOf(fontOf(100, 1, 500, kind)));
        expect(done.pageCount).toBe(1);
        expect(counts.__fontCounts.steps).toBeGreaterThan(500 * 100);
      } finally {
        restore();
        vi.resetModules();
      }
    });
  }

  it('ends inside the time limit, and without it gives its page', { timeout: 30_000 }, async () => {
    const timeoutMs = 400;
    const started = performance.now();
    await expect(render(documentOf(2_000), optionsOf(fontOf(2_000, 16, 15_000), { timeoutMs }))).rejects.toMatchObject({ code: expect.stringMatching(/^(TIMEOUT|DOCUMENT_INVALID)$/) });
    expect(performance.now() - started).toBeLessThan(1.25 * timeoutMs);
    clearMemory();
    const done = await render(documentOf(2_000), optionsOf(fontOf(2_000, 1, 15_000)));
    expect(done.pageCount).toBe(1);
  });
});

describe('a ligature of a glyph of many characters made again and again, in a font with glyph classes', () => {
  it("has the characters it gathers counted each time, by the meter of fontkit's own lookup code", { timeout: 60_000 }, async () => {
    const { render: fallbackRender, restore } = await fallback();
    try {
      const steps: number[] = [];
      for (const calls of [1, 500]) {
        counts.__fontCounts = {};
        const done = await fallbackRender(documentOf(1_000), optionsOf(fontOf(1_000, 1, calls, 'ligature', true)));
        expect(done.pageCount).toBe(1);
        steps.push(counts.__fontCounts.steps!);
      }
      console.info(`steps ${steps.join(' ')}`);
      // 499 more ligatures of the one glyph, each gathering its 1,000 characters.
      expect(steps[1]! - steps[0]!).toBeGreaterThan(499 * 1_000);
    } finally {
      restore();
      vi.resetModules();
    }
  });
});
