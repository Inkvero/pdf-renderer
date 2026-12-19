// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Apple's layout tables (`morx`) are run by fontkit's state machines, which hold each layout to a limit of their own on
// steps that do not advance. The work of each run must still be held to the bound on layout work and to the time limit:
// a run is checked before it starts as if it used all the steps left, and the glyphs a reordering moves are counted as
// they are moved.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearMemory, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { ShapingMeter } from '../src/text/shaping-meter.ts';
import { glyphOf } from './support/font-build.ts';
import { morxReordering, withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');
const REORDERING = withTable(INTER, 'morx', morxReordering([glyphOf(INTER, 0x62), glyphOf(INTER, 0x7a)]));
const counts = globalThis as { __fontCounts?: Record<string, number> };

const documentOf = (texts: string[]): DocumentNode => ({
  meta: { title: 'Order', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: texts.map((text) => ({ type: 'paragraph', content: [text] })),
});
const optionsOf = (more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: REORDERING }], ...more });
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

  it('counts every glyph a reordering moves', async () => {
    counts.__fontCounts = {};
    await render(documentOf([word(100)]), optionsOf());
    // The machine stays at the last glyph as long as the library allows (4,096 steps a glyph), each time reordering all
    // 104 glyphs.
    expect(counts.__fontCounts.steps).toBeGreaterThan(4_096 * 104 * 100);
  });

  it('ends inside the time limit when reorderings fill a long text', { timeout: 30_000 }, async () => {
    const timeoutMs = 400;
    const started = performance.now();
    await expect(render(documentOf(Array.from({ length: 40 }, (_, i) => word(200 + i))), optionsOf({ timeoutMs }))).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(performance.now() - started).toBeLessThan(1.25 * timeoutMs);
  });
});
