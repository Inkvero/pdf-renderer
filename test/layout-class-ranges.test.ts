// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Each glyph a layout sets up or changes is looked up among the ranges of the font's glyph classes and mark
// attachment classes. A font has at most 2,048 of them, together, read once a font; a font with more is refused in a
// render and in a text checker, with the copied lookup code and with fontkit's own.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import { OTProcessor } from 'fontkit/shapers/DefaultShaper';
import { RenderError, clearMemory, createTextChecker, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { gdefOf, withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

type Entry = typeof import('../src/index.ts');
const INTER = loadFont('Inter-Regular.ttf');
const GLYPHS = (fontkit.create(Buffer.from(INTER)) as unknown as { numGlyphs: number }).numGlyphs;
const counts = globalThis as { __fontCounts?: unknown };

const fontOf = (glyphRanges: number, markRanges: number, shared = false): Uint8Array => withTable(INTER, 'GDEF', gdefOf(glyphRanges, markRanges, GLYPHS, shared));
const TEXT = 'Seeds, bulbs and tools for the garden. Fiery é ñ ü.';
const documentOf = (text = TEXT): DocumentNode => ({
  meta: { title: 'Classes', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [{ type: 'paragraph', content: [text] }],
});
const optionsOf = (data: Uint8Array): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }] });
const REFUSED = { code: 'DOCUMENT_INVALID', details: { family: 'Inter', reason: 'its glyph classes have too many ranges' } };

/** A fresh copy of the package, with fontkit's code changed so that its own lookup code runs. */
const fallback = async (): Promise<{ entry: Entry; restore: () => void }> => {
  const owner = OTProcessor.prototype as unknown as Record<string, unknown>;
  const applyLookups = owner.applyLookups as (...args: unknown[]) => unknown;
  owner.applyLookups = function (this: unknown, ...args: unknown[]) {
    return applyLookups.apply(this, args);
  };
  vi.resetModules();
  const entry = await import('../src/index.ts');
  return { entry, restore: () => void (owner.applyLookups = applyLookups) };
};

/** What `entry` gives for the font: a render, and a checker made with it checking the same text. */
const outcomes = async (entry: Pick<Entry, 'render' | 'createTextChecker' | 'RenderError'>, font: Uint8Array): Promise<unknown[]> => {
  const settle = async (work: () => Promise<unknown>): Promise<unknown> => {
    try {
      await work();
      return 'drawn';
    } catch (error) {
      expect(error).toBeInstanceOf(entry.RenderError);
      const { code, details } = error as RenderError;
      return { code, details };
    }
  };
  return [
    await settle(() => entry.render(documentOf(), optionsOf(font))),
    await settle(async () => (await entry.createTextChecker(optionsOf(font))).check({ type: 'paragraph', content: [TEXT] }, { style: { font: 'Inter' }, lang: 'en' })),
  ];
};

beforeEach(() => {
  delete counts.__fontCounts;
});

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

describe('the class ranges of a font', () => {
  it('are read from a font with both class tables as fontkit reads them', () => {
    const font = fontkit.create(Buffer.from(fontOf(1_024, 1_024))) as unknown as { GDEF: { glyphClassDef: { classRangeRecord: unknown[] }; markAttachClassDef: { classRangeRecord: unknown[] } } };
    expect(font.GDEF.glyphClassDef.classRangeRecord).toHaveLength(1_024);
    expect(font.GDEF.markAttachClassDef.classRangeRecord).toHaveLength(1_024);
  });

  it.each([
    ['2,048 glyph classes', 2_048, 0, false],
    ['1,024 and 1,024', 1_024, 1_024, false],
    ['one table of 1,024 used for both', 1_024, 0, true],
  ])('are at most 2,048: a font of %s is drawn, in a render and a check', async (_, glyphRanges, markRanges, shared) => {
    expect(await outcomes({ render, createTextChecker, RenderError }, fontOf(glyphRanges, markRanges, shared))).toEqual(['drawn', 'drawn']);
  });

  it.each([
    ['2,049 glyph classes', 2_049, 0, false],
    ['1,025 and 1,024', 1_025, 1_024, false],
    ['2,049 mark attachment classes', 0, 2_049, false],
    ['one table of 1,025 used for both', 1_025, 0, true],
  ])('are refused past 2,048: a font of %s, in a render and a check', async (_, glyphRanges, markRanges, shared) => {
    expect(await outcomes({ render, createTextChecker, RenderError }, fontOf(glyphRanges, markRanges, shared))).toEqual([REFUSED, REFUSED]);
  });

  it("are bounded the same with fontkit's own lookup code", { timeout: 60_000 }, async () => {
    const { entry, restore } = await fallback();
    try {
      expect(entry.fontLookups()).toStrictEqual({ fast: false, reason: 'version' });
      expect(await outcomes(entry, fontOf(1_024, 1_024))).toEqual(['drawn', 'drawn']);
      expect(await outcomes(entry, fontOf(1_025, 1_024))).toEqual([REFUSED, REFUSED]);
      expect(await outcomes(entry, fontOf(1_025, 0, true))).toEqual([REFUSED, REFUSED]);
    } finally {
      restore();
      entry.clearMemory();
    }
  });
});
