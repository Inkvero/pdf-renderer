// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// WOFF files: read as the TrueType file they hold, kept across renders like one, and counted in the font memory by
// the size of the file they unpack to. The files are built here from the repository's Inter.

import { afterEach, describe, expect, it } from 'vitest';
import { fontMemory, MAX_KEPT_FONT_BYTES, MAX_KEPT_FONTS } from '../src/fonts.ts';
import { clearMemory, paragraph, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { withLargerName, woff } from './support/font-build.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');

const document: DocumentNode = {
  meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [paragraph(['Seeds and bulbs, ready to plant.'])],
};

const options = (data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({
  ...more,
  fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }],
});

afterEach(() => clearMemory());

describe('a WOFF file', () => {
  it('gives the bytes of the TrueType file it holds', async () => {
    const plain = await render(document, options(INTER, { rememberFonts: false }));
    const packed = await render(document, options(woff(INTER), { rememberFonts: false }));
    expect(packed.sha256).toBe(plain.sha256);
  });

  it('is kept across renders, read once, and counted by the size it unpacks to', async () => {
    const file = woff(withLargerName(INTER, 1_000_000, 0));
    expect(file.length).toBeLessThan(INTER.length + 100_000);
    const first = await render(document, options(file));
    expect(fontMemory.size).toBe(1);
    const [kept] = fontMemory.kept();
    expect(fontMemory.bytes).toBeGreaterThan(INTER.length + 1_000_000 - 200_000);
    expect(fontMemory.bytes).toBeLessThanOrEqual(INTER.length + 1_000_000 + 4);
    const second = await render(document, options(new Uint8Array(file)));
    expect(fontMemory.size).toBe(1);
    expect(fontMemory.kept()[0]).toBe(kept);
    expect(second.sha256).toBe(first.sha256);
  });

  it('keeps the memory within its bounds when nine different large ones are rendered', { timeout: 60_000 }, async () => {
    const sizes: number[] = [];
    for (let fill = 1; fill <= 9; fill += 1) {
      const file = woff(withLargerName(INTER, 2_000_000, fill));
      await render(document, options(file));
      expect(fontMemory.size).toBeLessThanOrEqual(MAX_KEPT_FONTS);
      expect(fontMemory.bytes).toBeLessThanOrEqual(MAX_KEPT_FONT_BYTES);
      sizes.push(fontMemory.size);
    }
    // About 2.3 MB each unpacked: the oldest are forgotten once nine would pass 16,000,000 bytes.
    expect(Math.max(...sizes)).toBeLessThan(9);
    expect(sizes.at(-1)).toBeGreaterThan(1);
  });
});
