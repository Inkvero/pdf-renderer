// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A small PNG encoder for test images: every colour type, bit depth and interlacing, so the tests can make
// exactly the files they need instead of shipping binary images.

import { crc32, deflateSync } from 'node:zlib';

export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** Samples per pixel for each colour type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** One chunk: length, type, data and CRC-32 over type and data. */
export function chunk(type: string, data: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export interface PngSpec {
  width: number;
  height: number;
  /** 0 grey, 2 RGB, 3 palette, 4 grey and alpha, 6 RGB and alpha. */
  colorType: 0 | 2 | 3 | 4 | 6;
  bitDepth?: 1 | 2 | 4 | 8 | 16;
  interlace?: boolean;
  /** RGB triples, for colour type 3. */
  palette?: [number, number, number][];
  /** The raw `tRNS` chunk data. */
  trns?: number[];
  /** The samples of one pixel, each in the range of the bit depth. */
  pixel: (x: number, y: number) => number[];
  /** The filter type of each scanline, by its index in its pass; 0 (none) when not given. */
  filter?: (row: number) => 0 | 1 | 2 | 3 | 4;
}

/** Adam7: start x, start y, step x, step y of each pass. */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** The Paeth predictor of the PNG specification. */
const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** One scanline filtered with `type` against the previous scanline of its pass (zeros for the first). */
function filterRow(type: number, row: number[], previous: number[], bpp: number): number[] {
  return row.map((x, i) => {
    const a = i >= bpp ? row[i - bpp]! : 0;
    const b = previous[i] ?? 0;
    const c = i >= bpp ? (previous[i - bpp] ?? 0) : 0;
    const predicted = [0, a, b, (a + b) >> 1, paeth(a, b, c)][type]!;
    return (x - predicted) & 0xff;
  });
}

/** The scanlines of a (sub)image, each with its filter type in front. */
function scanlines(spec: PngSpec, xs: number[], ys: number[]): number[] {
  const depth = spec.bitDepth ?? 8;
  const bpp = Math.max(1, Math.ceil((CHANNELS[spec.colorType]! * depth) / 8));
  const out: number[] = [];
  let previous: number[] = [];
  ys.forEach((y, index) => {
    const row: number[] = [];
    let acc = 0;
    let bits = 0;
    for (const x of xs) {
      for (const sample of spec.pixel(x, y)) {
        if (depth === 16) {
          row.push(sample >> 8, sample & 0xff);
        } else if (depth === 8) {
          row.push(sample);
        } else {
          acc = (acc << depth) | sample;
          bits += depth;
          if (bits === 8) {
            row.push(acc);
            acc = 0;
            bits = 0;
          }
        }
      }
    }
    if (bits > 0) row.push(acc << (8 - bits));
    const type = spec.filter?.(index) ?? 0;
    out.push(type, ...filterRow(type, row, previous, bpp));
    previous = row;
  });
  return out;
}

const range = (start: number, end: number, step: number): number[] => {
  const out: number[] = [];
  for (let i = start; i < end; i += step) out.push(i);
  return out;
};

/** The raw image data before compression. */
function rawData(spec: PngSpec): Uint8Array {
  if (!spec.interlace) return Uint8Array.from(scanlines(spec, range(0, spec.width, 1), range(0, spec.height, 1)));
  const out: number[] = [];
  for (const [x0, y0, dx, dy] of PASSES) {
    const xs = range(x0, spec.width, dx);
    const ys = range(y0, spec.height, dy);
    if (xs.length === 0 || ys.length === 0) continue;
    out.push(...scanlines(spec, xs, ys));
  }
  return Uint8Array.from(out);
}

/** The IHDR chunk data. */
export function ihdr(width: number, height: number, bitDepth: number, colorType: number, interlace = 0): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data.set([bitDepth, colorType, 0, 0, interlace], 8);
  return data;
}

/** A complete PNG file. */
export function encodePng(spec: PngSpec): Uint8Array {
  if (CHANNELS[spec.colorType] === undefined) throw new Error('unknown colour type');
  const parts = [PNG_SIGNATURE, chunk('IHDR', ihdr(spec.width, spec.height, spec.bitDepth ?? 8, spec.colorType, spec.interlace ? 1 : 0))];
  if (spec.palette) parts.push(chunk('PLTE', Uint8Array.from(spec.palette.flat())));
  if (spec.trns) parts.push(chunk('tRNS', Uint8Array.from(spec.trns)));
  parts.push(chunk('IDAT', deflateSync(rawData(spec))), chunk('IEND'));
  return concat(parts);
}

/**
 * A large 8-bit PNG without a palette, made quickly: every row the same gradient, offset by its row
 * number. `seed` changes the samples, so that images of the same size can differ.
 */
export function encodeLargePng(width: number, height: number, colorType: 0 | 2 | 4 | 6, seed = 0): Uint8Array {
  const rowBytes = width * CHANNELS[colorType]!;
  const raw = new Uint8Array(height * (rowBytes + 1));
  for (let y = 0; y < height; y += 1) {
    const at = y * (rowBytes + 1);
    for (let i = 0; i < rowBytes; i += 1) raw[at + 1 + i] = (i + y + seed * 37) & 0xff;
  }
  return concat([PNG_SIGNATURE, chunk('IHDR', ihdr(width, height, 8, colorType)), chunk('IDAT', deflateSync(raw)), chunk('IEND')]);
}

/**
 * A large 16-bit RGBA, interlaced PNG, made quickly: bands of colour whose alpha fades across the image,
 * so that it compresses to well under the 8 MB a file may have. The worst case for converting.
 */
export function encodeLarge16BitInterlacedPng(width: number, height: number): Uint8Array {
  const passes = PASSES.map(([x0, y0, dx, dy]) => ({
    x0,
    y0,
    dx,
    dy,
    w: width > x0 ? Math.ceil((width - x0) / dx) : 0,
    h: height > y0 ? Math.ceil((height - y0) / dy) : 0,
  })).filter((p) => p.w > 0 && p.h > 0);
  const raw = new Uint8Array(passes.reduce((n, p) => n + p.h * (1 + p.w * 8), 0));
  const view = new DataView(raw.buffer);
  let at = 0;
  for (const p of passes) {
    for (let j = 0; j < p.h; j += 1) {
      at += 1;
      const y = p.y0 + j * p.dy;
      for (let i = 0; i < p.w; i += 1) {
        const x = p.x0 + i * p.dx;
        // Bands of 16 pixels in each sample, so the picture compresses well.
        view.setUint16(at, ((x >> 4) & 0xff) * 257);
        view.setUint16(at + 2, ((y >> 4) & 0xff) * 257);
        view.setUint16(at + 4, (((x + y) >> 5) & 0xff) * 257);
        view.setUint16(at + 6, Math.floor(((x >> 4) / ((width >> 4) + 1)) * 255) * 257);
        at += 8;
      }
    }
  }
  return concat([PNG_SIGNATURE, chunk('IHDR', ihdr(width, height, 16, 6, 1)), chunk('IDAT', deflateSync(raw)), chunk('IEND')]);
}
