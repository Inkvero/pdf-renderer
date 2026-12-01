// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { paragraph, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { readPng } from '../src/png.ts';
import { resolveAssets } from '../src/render.ts';
import { basicFixture } from './support/fixtures.ts';
import { PNG_SIGNATURE, chunk, concat, encodePng, ihdr } from './support/png.ts';
import type { PngSpec } from './support/png.ts';

type Assets = NonNullable<RenderOptions['assets']>;

const { fonts } = basicFixture();

const documentOf = (text: string): DocumentNode => ({
  meta: { title: 'Bilder', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
  page: { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
  style: { font: 'Inter', size: 10 },
  content: [paragraph([text])],
});

const errorOf = async (fn: () => unknown): Promise<RenderError> => {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const svgText = (text: string): Assets[string] => ({ type: 'svg', data: new TextEncoder().encode(text) });
const pngAsset = (data: Uint8Array): Assets[string] => ({ type: 'png', data });

/** A 20 by 10 RGB image with a diagonal colour ramp. */
const RGB: PngSpec = { width: 20, height: 10, colorType: 2, pixel: (x, y) => [x * 12, y * 25, 160] };
/** A 20 by 10 red image whose right half fades out: a transparent PNG like a scanned signature. */
const RGBA: PngSpec = { width: 20, height: 10, colorType: 6, pixel: (x, y) => [200, 20, 20, x < 10 ? 255 : (x * 9 + y * 5) % 256] };
const rgbPng = encodePng(RGB);

/** zlib-compressed bytes, for hand-made IDAT chunks. */
const zlibOf = (raw: number[]): Uint8Array => new Uint8Array(deflateSync(Uint8Array.from(raw)));

const PALETTE: [number, number, number][] = [
  [255, 0, 0],
  [0, 160, 0],
  [0, 0, 255],
];

describe('readPng', () => {
  const accepted: [string, PngSpec][] = [
    ['8-bit RGB', RGB],
    ['8-bit RGBA', RGBA],
    ['8-bit greyscale', { ...RGB, colorType: 0, pixel: (x) => [x * 12] }],
    ['1-bit greyscale', { ...RGB, colorType: 0, bitDepth: 1, pixel: (x, y) => [(x + y) % 2] }],
    ['2-bit greyscale', { ...RGB, colorType: 0, bitDepth: 2, pixel: (x) => [x % 4] }],
    ['4-bit greyscale', { ...RGB, colorType: 0, bitDepth: 4, pixel: (x) => [x % 16] }],
    ['8-bit greyscale with alpha', { ...RGB, colorType: 4, pixel: (x) => [x * 12, x < 5 ? 0 : 255] }],
    ['8-bit palette', { ...RGB, colorType: 3, palette: PALETTE, pixel: (x) => [x % 3] }],
    ['4-bit palette', { ...RGB, colorType: 3, bitDepth: 4, palette: PALETTE, pixel: (x) => [x % 3] }],
    ['1-bit palette', { ...RGB, colorType: 3, bitDepth: 1, palette: PALETTE.slice(0, 2), pixel: (x) => [x % 2] }],
    ['8-bit palette with transparency', { ...RGB, colorType: 3, palette: PALETTE, trns: [0, 128], pixel: (x) => [x % 3] }],
  ];

  it.each(accepted)('accepts %s and reads its size', async (_name, spec) => {
    await expect(readPng(encodePng(spec), 'bild')).resolves.toEqual({ width: 20, height: 10 });
  });

  const refusal = async (data: Uint8Array): Promise<string> => {
    const error = await errorOf(() => readPng(data, 'bild'));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details.asset).toBe('bild');
    return error.details.reason as string;
  };

  /** The chunks of a valid 2 by 2 greyscale file, to be put together in other ways. */
  const parts = {
    ihdr: chunk('IHDR', ihdr(2, 2, 8, 0)),
    idat: chunk('IDAT', zlibOf([0, 1, 2, 0, 3, 4])),
    iend: chunk('IEND'),
  };

  it.each<[string, PngSpec, string]>([
    ['an interlaced file', { ...RGB, interlace: true }, 'interlaced PNG is not supported'],
    ['an interlaced file with alpha', { ...RGBA, interlace: true }, 'interlaced PNG is not supported'],
    [
      'greyscale transparency by colour key',
      { ...RGB, colorType: 0, trns: [0, 1], pixel: (x) => [x % 4] },
      'transparency by colour key (tRNS) is not supported; use an alpha channel',
    ],
    [
      'RGB transparency by colour key',
      { ...RGB, trns: [0, 0, 0, 0, 0, 0] },
      'transparency by colour key (tRNS) is not supported; use an alpha channel',
    ],
    [
      'palette transparency below 8 bits',
      { ...RGB, colorType: 3, bitDepth: 4, palette: PALETTE, trns: [0], pixel: (x) => [x % 3] },
      'palette transparency needs 8 bits per pixel',
    ],
    [
      'palette transparency that leaves out entry 255',
      { ...RGB, colorType: 3, palette: Array.from({ length: 256 }, (_, i): [number, number, number] => [i, i, i]), trns: [0], pixel: () => [255] },
      'palette transparency must list all 256 entries',
    ],
    ['a palette image without a palette', { ...RGB, colorType: 3, pixel: () => [0] }, 'missing PLTE'],
    // 16 bits cost about one and a half to two and a half times the memory of 8 bits in the writer, for no
    // difference in print.
    ['16-bit RGB', { ...RGB, bitDepth: 16, pixel: (x) => [x * 3000, 100, 60000] }, '16-bit PNG is not supported'],
    ['16-bit RGBA', { ...RGB, colorType: 6, bitDepth: 16, pixel: (x) => [x * 3000, 100, 60000, 30000] }, '16-bit PNG is not supported'],
    ['16-bit greyscale', { ...RGB, colorType: 0, bitDepth: 16, pixel: (x) => [x * 3000] }, '16-bit PNG is not supported'],
    [
      '16-bit greyscale with alpha',
      { ...RGB, colorType: 4, bitDepth: 16, pixel: (x) => [x * 3000, 40000] },
      '16-bit PNG is not supported',
    ],
  ])('refuses %s', async (_name, spec, reason) => {
    expect(await refusal(encodePng(spec))).toBe(reason);
  });

  it('refuses an image with more pixels than maxPixels before it decompresses the image data', async () => {
    const damaged = concat([PNG_SIGNATURE, chunk('IHDR', ihdr(30, 10, 8, 2)), chunk('IDAT', Uint8Array.of(1, 2, 3)), chunk('IEND')]);
    const error = await errorOf(() => readPng(damaged, 'bild', () => {}, { maxPixels: 299 }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'bild', reason: 'more than 299 pixels (maxImagePixels)' });
    await expect(readPng(encodePng(RGB), 'bild', () => {}, { maxPixels: 200 })).resolves.toEqual({ width: 20, height: 10 });
  });

  it('reserves its pixels after the structure is checked and before the image data is decompressed', async () => {
    const reserved: number[] = [];
    await readPng(encodePng(RGB), 'bild', () => {}, { reserve: (pixels) => reserved.push(pixels) });
    expect(reserved).toEqual([200]);
    const damaged = concat([PNG_SIGNATURE, chunk('IHDR', ihdr(30, 10, 8, 2)), chunk('IDAT', Uint8Array.of(1, 2, 3)), chunk('IEND')]);
    const stop = new RenderError('LIMIT_EXCEEDED', 'too many pixels');
    await expect(readPng(damaged, 'bild', () => {}, { reserve: () => { throw stop; } })).rejects.toBe(stop);
    const truncated = concat([PNG_SIGNATURE, chunk('IHDR', ihdr(30, 10, 8, 2)), chunk('IDAT', Uint8Array.of(1, 2, 3))]);
    expect(await refusal(truncated)).toBe('missing IEND');
  });

  it('refuses a file that is not a PNG', async () => {
    expect(await refusal(new TextEncoder().encode('GIF89a......'))).toBe('not a PNG file');
    expect(await refusal(new Uint8Array(0))).toBe('not a PNG file');
  });

  it('refuses a truncated file', async () => {
    expect(await refusal(rgbPng.subarray(0, rgbPng.length - 20))).toBe('truncated chunk');
    expect(await refusal(rgbPng.subarray(0, 8 + 10))).toBe('truncated chunk');
  });

  it('refuses a chunk whose CRC does not match', async () => {
    const damaged = rgbPng.slice();
    damaged[8 + 25 + 10] ^= 0xff;
    expect(await refusal(damaged)).toBe('chunk CRC mismatch');
  });

  it('refuses missing or misplaced critical chunks', async () => {
    expect(await refusal(concat([PNG_SIGNATURE, parts.idat, parts.ihdr, parts.iend]))).toBe('missing IHDR');
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, parts.iend]))).toBe('missing IDAT');
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, parts.idat]))).toBe('missing IEND');
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, parts.idat, parts.iend, parts.iend]))).toBe('data after IEND');
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, chunk('ABCD', Uint8Array.of(1)), parts.idat, parts.iend]))).toBe(
      'unknown critical chunk ABCD',
    );
    // An ancillary chunk is skipped.
    await expect(readPng(concat([PNG_SIGNATURE, parts.ihdr, chunk('tEXt', Uint8Array.of(65, 0, 66)), parts.idat, parts.iend]), 'bild')).resolves.toEqual({
      width: 2,
      height: 2,
    });
  });

  it('refuses sizes of 0 or over 4096 pixels and files over 8 MB', async () => {
    expect(await refusal(concat([PNG_SIGNATURE, chunk('IHDR', ihdr(0, 2, 8, 0)), parts.idat, parts.iend]))).toBe('width or height is 0');
    expect(await refusal(concat([PNG_SIGNATURE, chunk('IHDR', ihdr(4097, 1, 8, 0)), parts.idat, parts.iend]))).toBe(
      'larger than 4096 pixels on a side',
    );
    const big = new Uint8Array(8 * 1024 * 1024 + 1);
    big.set(rgbPng);
    expect(await refusal(big)).toBe('larger than 8 MB');
  });

  it('refuses a palette chunk outside palette images', async () => {
    const plte = chunk('PLTE', Uint8Array.of(0, 0, 255, 255, 255, 255));
    for (const colourType of [0, 4]) {
      const head = chunk('IHDR', ihdr(2, 2, 8, colourType));
      expect(await refusal(concat([PNG_SIGNATURE, head, plte, parts.idat, parts.iend]))).toBe('invalid PLTE');
    }
    // A suggested palette in a truecolour file would be drawn as if the image were indexed.
    for (const spec of [RGB, RGBA]) {
      const png = encodePng({ ...spec, palette: [[0, 0, 255], [255, 255, 255]] });
      expect(await refusal(png)).toBe('a suggested palette (PLTE) in a truecolour PNG is not supported');
    }
  });

  it('refuses an invalid bit depth for the colour type', async () => {
    expect(await refusal(concat([PNG_SIGNATURE, chunk('IHDR', ihdr(2, 2, 16, 3)), parts.idat, parts.iend]))).toBe(
      'invalid bit depth or colour type',
    );
    expect(await refusal(concat([PNG_SIGNATURE, chunk('IHDR', ihdr(2, 2, 8, 5)), parts.idat, parts.iend]))).toBe(
      'invalid bit depth or colour type',
    );
  });

  it('refuses image data that does not decompress to the size in the header', async () => {
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, chunk('IDAT', Uint8Array.of(1, 2, 3, 4)), parts.iend]))).toBe(
      'image data is damaged',
    );
    const short = chunk('IDAT', zlibOf([0, 1, 2]));
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, short, parts.iend]))).toBe('image data is damaged');
    const long = chunk('IDAT', zlibOf([0, 1, 2, 0, 3, 4, 0, 5, 6]));
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, long, parts.iend]))).toBe('image data is damaged');
    const badFilter = chunk('IDAT', zlibOf([9, 1, 2, 0, 3, 4]));
    expect(await refusal(concat([PNG_SIGNATURE, parts.ihdr, badFilter, parts.iend]))).toBe('image data is damaged');
  });
});

describe('resolveAssets', () => {
  it('gives each asset its size or drawing, by name', async () => {
    const resolved = await resolveAssets({
      foto: pngAsset(rgbPng),
      zeichen: svgText('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20"/></svg>'),
    });
    expect(resolved.foto).toEqual({ type: 'png', width: 20, height: 10, data: rgbPng });
    expect(resolved.zeichen).toMatchObject({ type: 'svg', drawing: { width: 40, height: 20 } });
    expect(Object.keys(await resolveAssets(undefined))).toEqual([]);
  });

  it('checks every provided asset up front, used or not, and names the one that fails', async () => {
    const error = await errorOf(() =>
      render(documentOf('Text'), { fonts, assets: { gut: pngAsset(rgbPng), kaputt: pngAsset(rgbPng.subarray(0, 30)) } }),
    );
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'kaputt', reason: 'truncated chunk' });
    const svg = await errorOf(() => render(documentOf('Text'), { fonts, assets: { zeichen: svgText('<svg/>') } }));
    expect(svg.details).toEqual({ asset: 'zeichen', reason: 'the SVG has no size' });
  });

  it('refuses an asset that is not a png or svg with bytes', async () => {
    for (const bad of [{ type: 'gif', data: rgbPng }, { type: 'png', data: 'abc' }, null, 'x']) {
      const error = await errorOf(() => render(documentOf('Text'), { fonts, assets: { bild: bad as never } }));
      expect(error.code).toBe('ASSET_INVALID');
      expect(error.details).toEqual({ asset: 'bild', reason: 'must be { type: "png" | "svg", data: Uint8Array }' });
    }
    const error = await errorOf(() => render(documentOf('Text'), { fonts, assets: [] as never }));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: 'options.assets' });
  });
});
