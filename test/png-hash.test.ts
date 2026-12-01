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
