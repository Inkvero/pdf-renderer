// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The layout of a run counts the characters of each glyph an Apple one-for-one subtable sets, when there are more than a
// few, so that the bound on layout work and the time limit hold.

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

describe('the characters of the glyphs a one-for-one subtable sets', () => {
  it('counts the characters of each glyph it sets, at each subtable', async () => {
    const added = vi.spyOn(ShapingMeter.prototype, 'add');
    const done = await render(documentOf(100), optionsOf(fontOf(2, 3, 50)));
    expect(done.pageCount).toBe(1);
    const steps = added.mock.calls.reduce((sum, [count]) => sum + count, 0);
    expect(steps).toBeGreaterThan(50 * 16 * 100);
  });

  it('is refused as too much work', { timeout: 60_000 }, async () => {
    await expect(render(documentOf(20), optionsOf(fontOf(2, 18, 10_000)))).rejects.toMatchObject({ code: 'DOCUMENT_INVALID', details: { reason: 'its layout rules take too much work' } });
  });
});
