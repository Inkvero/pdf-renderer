// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { Damaged } from '../src/png-convert.ts';
import { partsOf, reducePng, reducedSize } from '../src/png-reduce.ts';
import { readPng } from '../src/png.ts';
import type { PngHeader } from '../src/png.ts';
import { expectedPixels } from './support/png-reference.ts';
import type { Pixels } from './support/png-reference.ts';
import { chunk, concat, encodeLargePng, encodePng, ihdr, PNG_SIGNATURE } from './support/png.ts';
import type { PngSpec } from './support/png.ts';

type Parts = Parameters<typeof reducePng>[0];

/** A well-mixed 32-bit hash of a few integers, so that a pixel's samples depend only on where it is. */
const mix = (...values: number[]): number => {
  let h = 2166136261;
  for (const v of values) {
    h = Math.imul(h ^ v, 16777619);
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    h ^= h >>> 15;
  }
  return h >>> 0;
};

/** round(n / d), halves up, for non-negative integers, in exact integers. */
const exactRound = (n: number, d: number): number => Number((2n * BigInt(n) + BigInt(d)) / (2n * BigInt(d)));

/**
 * The reduction of `source` (8-bit RGBA) to `width` by `height`, straight from its definition: source column
 * x covers [x·width, (x+1)·width) and destination column i covers [i·srcW, (i+1)·srcW), and likewise for
 * rows; each source pixel counts with the area its square shares with the destination pixel's. Without
 * alpha each sample is round(sum / area); with alpha the average is premultiplied: alpha round(Sa / area),
 * each colour round(Sc / Sa), and 0 where Sa is 0.
 */
function areaAverage(source: Pixels, width: number, height: number, alpha: boolean): Uint8Array {
  const { width: srcW, height: srcH, rgba } = source;
  const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  const area = srcW * srcH;
  const out = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j += 1) {
    for (let i = 0; i < width; i += 1) {
      const sums = [0, 0, 0];
      let sa = 0;
      for (let y = 0; y < srcH; y += 1) {
        const wy = overlap(y * height, (y + 1) * height, j * srcH, (j + 1) * srcH);
        if (wy === 0) continue;
        for (let x = 0; x < srcW; x += 1) {
          const w = wy * overlap(x * width, (x + 1) * width, i * srcW, (i + 1) * srcW);
          if (w === 0) continue;
          const p = (y * srcW + x) * 4;
          const a = alpha ? rgba[p + 3]! : 1;
          for (let c = 0; c < 3; c += 1) sums[c] += w * rgba[p + c]! * a;
          sa += w * a;
        }
      }
      const o = (j * width + i) * 4;
      for (let c = 0; c < 3; c += 1) out[o + c] = alpha ? (sa === 0 ? 0 : exactRound(sums[c]!, sa)) : exactRound(sums[c]!, area);
      out[o + 3] = alpha ? exactRound(sa, area) : 255;
    }
  }
  return out;
}

/** The first byte where two buffers differ, as a message, or `undefined` when they are equal. */
function byteDifference(actual: Uint8Array, expected: Uint8Array): string | undefined {
  if (actual.length !== expected.length) return `length ${actual.length}, expected ${expected.length}`;
  for (let i = 0; i < expected.length; i += 1) {
    if (actual[i] !== expected[i]) return `byte ${i} (pixel ${i >> 2}, sample ${i & 3}) is ${actual[i]}, expected ${expected[i]}`;
  }
  return undefined;
}

/** The chunk types of a PNG file, in order. */
const chunkTypes = (file: Uint8Array): string[] => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const types: string[] = [];
  for (let at = 8; at + 12 <= file.length; at += 12 + view.getUint32(at)) types.push(String.fromCharCode(...file.subarray(at + 4, at + 8)));
  return types;
};

/** A different filter type on every row, so that every filter is undone. */
const everyFilter = (row: number): 0 | 1 | 2 | 3 | 4 => (row % 5) as 0 | 1 | 2 | 3 | 4;

const reduce = (file: Uint8Array, width: number, height: number): Promise<Uint8Array> => reducePng(partsOf(file), { width, height }, () => {});

const failure = async (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

/** A kind of PNG file: everything of its spec but the size, and whether the reduced file has alpha. */
interface Kind {
  name: string;
  spec: Omit<PngSpec, 'width' | 'height'>;
  alpha: boolean;
  /** The colour type of the reduced file. */
  outType: number;
}

/** Random samples at each bit depth, a few of them the extremes, seeded by `seed` and the pixel's place. */
const sample = (depth: number, ...at: number[]): number => {
  const max = 2 ** depth - 1;
  const r = mix(...at);
  return r % 8 === 0 ? 0 : r % 8 === 1 ? max : (r >>> 3) % (max + 1);
};

/** Alpha that is often fully transparent or fully opaque, as at the edges of a drawing. */
const alphaSample = (depth: number, ...at: number[]): number => {
  const max = 2 ** depth - 1;
  const r = mix(...at, 99);
  return r % 4 === 0 ? 0 : r % 4 === 1 ? max : (r >>> 2) % (max + 1);
};

const PALETTE_SIZES: Record<number, number> = { 1: 2, 2: 4, 4: 11, 8: 200 };
const paletteOf = (depth: number, seed: number): [number, number, number][] =>
  Array.from({ length: PALETTE_SIZES[depth]! }, (_, i) => [mix(seed, i, 0) & 0xff, mix(seed, i, 1) & 0xff, mix(seed, i, 2) & 0xff]);

/** Every colour type, bit depth and form of transparency the encoder can make. */
function kinds(seed: number): Kind[] {
  const out: Kind[] = [];
  for (const bitDepth of [1, 2, 4, 8, 16] as const) {
    out.push({ name: `${bitDepth}-bit grey`, spec: { colorType: 0, bitDepth, pixel: (x, y) => [sample(bitDepth, seed, x, y)] }, alpha: false, outType: 0 });
    // A colour key: about one pixel in three is the key.
    const key = [3, 2, 9, 77, 0x1234][[1, 2, 4, 8, 16].indexOf(bitDepth)]! % 2 ** bitDepth;
    out.push({
      name: `${bitDepth}-bit grey with a colour key`,
      spec: { colorType: 0, bitDepth, trns: [key >> 8, key & 0xff], pixel: (x, y) => [mix(seed, x, y, 5) % 3 === 0 ? key : sample(bitDepth, seed, x, y)] },
      alpha: true,
      outType: 4,
    });
  }
  for (const bitDepth of [8, 16] as const) {
    const rgb = (x: number, y: number): number[] => [0, 1, 2].map((c) => sample(bitDepth, seed, x, y, c));
    out.push({ name: `${bitDepth}-bit RGB`, spec: { colorType: 2, bitDepth, pixel: rgb }, alpha: false, outType: 2 });
    const key = bitDepth === 8 ? [10, 200, 30] : [0x1234, 0x5678, 0x9abc];
    out.push({
      name: `${bitDepth}-bit RGB with a colour key`,
      spec: { colorType: 2, bitDepth, trns: key.flatMap((k) => [k >> 8, k & 0xff]), pixel: (x, y) => (mix(seed, x, y, 5) % 3 === 0 ? key : rgb(x, y)) },
      alpha: true,
      outType: 6,
    });
    const greyAlpha = (x: number, y: number): number[] => [sample(bitDepth, seed, x, y), alphaSample(bitDepth, seed, x, y)];
    out.push({ name: `${bitDepth}-bit grey with alpha`, spec: { colorType: 4, bitDepth, pixel: greyAlpha }, alpha: true, outType: 4 });
    const rgba = (x: number, y: number): number[] => [...rgb(x, y), alphaSample(bitDepth, seed, x, y)];
    out.push({ name: `${bitDepth}-bit RGBA`, spec: { colorType: 6, bitDepth, pixel: rgba }, alpha: true, outType: 6 });
  }
  out.push({
    name: '8-bit RGB with a suggested palette',
    spec: { colorType: 2, palette: paletteOf(4, seed), pixel: (x, y) => [0, 1, 2].map((c) => sample(8, seed, x, y, c)) },
    alpha: false,
    outType: 2,
  });
  for (const bitDepth of [1, 2, 4, 8] as const) {
    const palette = paletteOf(bitDepth, seed + bitDepth);
    const pixel = (x: number, y: number): number[] => [mix(seed, x, y, 7) % palette.length];
    out.push({ name: `${bitDepth}-bit palette`, spec: { colorType: 3, bitDepth, palette, pixel }, alpha: false, outType: 2 });
    // Transparency for the first entries only, some of them fully transparent.
    const listed = Math.max(1, palette.length - 1);
    const trns = Array.from({ length: listed }, (_, i) => (i % 3 === 0 ? 0 : mix(seed, i, 11) & 0xff));
    out.push({ name: `${bitDepth}-bit palette with transparency`, spec: { colorType: 3, bitDepth, palette, trns, pixel }, alpha: true, outType: 6 });
  }
  return out;
}

/** Source size, then reduced size: tiny, one row or column, unchanged, one less, primes, and ratios of 3 to 8. */
const SIZES: [number, number, number, number][] = [
  [1, 1, 1, 1],
  [1, 9, 1, 4],
  [9, 1, 4, 1],
  [7, 5, 7, 5],
  [13, 11, 12, 10],
  [13, 11, 1, 1],
  [17, 13, 7, 5],
  [23, 19, 3, 2],
  [31, 7, 31, 2],
  [24, 18, 8, 6],
  [35, 30, 7, 6],
  [40, 24, 5, 3],
  [64, 40, 13, 9],
];

describe('reducedSize', () => {
  it('takes the width the drawing needs at the resolution, and the height in proportion', () => {
    // A signature of 2,000 by 1,000 pixels drawn 44 mm wide, and a wide one of 2,000 by 460 drawn 80 mm wide.
    expect(reducedSize(2000, 1000, 124.724, 300)).toEqual({ width: 520, height: 260 });
    expect(reducedSize(2000, 460, 226.77, 300)).toEqual({ width: 945, height: 217 });
    expect(reducedSize(2048, 2048, 113.39, 300)).toEqual({ width: 473, height: 473 });
  });

  it('never enlarges', () => {
    expect(reducedSize(2000, 1000, 480, 300)).toEqual({ width: 2000, height: 1000 });
    expect(reducedSize(2000, 1000, 600, 300)).toEqual({ width: 2000, height: 1000 });
    expect(reducedSize(3, 2, 1000, 1200)).toEqual({ width: 3, height: 2 });
  });

  it('keeps at least one row, and one column for a drawing of no width', () => {
    expect(reducedSize(4000, 10, 72, 72)).toEqual({ width: 72, height: 1 });
    expect(reducedSize(100, 50, 0, 300)).toEqual({ width: 1, height: 1 });
    expect(reducedSize(100, 1, 0, 300)).toEqual({ width: 1, height: 1 });
  });

  it('rounds the height to the nearest whole pixel, halves up', () => {
    // 3 · 1 / 2 = 1.5 rounds to 2; 5 · 2 / 4 = 2.5 to 3; 7 · 1 / 3 = 2.33 to 2.
    expect(reducedSize(2, 3, 1, 72)).toEqual({ width: 1, height: 2 });
    expect(reducedSize(4, 5, 2, 72)).toEqual({ width: 2, height: 3 });
    expect(reducedSize(3, 7, 1, 72)).toEqual({ width: 1, height: 2 });
  });
});

describe('reducePng', () => {
  const all = kinds(1);

  for (const interlace of [false, true]) {
    it.each(all.map((kind) => [kind.name, kind] as const))(
      `averages %s${interlace ? ', interlaced,' : ''} exactly as the definition, at every size`,
      async (_name, kind) => {
        for (const [srcW, srcH, width, height] of SIZES) {
          const file = encodePng({ ...kind.spec, width: srcW, height: srcH, interlace, filter: everyFilter });
          const out = await reduce(file, width, height);
          const decoded = expectedPixels(out);
          expect([decoded.width, decoded.height, out[25]]).toEqual([width, height, kind.outType]);
          const difference = byteDifference(decoded.rgba, areaAverage(expectedPixels(file), width, height, kind.alpha));
          expect(difference, `${srcW}x${srcH} to ${width}x${height}`).toBeUndefined();
        }
      },
    );
  }

  it('keeps the ink of a one-ink signature: every pixel with any alpha is the ink within one level', async () => {
    // A form signed on a tablet: ink (20, 30, 90) in antialiased strokes on a transparent white ground.
    const ink = [20, 30, 90];
    const coverage = (x: number, y: number): number => {
      let best = 0;
      for (const [phase, amplitude, centre, half] of [
        [0, 12, 25, 1.2],
        [1.7, 9, 50, 2.5],
        [3.1, 18, 40, 0.4],
      ] as const) {
        const d = Math.abs(y - (centre + amplitude * Math.sin(x / 17 + phase)));
        best = Math.max(best, Math.min(1, Math.max(0, half + 0.5 - d)));
      }
      return Math.round(best * 255);
    };
    for (const [bitDepth, interlace] of [[8, true], [16, false]] as const) {
      const scale = bitDepth === 16 ? 257 : 1;
      const file = encodePng({
        width: 200,
        height: 80,
        colorType: 6,
        bitDepth,
        interlace,
        pixel: (x, y) => {
          const a = coverage(x, y);
          return (a === 0 ? [255, 255, 255, 0] : [...ink, a]).map((v) => v * scale);
        },
      });
      for (const [width, height] of [[67, 27], [52, 21], [29, 12], [25, 10]]) {
        const { rgba } = expectedPixels(await reduce(file, width, height));
        let inked = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          if (rgba[i + 3] === 0) continue;
          inked += 1;
          for (let c = 0; c < 3; c += 1) expect(Math.abs(rgba[i + c]! - ink[c]!)).toBeLessThanOrEqual(1);
        }
        expect(inked).toBeGreaterThan(width);
      }
    }
  });

  it('writes grey for grey, alpha only where the file has transparency, and RGB for an opaque palette', async () => {
    const of = async (spec: Omit<PngSpec, 'width' | 'height'>): Promise<number> => (await reduce(encodePng({ width: 12, height: 8, ...spec }), 5, 3))[25]!;
    expect(await of({ colorType: 0, bitDepth: 16, pixel: (x) => [x * 5000] })).toBe(0);
    expect(await of({ colorType: 0, bitDepth: 2, pixel: (x) => [x % 4] })).toBe(0);
    expect(await of({ colorType: 4, pixel: (x) => [x * 20, 255] })).toBe(4);
    expect(await of({ colorType: 2, pixel: (x) => [x, 2 * x, 3 * x] })).toBe(2);
    expect(await of({ colorType: 6, pixel: (x) => [x, 2 * x, 3 * x, 255] })).toBe(6);
    expect(await of({ colorType: 3, bitDepth: 4, palette: [[1, 2, 3], [200, 100, 0]], pixel: (x) => [x % 2] })).toBe(2);
    expect(await of({ colorType: 3, bitDepth: 4, palette: [[1, 2, 3], [200, 100, 0]], trns: [255, 255], pixel: (x) => [x % 2] })).toBe(6);
  });

  it('writes a plain file that readPng accepts and passes on as it is', async () => {
    // A shop's logo, interlaced in 16 bits with a colour key: everything that is rewritten.
    const file = encodePng({
      width: 50,
      height: 30,
      colorType: 2,
      bitDepth: 16,
      interlace: true,
      trns: [0, 0, 0, 0, 0, 0],
      pixel: (x, y) => ((x - 25) ** 2 + (y - 15) ** 2 < 120 ? [60000, 3000, 9000] : [0, 0, 0]),
      filter: everyFilter,
    });
    const out = await reduce(file, 17, 10);
    expect([...out.subarray(0, 8)]).toEqual([...PNG_SIGNATURE]);
    // 8 bits, RGBA, compression 0, filter method 0, not interlaced.
    expect([...out.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);
    expect(chunkTypes(out)).toEqual(['IHDR', 'IDAT', 'IEND']);
    const rows = inflateSync(partsOf(out).idat[0]!);
    const rowBytes = 1 + 17 * 4;
    expect(rows.length).toBe(10 * rowBytes);
    for (let at = 0; at < rows.length; at += rowBytes) expect(rows[at]).toBe(0);
    const checked = await readPng(out, 'logo');
    expect([checked.width, checked.height]).toEqual([17, 10]);
    expect(checked.data).toBe(out);
  });

  it('reads image data split over several IDAT chunks and drops a suggested palette', async () => {
    const file = encodePng({ width: 30, height: 20, colorType: 2, palette: [[1, 2, 3]], pixel: (x, y) => [x * 8, y * 12, 99] });
    const parts = partsOf(file);
    expect(parts.palette).toBeUndefined();
    const data = parts.idat[0]!;
    const view = new DataView(file.buffer, file.byteOffset);
    const at = 8 + 25 + 12 + view.getUint32(33);
    const split = concat([
      file.subarray(0, at),
      chunk('IDAT', data.subarray(0, 7)),
      chunk('IDAT', data.subarray(7, 100)),
      chunk('IDAT', data.subarray(100)),
      chunk('IEND'),
    ]);
    expect(chunkTypes(split)).toEqual(['IHDR', 'PLTE', 'IDAT', 'IDAT', 'IDAT', 'IEND']);
    expect(Buffer.from(await reduce(split, 7, 5)).equals(Buffer.from(await reduce(file, 7, 5)))).toBe(true);
  });

  it('gives the same bytes on every machine', async () => {
    const seed = 4;
    const names = ['16-bit RGBA', '4-bit grey with a colour key', '8-bit palette with transparency', '16-bit RGB', '8-bit grey with alpha'];
    const set = kinds(seed).filter((kind) => names.includes(kind.name));
    const digest = createHash('sha256');
    for (const kind of set) {
      for (const interlace of [false, true]) {
        digest.update(await reduce(encodePng({ ...kind.spec, width: 97, height: 61, interlace, filter: everyFilter }), 29, 18));
      }
    }
    // Large enough for several slices of compressed rows.
    digest.update(await reduce(encodeLargePng(1201, 241, 6, 3), 600, 120));
    digest.update(await reduce(encodeLargePng(700, 300, 2, 5), 699, 299));
    expect(digest.digest('hex')).toBe('d41667b0ba18955c47fdbdf6799d610dd65a7e0c370c4ee8328fc6934c03dc0d');
  });

  it('calls the checkpoint at least once per source row and lets what it throws through', async () => {
    for (const interlace of [false, true]) {
      const file = encodePng({ width: 40, height: 30, colorType: 6, interlace, pixel: (x, y) => [x, y, x + y, 200] });
      let calls = 0;
      await reducePng(partsOf(file), { width: 9, height: 7 }, () => (calls += 1));
      expect(calls).toBeGreaterThanOrEqual(30);
      for (const k of [1, 2, 15, calls - 1, calls]) {
        const stop = new RenderError('TIMEOUT', 'the render took longer than 10 ms', { timeoutMs: 10 });
        let seen = 0;
        const thrown = await failure(
          reducePng(partsOf(file), { width: 9, height: 7 }, () => {
            seen += 1;
            if (seen === k) throw stop;
          }),
        );
        expect(thrown).toBe(stop);
      }
    }
  });

  it('gives way to the event loop when asked', async () => {
    const file = encodeLargePng(1300, 400, 6);
    let turns = 0;
    await reducePng(partsOf(file), { width: 1200, height: 300 }, () => {}, () => {
      turns += 1;
      return Promise.resolve();
    });
    expect(turns).toBeGreaterThanOrEqual(2);
  });

  it('refuses image data longer or shorter than the header implies, or with an unknown filter type', async () => {
    const header: PngHeader = { width: 2, height: 2, depth: 8, colourType: 0, interlace: 0 };
    const zlib = (raw: number[]): Uint8Array[] => [new Uint8Array(deflateSync(Uint8Array.from(raw)))];
    const size = { width: 1, height: 1 };
    const damaged = (parts: Parts): Promise<unknown> => failure(reducePng(parts, size, () => {}));
    await expect(reducePng({ header, idat: zlib([0, 1, 2, 0, 3, 4]) }, size, () => {})).resolves.toBeInstanceOf(Uint8Array);
    expect(await damaged({ header, idat: zlib([0, 1, 2, 0, 3]) })).toBeInstanceOf(Damaged);
    expect(await damaged({ header, idat: zlib([0, 1, 2, 0, 3, 4, 5]) })).toBeInstanceOf(Damaged);
    expect(await damaged({ header, idat: zlib([5, 1, 2, 0, 3, 4]) })).toBeInstanceOf(Damaged);
    expect(await damaged({ header, idat: [Uint8Array.of(1, 2, 3, 4)] })).toBeInstanceOf(Damaged);
    expect(await damaged({ header, idat: [new Uint8Array(deflateSync(new Uint8Array(50_000_000)))] })).toBeInstanceOf(Damaged);
    // Interlaced: the 2 by 2 image has passes 1, 6 and 7 only, 3 rows of 1 + 1, 1 + 1 and 1 + 2 bytes.
    const interlaced = { ...header, interlace: 1 as const };
    await expect(reducePng({ header: interlaced, idat: zlib([0, 1, 0, 2, 0, 3, 4]) }, size, () => {})).resolves.toBeInstanceOf(Uint8Array);
    expect(await damaged({ header: interlaced, idat: zlib([0, 1, 0, 2, 0, 3]) })).toBeInstanceOf(Damaged);
    expect(await damaged({ header: interlaced, idat: zlib([0, 1, 0, 2, 0, 3, 4, 0]) })).toBeInstanceOf(Damaged);
  });

  it('refuses a palette index beyond the palette as damaged', async () => {
    for (const interlace of [false, true]) {
      const file = encodePng({ width: 4, height: 3, colorType: 3, bitDepth: 2, palette: [[0, 0, 0], [9, 9, 9], [99, 99, 99]], interlace, pixel: (x) => [x] });
      expect(await failure(reduce(file, 2, 2))).toBeInstanceOf(Damaged);
    }
  });

  it('refuses a size larger than the picture, or not a whole number of pixels', async () => {
    const file = encodePng({ width: 6, height: 4, colorType: 0, pixel: (x) => [x] });
    for (const [width, height] of [[7, 4], [6, 5], [0, 1], [1, 0], [2.5, 1], [Number.NaN, 1]]) {
      const thrown = await failure(reduce(file, width, height));
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(Damaged);
      expect((thrown as Error).message).toMatch(/cannot be reduced to the size/);
    }
  });

  it('passes the pixels through unchanged at the size of the picture', async () => {
    const file = encodePng({ width: 16, height: 9, colorType: 6, bitDepth: 16, interlace: true, pixel: (x, y) => [x * 4000, y * 7000, 1234, x === 3 ? 0 : 65535] });
    const out = expectedPixels(await reduce(file, 16, 9));
    const source = expectedPixels(file);
    // Fully transparent pixels keep no colour.
    for (let i = 0; i < source.rgba.length; i += 4) if (source.rgba[i + 3] === 0) source.rgba.fill(0, i, i + 3);
    expect(byteDifference(out.rgba, source.rgba)).toBeUndefined();
  });
});

describe('partsOf', () => {
  it('takes the header, palette, transparency and image data of a checked file', () => {
    const file = encodePng({ width: 5, height: 3, colorType: 3, bitDepth: 4, palette: [[1, 2, 3], [4, 5, 6]], trns: [7], pixel: (x) => [x % 2] });
    const parts = partsOf(file);
    expect(parts.header).toEqual({ width: 5, height: 3, depth: 4, colourType: 3, interlace: 0 });
    expect([...parts.palette!]).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...parts.transparency!]).toEqual([7]);
    expect(parts.idat).toHaveLength(1);
    const plain = concat([PNG_SIGNATURE, chunk('IHDR', ihdr(1, 1, 8, 0)), chunk('IDAT', deflateSync(Uint8Array.of(0, 9))), chunk('IEND')]);
    expect(partsOf(plain).transparency).toBeUndefined();
  });
});
