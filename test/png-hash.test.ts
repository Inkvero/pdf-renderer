// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { render } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { basicFixture } from './support/fixtures.ts';
import { encodePng } from './support/png.ts';

// Every SHA-256 the renderer computes, counted.
const hashed = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../src/hash.ts', async (original) => {
  const module = await original<typeof import('../src/hash.ts')>();
  return {
    sha256: (bytes: Uint8Array): string => {
      hashed.calls += 1;
      return module.sha256(bytes);
    },
  };
});

// The renderer named as in 0.1.1, so that a PDF can be compared with what 0.1.1 wrote.
vi.mock('../src/version.ts', () => ({ version: '0.1.1', renderer: 'inkvero-pdf-renderer 0.1.1 a-2a' }));

const { fonts } = basicFixture();
const stamp = encodePng({ width: 20, height: 10, colorType: 6, pixel: (x, y) => [200, 20, 20, (x * 9 + y * 5) % 256] });

describe('a PNG drawn many times', () => {
  it('is hashed once per asset, not once per drawing', async () => {
    const images = Array.from({ length: 50 }, (_, i) => ({ type: 'image', asset: i % 2 === 0 ? 'a' : 'b', maxWidth: 20, maxHeight: 10, alt: 'Stempel' }));
    const doc = {
      meta: { title: 'Stempel', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
      style: { font: 'Inter', size: 10, spaceAfter: 2 },
      content: images,
    } as DocumentNode;
    hashed.calls = 0;
    const result = await render(doc, { fonts, assets: { a: { type: 'png', data: stamp }, b: { type: 'png', data: stamp } } });
    expect(result.pageCount).toBe(1);
    // Two assets checked, the same two drawn, and the result.
    expect(hashed.calls).toBeLessThanOrEqual(2 + 2 + 1);
  });
});

describe('a PNG the writer draws correctly', () => {
  it('is embedded as it is: the PDF is byte for byte the one 0.1.1 wrote', async () => {
    const PALETTE: [number, number, number][] = [
      [255, 0, 0],
      [0, 160, 0],
      [0, 0, 255],
    ];
    const assets: NonNullable<Parameters<typeof render>[1]['assets']> = {
      rgba: { type: 'png', data: stamp },
      palette: { type: 'png', data: encodePng({ width: 20, height: 10, colorType: 3, palette: PALETTE, trns: [0, 128], pixel: (x) => [x % 3] }) },
      grey1: { type: 'png', data: encodePng({ width: 20, height: 10, colorType: 0, bitDepth: 1, pixel: (x, y) => [(x + y) % 2] }) },
      pal4: { type: 'png', data: encodePng({ width: 20, height: 10, colorType: 3, bitDepth: 4, palette: PALETTE, pixel: (x) => [x % 3] }) },
    };
    const doc = {
      meta: { title: 'Bilder', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: { font: 'Inter', size: 10 },
      content: Object.keys(assets).map((asset) => ({ type: 'image', asset, maxWidth: 60, maxHeight: 30, alt: asset })),
    } as DocumentNode;
    // Rendered with the published 0.1.1 from the same document, fonts and images.
    expect((await render(doc, { fonts, assets })).sha256).toBe('59f58975683ea25bfc2b750842508d511eded7d3c84af3b1f330bd2fae4729a0');
  });
});
