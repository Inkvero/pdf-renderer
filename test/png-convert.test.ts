// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { Damaged, SLICE_BYTES, compress, convertPng, needsConversion } from '../src/png-convert.ts';
import type { PngHeader } from '../src/png.ts';
import { expectedPixels, pixelDifference } from './support/png-reference.ts';
import { encodePng } from './support/png.ts';
import type { PngSpec } from './support/png.ts';

type Parts = Parameters<typeof convertPng>[0];

/** The parts of a PNG file that `convertPng` takes. */
function partsOf(file: Uint8Array): Parts {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let header: PngHeader | undefined;
  const idat: Uint8Array[] = [];
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  for (let at = 8; at + 12 <= file.length; at += 12 + view.getUint32(at)) {
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    const body = file.subarray(at + 8, at + 8 + view.getUint32(at));
    if (type === 'IHDR') {
      header = { width: view.getUint32(at + 8), height: view.getUint32(at + 12), depth: body[8]!, colourType: body[9]!, interlace: body[12] as 0 | 1 };
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') transparency = body;
  }
  return { header: header!, idat, palette, transparency };
}

/** Converts a file and checks the result shows the pixels pngjs reads from the original. */
async function convertsLikeReference(spec: PngSpec): Promise<Uint8Array> {
  const file = encodePng(spec);
  const out = await convertPng(partsOf(file), () => {});
  expect(pixelDifference(expectedPixels(out), expectedPixels(file))).toBeUndefined();
  // Plain 8 bits, not interlaced, filter type 0, and only IHDR, IDAT and IEND.
  expect(out[24]).toBe(8);
  expect(out[28]).toBe(0);
  const { idat, palette, transparency } = partsOf(out);
  expect([idat.length, palette, transparency]).toEqual([1, undefined, undefined]);
  return out;
}

const damaged = async (parts: Parts): Promise<unknown> =>
  convertPng(parts, () => {}).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

/** Samples that change from pixel to pixel, so that every filter predicts something. */
const ramp = (max: number, channels: number) => (x: number, y: number): number[] =>
  Array.from({ length: channels }, (_, c) => (x * 7 + y * 13 + c * 29 + ((x * y) % 5) * 3) % (max + 1));

const PALETTE: [number, number, number][] = [
  [255, 0, 0],
  [0, 160, 0],
  [0, 0, 255],
  [250, 250, 20],
];

describe('convertPng', () => {
  const kinds: [string, Partial<PngSpec>][] = [
    ['1-bit grey', { colorType: 0, bitDepth: 1, pixel: ramp(1, 1) }],
    ['2-bit grey', { colorType: 0, bitDepth: 2, pixel: ramp(3, 1) }],
    ['4-bit grey', { colorType: 0, bitDepth: 4, pixel: ramp(15, 1) }],
    ['8-bit grey', { colorType: 0, bitDepth: 8, pixel: ramp(255, 1) }],
    ['16-bit grey', { colorType: 0, bitDepth: 16, pixel: ramp(65535, 1) }],
    ['8-bit RGB', { colorType: 2, bitDepth: 8, pixel: ramp(255, 3) }],
    ['16-bit RGB', { colorType: 2, bitDepth: 16, pixel: ramp(65535, 3) }],
    ['1-bit palette', { colorType: 3, bitDepth: 1, palette: PALETTE.slice(0, 2), pixel: ramp(1, 1) }],
    ['2-bit palette', { colorType: 3, bitDepth: 2, palette: PALETTE, pixel: ramp(3, 1) }],
    ['4-bit palette', { colorType: 3, bitDepth: 4, palette: PALETTE, pixel: (x, y) => [(x + y) % 4] }],
    ['8-bit palette', { colorType: 3, bitDepth: 8, palette: PALETTE, pixel: (x, y) => [(x * y) % 4] }],
    ['8-bit grey with alpha', { colorType: 4, bitDepth: 8, pixel: ramp(255, 2) }],
    ['16-bit grey with alpha', { colorType: 4, bitDepth: 16, pixel: ramp(65535, 2) }],
    ['8-bit RGBA', { colorType: 6, bitDepth: 8, pixel: ramp(255, 4) }],
    ['16-bit RGBA', { colorType: 6, bitDepth: 16, pixel: ramp(65535, 4) }],
  ];

  for (const filter of [0, 1, 2, 3, 4] as const) {
    it.each(kinds)(`undoes filter type ${filter} for %s`, async (_name, kind) => {
      await convertsLikeReference({ width: 13, height: 6, colorType: 0, pixel: () => [0], ...kind, filter: () => filter });
    });
  }

  it.each(kinds)('reads %s with a different filter on every row', async (_name, kind) => {
    await convertsLikeReference({ width: 11, height: 10, colorType: 0, pixel: () => [0], ...kind, filter: (row) => (row % 5) as 0 | 1 | 2 | 3 | 4 });
  });

  it('undoes the Paeth filter on noise, where the predictor often ties', async () => {
    let seed = 7;
    const noise = (max: number) => (): number[] => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return [seed % (max + 1), (seed >> 8) % (max + 1), (seed >> 16) % (max + 1)];
    };
    for (const [bitDepth, max] of [[8, 3], [8, 255], [16, 65535]] as const) {
      await convertsLikeReference({ width: 40, height: 40, colorType: 2, bitDepth, pixel: noise(max), filter: () => 4 });
    }
  });

  // Adam7 leaves some passes empty for small images: they have no rows and no filter bytes.
  it.each([
    [1, 1],
    [3, 5],
    [8, 8],
    [9, 9],
    [2, 1],
    [1, 7],
    [5, 2],
  ])('reads an interlaced image of %i by %i', async (width, height) => {
    for (const kind of kinds) {
      await convertsLikeReference({ width, height, colorType: 0, pixel: () => [0], ...kind[1], interlace: true, filter: (row) => (row % 5) as 0 | 1 | 2 | 3 | 4 });
    }
  });

  it('turns a colour key into alpha, compared at the bit depth of the file', async () => {
    // 4-bit grey: the key is 5, compared before the sample is stretched to 85.
    const grey4 = await convertsLikeReference({ width: 16, height: 3, colorType: 0, bitDepth: 4, trns: [0, 5], pixel: (x) => [x] });
    expect(grey4[25]).toBe(4);
    // 16-bit RGB: a key that differs from a pixel only in the low byte must leave that pixel opaque,
    // although both reduce to the same 8-bit colour.
    const key = [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc];
    const rgb16 = await convertsLikeReference({
      width: 4,
      height: 2,
      colorType: 2,
      bitDepth: 16,
      trns: key,
      pixel: (x) => (x === 0 ? [0x1234, 0x5678, 0x9abc] : [0x1234, 0x5678, 0x9abc + x]),
    });
    expect(rgb16[25]).toBe(6);
    const pixels = expectedPixels(rgb16).rgba;
    expect([pixels[3], pixels[7], pixels[11]]).toEqual([0, 255, 255]);
    // 1-bit grey with key 1.
    await convertsLikeReference({ width: 9, height: 2, colorType: 0, bitDepth: 1, trns: [0, 1], pixel: (x) => [x % 2] });
  });

  it('reads palette transparency that lists only some entries, at any bit depth', async () => {
    const out = await convertsLikeReference({ width: 8, height: 2, colorType: 3, bitDepth: 2, palette: PALETTE, trns: [0, 128], pixel: (x) => [x % 4] });
    expect(out[25]).toBe(6);
    const full = Array.from({ length: 256 }, (_, i): [number, number, number] => [i, 255 - i, i >> 1]);
    await convertsLikeReference({ width: 16, height: 16, colorType: 3, palette: full, trns: [0, 10], pixel: (x, y) => [x + y * 16] });
  });

  it('writes RGB for an opaque palette image and grey without alpha for grey without a key', async () => {
    expect((await convertsLikeReference({ width: 9, height: 9, colorType: 3, bitDepth: 4, palette: PALETTE, interlace: true, pixel: (x) => [x % 4] }))[25]).toBe(2);
    expect((await convertsLikeReference({ width: 9, height: 9, colorType: 0, bitDepth: 16, pixel: ramp(65535, 1) }))[25]).toBe(0);
  });

  it('reduces 16 bits by round(v / 257)', async () => {
    const out = await convertsLikeReference({ width: 4, height: 1, colorType: 0, bitDepth: 16, pixel: (x) => [[128, 129, 385, 65535][x]!] });
    expect([...expectedPixels(out).rgba.filter((_, i) => i % 4 === 0)]).toEqual([0, 1, 1, 255]);
  });

  it('refuses a palette index beyond the palette as damaged', async () => {
    const file = encodePng({ width: 4, height: 1, colorType: 3, bitDepth: 2, palette: PALETTE.slice(0, 3), interlace: true, pixel: (x) => [x] });
    expect(await damaged(partsOf(file))).toBeInstanceOf(Damaged);
  });

  it('refuses image data longer or shorter than the header implies, or with an unknown filter type', async () => {
    const header: PngHeader = { width: 2, height: 2, depth: 16, colourType: 0, interlace: 0 };
    const zlib = (raw: number[]): Uint8Array[] => [new Uint8Array(deflateSync(Uint8Array.from(raw)))];
    await expect(convertPng({ header, idat: zlib([0, 1, 2, 3, 4, 0, 5, 6, 7, 8]) }, () => {})).resolves.toBeInstanceOf(Uint8Array);
    expect(await damaged({ header, idat: zlib([0, 1, 2, 3, 4, 0, 5, 6, 7]) })).toBeInstanceOf(Damaged);
    expect(await damaged({ header, idat: zlib([0, 1, 2, 3, 4, 0, 5, 6, 7, 8, 9]) })).toBeInstanceOf(Damaged);
    expect(await damaged({ header, idat: zlib([5, 1, 2, 3, 4, 0, 5, 6, 7, 8]) })).toBeInstanceOf(Damaged);
    expect(await damaged({ header, idat: [Uint8Array.of(1, 2, 3, 4)] })).toBeInstanceOf(Damaged);
    // Far more data than the header implies: inflating stops at the expected length.
    expect(await damaged({ header, idat: [new Uint8Array(deflateSync(new Uint8Array(50_000_000)))] })).toBeInstanceOf(Damaged);
    // Interlaced: the 2 by 2 image has passes 1, 6 and 7 only, 3 rows of 1 + 2, 1 + 2 and 1 + 4 bytes.
    const interlaced = { ...header, interlace: 1 as const };
    await expect(convertPng({ header: interlaced, idat: zlib([0, 1, 2, 0, 3, 4, 0, 5, 6, 7, 8]) }, () => {})).resolves.toBeInstanceOf(Uint8Array);
    expect(await damaged({ header: interlaced, idat: zlib([0, 1, 2, 0, 3, 4, 0, 5, 6, 7, 8, 0]) })).toBeInstanceOf(Damaged);
  });

  it('reads image data split over several IDAT chunks', async () => {
    const file = encodePng({ width: 30, height: 20, colorType: 6, bitDepth: 16, interlace: true, pixel: ramp(65535, 4) });
    const parts = partsOf(file);
    const data = parts.idat[0]!;
    const split = [data.subarray(0, 7), data.subarray(7, 100), data.subarray(100)];
    const out = await convertPng({ ...parts, idat: split }, () => {});
    expect(pixelDifference(expectedPixels(out), expectedPixels(file))).toBeUndefined();
  });

  it('calls the checkpoint at least once per row and lets what it throws through', async () => {
    const file = encodePng({ width: 40, height: 30, colorType: 2, bitDepth: 16, interlace: true, pixel: ramp(65535, 3) });
    let calls = 0;
    await convertPng(partsOf(file), () => (calls += 1));
    expect(calls).toBeGreaterThanOrEqual(30);
    const stop = new RenderError('TIMEOUT', 'too slow');
    await expect(
      convertPng(partsOf(file), () => {
        throw stop;
      }),
    ).rejects.toBe(stop);
  });

  it('gives the same bytes every time', async () => {
    const parts = partsOf(encodePng({ width: 33, height: 17, colorType: 6, bitDepth: 16, interlace: true, pixel: ramp(65535, 4) }));
    const a = await convertPng(parts, () => {});
    const b = await convertPng(parts, () => {});
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});

describe('needsConversion', () => {
  const h = (depth: number, colourType: number, interlace: 0 | 1 = 0): PngHeader => ({ width: 1, height: 1, depth, colourType, interlace });

  it('converts what the writer draws wrongly and nothing else', () => {
    expect(needsConversion(h(8, 2), false, false, false)).toBe(false);
    expect(needsConversion(h(4, 3), false, false, false)).toBe(false);
    expect(needsConversion(h(1, 0), false, false, false)).toBe(false);
    expect(needsConversion(h(16, 2), false, false, false)).toBe(true);
    expect(needsConversion(h(8, 6, 1), false, false, false)).toBe(true);
    expect(needsConversion(h(8, 0), true, false, false)).toBe(true);
    expect(needsConversion(h(4, 3), false, true, false)).toBe(true);
    expect(needsConversion(h(8, 2), false, false, true)).toBe(true);
  });
});

describe('compress', () => {
  const rows = (length: number, seed: number): Uint8Array => {
    let state = seed;
    return Uint8Array.from({ length }, () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return (state >> 16) % 3;
    });
  };

  it('writes one valid zlib stream of the rows, whatever the slices', async () => {
    for (const [length, rowBytes] of [[1, 1], [7, 7], [100_000, 1], [SLICE_BYTES * 3 + 17, 16_385], [SLICE_BYTES, SLICE_BYTES * 2]] as const) {
      const data = rows(length, length);
      const out = await compress(data, rowBytes, () => {});
      expect(Buffer.from(inflateSync(out)).equals(Buffer.from(data))).toBe(true);
    }
  });

  it('checks the time after every slice of whole rows and gives way when asked', async () => {
    const data = rows(SLICE_BYTES * 4, 1);
    let checks = 0;
    let turns = 0;
    const out = await compress(data, 1000, () => (checks += 1), () => {
      turns += 1;
      return turns % 2 === 0 ? Promise.resolve() : undefined;
    });
    // Slices of 262 rows of 1,000 bytes: 262,000 bytes each.
    expect(checks).toBe(Math.ceil(data.length / 262_000));
    expect(turns).toBe(checks);
    // The bytes depend on the rows only, never on when the event loop was given a turn.
    expect(Buffer.from(out).equals(Buffer.from(await compress(data, 1000, () => {})))).toBe(true);
  });
});
