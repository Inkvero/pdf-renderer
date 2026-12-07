// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// PngSuite (Willem van Schaik, see test/support/pngsuite/PngSuite.LICENSE): every valid file is read and
// what would be embedded shows the same pixels as an independent decoder; every corrupt file (name starting
// with x) is refused.

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { readPng } from '../src/png.ts';
import { expectedPixels, pixelDifference } from './support/png-reference.ts';

const DIR = new URL('./support/pngsuite/', import.meta.url);
const files = readdirSync(DIR)
  .filter((name) => name.endsWith('.png'))
  .sort();
const valid = files.filter((name) => !name.startsWith('x'));
const corrupt = files.filter((name) => name.startsWith('x'));
const read = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(name, DIR)));

/** The chunk types of a PNG file, in order. */
const chunkTypes = (file: Uint8Array): string[] => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const types: string[] = [];
  for (let at = 8; at + 12 <= file.length; at += 12 + view.getUint32(at)) {
    types.push(String.fromCharCode(...file.subarray(at + 4, at + 8)));
  }
  return types;
};

describe('PngSuite', () => {
  it('has the 162 valid and 14 corrupt files', () => {
    expect(valid).toHaveLength(162);
    expect(corrupt).toHaveLength(14);
  });

  it.each(valid)('reads %s and keeps its pixels', async (name) => {
    const file = read(name);
    const result = (await readPng(file, name)) as { width: number; height: number; data?: Uint8Array };
    const data = result.data ?? file;
    const expected = expectedPixels(file);
    expect({ width: result.width, height: result.height }).toEqual({ width: expected.width, height: expected.height });
    expect(pixelDifference(expectedPixels(data), expected)).toBeUndefined();
    if (data !== file) {
      // A converted file is plain: 8 bits, not interlaced, no palette, and nothing but its image data.
      expect([data[24], data[25], data[28]]).toSatisfy(([depth, colourType, interlace]) =>
        depth === 8 && [0, 2, 4, 6].includes(colourType as number) && interlace === 0,
      );
      expect(chunkTypes(data)).toEqual(['IHDR', 'IDAT', 'IEND']);
    }
  });

  it.each(corrupt)('refuses %s', async (name) => {
    const error = await readPng(read(name), name).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('ASSET_INVALID');
  });
});
