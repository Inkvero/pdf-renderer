// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// fontkit gives a glyph asked for by id and code points after comparing the code points, one by one, with those of the
// glyph of that id it holds, or makes another. A glyph that holds many characters, asked for again and again, is work
// in proportion to them each time: it is counted for the layout under way, so that the bound on layout work and the
// time limit hold. Here a glyph inserted by Apple layout tables is one object for all its copies, so each holds the
// characters of a long ligature, and each copy is asked for again by every one-for-one subtable after them.

import * as fontkit from 'fontkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearMemory, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { ShapingMeter } from '../src/text/shaping-meter.ts';
import { glyphOf } from './support/font-build.ts';
import { morxSharedGlyph, withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');
const GLYPHS = (fontkit.create(Buffer.from(INTER)) as unknown as { numGlyphs: number }).numGlyphs;
// The glyphs of 'q' and 'w' are not in the texts here.
const [A, Z, X, Y] = [0x61, 0x7a, 0x71, 0x77].map((codePoint) => glyphOf(INTER, codePoint)) as [number, number, number, number];

const fontOf = (levels: number, count: number, passes: number): Uint8Array => withTable(INTER, 'morx', morxSharedGlyph(A, Z, X, Y, GLYPHS, levels, count, passes));

const documentOf = (length: number): DocumentNode => ({
  meta: { title: 'Shared', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 0.1 },
  content: [{ type: 'paragraph', content: [`a${'z'.repeat(length - 1)}`] }],
});
const optionsOf = (data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], ...more });

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

describe('a glyph of many characters asked for again during layout', () => {
  it('has its characters counted each time', async () => {
    // 16 glyphs of 100 characters each, asked for again by 50 subtables.
    const added = vi.spyOn(ShapingMeter.prototype, 'add');
    const done = await render(documentOf(100), optionsOf(fontOf(2, 3, 50)));
    expect(done.pageCount).toBe(1);
    const steps = added.mock.calls.reduce((sum, [count]) => sum + count, 0);
    expect(steps).toBeGreaterThan(50 * 16 * 100);
  });

  it('ends inside the time limit, and without it is refused as too much work', { timeout: 60_000 }, async () => {
    // 13,824 glyphs of 2,000 characters each, asked for again by 1,000 subtables.
    const font = fontOf(3, 23, 1_000);
    const timeoutMs = 400;
    const started = performance.now();
    await expect(render(documentOf(2_000), optionsOf(font, { timeoutMs }))).rejects.toMatchObject({ code: expect.stringMatching(/^(TIMEOUT|DOCUMENT_INVALID)$/) });
    expect(performance.now() - started).toBeLessThan(1.25 * timeoutMs);
    clearMemory();
    await expect(render(documentOf(2_000), optionsOf(font))).rejects.toMatchObject({ code: 'DOCUMENT_INVALID' });
  });
});
