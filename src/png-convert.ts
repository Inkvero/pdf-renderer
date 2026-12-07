// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Rewrites the kinds of PNG that the writer (pdfkit 0.21 with png-js) draws wrongly as plain 8-bit,
// non-interlaced files that it draws correctly:
// - interlaced files (pixels scrambled, colour keys ignored);
// - transparency by colour key (the key is read wrongly);
// - palette transparency below 8 bits per pixel, or listing only some entries of a 256-colour palette;
// - a suggested palette in a truecolour file (drawn as if indexed);
// - 16 bits per sample (one and a half to two and a half times the writer's memory, for no difference in
//   print): reduced to 8 by round(v / 257).
// The cost is fixed by the header before anything is decompressed: the image data is inflated to exactly the
// length the header implies, and no further, then unfiltered and converted row by row into the output.
// Gamma, chromaticities and colour profiles are not applied, as for every other PNG.

import { deflateSync, inflateSync } from 'node:zlib';
import { crc32 } from './png.ts';
import type { PngHeader } from './png.ts';

/** The image data does not fit the header: wrong length, an unknown filter type, or a palette index beyond the palette. */
export class Damaged extends Error {}

/** Samples per pixel for each colour type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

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

/**
 * Whether a file has to be rewritten before the writer sees it. `hasColourKey` is a `tRNS` chunk in a grey
 * or RGB file; `partialPalette` is palette transparency below 8 bits per pixel or listing fewer than all
 * entries of a 256-colour palette; `suggestedPalette` is a `PLTE` chunk in a truecolour file.
 */
export function needsConversion(h: PngHeader, hasColourKey: boolean, partialPalette: boolean, suggestedPalette: boolean): boolean {
  return h.depth === 16 || h.interlace === 1 || hasColourKey || partialPalette || suggestedPalette;
}

/** One pass of the image (the whole image when it is not interlaced): where its pixels go and its size. */
interface Pass {
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  width: number;
  height: number;
}

/** The passes of the image that hold pixels; an empty pass has no rows and no filter bytes. */
function passesOf(h: PngHeader): Pass[] {
  if (h.interlace === 0) return [{ x0: 0, y0: 0, dx: 1, dy: 1, width: h.width, height: h.height }];
  const passes: Pass[] = [];
  for (const [x0, y0, dx, dy] of PASSES) {
    const width = h.width > x0 ? Math.ceil((h.width - x0) / dx) : 0;
    const height = h.height > y0 ? Math.ceil((h.height - y0) / dy) : 0;
    if (width > 0 && height > 0) passes.push({ x0, y0, dx, dy, width, height });
  }
  return passes;
}

const rowBytesOf = (width: number, h: PngHeader): number => Math.ceil((width * CHANNELS[h.colourType]! * h.depth) / 8);

/** The Paeth predictor of the PNG specification. */
const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/**
 * Undoes the filter of the scanline at `at` (its filter byte) in place. `previous` is where the previous
 * scanline of the same pass starts after its filter byte, or -1 for the first.
 */
function unfilter(raw: Uint8Array, at: number, length: number, previous: number, bpp: number): void {
  const type = raw[at]!;
  const start = at + 1;
  const up = (i: number): number => (previous < 0 ? 0 : raw[previous + i]!);
  switch (type) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < length; i += 1) raw[start + i] = (raw[start + i]! + raw[start + i - bpp]!) & 0xff;
      return;
    case 2:
      if (previous >= 0) for (let i = 0; i < length; i += 1) raw[start + i] = (raw[start + i]! + raw[previous + i]!) & 0xff;
      return;
    case 3:
      for (let i = 0; i < length; i += 1) {
        const left = i >= bpp ? raw[start + i - bpp]! : 0;
        raw[start + i] = (raw[start + i]! + ((left + up(i)) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let i = 0; i < length; i += 1) {
        const left = i >= bpp ? raw[start + i - bpp]! : 0;
        const upLeft = i >= bpp ? up(i - bpp) : 0;
        raw[start + i] = (raw[start + i]! + paeth(left, up(i), upLeft)) & 0xff;
      }
      return;
    default:
      throw new Damaged('unknown filter type');
  }
}

/** One chunk: length, type, data and CRC-32 over type and data. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/**
 * Decodes the image data of a PNG whose structure `readPng` has checked and returns a complete PNG file of
 * the same pixels in 8 bits, not interlaced, with filter type 0 on every row and only IHDR, IDAT and IEND:
 * grey, grey with alpha, RGB or RGBA. A colour key becomes alpha 0 for the key and 255 otherwise, compared
 * at the bit depth of the file; palette transparency becomes alpha. Throws `Damaged` for image data that
 * does not fit the header; what `checkpoint` throws is passed on. `checkpoint` is called for every row.
 */
export async function convertPng(
  parts: { header: PngHeader; idat: Uint8Array[]; palette?: Uint8Array; transparency?: Uint8Array },
  checkpoint: () => void,
): Promise<Uint8Array> {
  const { header: h, palette, transparency } = parts;
  const channels = CHANNELS[h.colourType]!;
  const passes = passesOf(h);
  let expected = 0;
  for (const pass of passes) expected += pass.height * (1 + rowBytesOf(pass.width, h));

  // Inflating stops at the length the header implies: more data than that is damaged, never decompressed.
  checkpoint();
  let raw: Uint8Array;
  try {
    const compressed = parts.idat.length === 1 ? parts.idat[0]! : Buffer.concat(parts.idat);
    raw = inflateSync(compressed, { maxOutputLength: expected });
  } catch {
    throw new Damaged('the image data cannot be decompressed');
  }
  if (raw.length !== expected) throw new Damaged('the image data has the wrong length');
  checkpoint();

  // The output form: palette and colour-key transparency become an alpha channel; a suggested palette is dropped.
  const key = h.colourType === 0 || h.colourType === 2 ? transparency : undefined;
  const outType = h.colourType === 3 ? (transparency ? 6 : 2) : key ? (h.colourType === 0 ? 4 : 6) : h.colourType;
  const outChannels = CHANNELS[outType]!;
  const outRow = 1 + h.width * outChannels;
  // Rows start with filter type 0, the zero the buffer is made with.
  const out = new Uint8Array(h.height * outRow);

  const keyValues = key ? Array.from({ length: channels }, (_, c) => (key[2 * c]! << 8) | key[2 * c + 1]!) : undefined;
  const paletteEntries = palette ? palette.length / 3 : 0;
  /** Multiplies a low-bit grey sample to 0..255. */
  const stretch = h.depth < 8 ? 255 / (2 ** h.depth - 1) : 1;
  const bpp = Math.max(1, (channels * h.depth) >> 3);
  const samples = new Array<number>(channels).fill(0);

  let at = 0;
  for (const pass of passes) {
    const length = rowBytesOf(pass.width, h);
    let previous = -1;
    for (let row = 0; row < pass.height; row += 1) {
      checkpoint();
      unfilter(raw, at, length, previous, bpp);
      const start = at + 1;
      const y = pass.y0 + row * pass.dy;
      for (let i = 0; i < pass.width; i += 1) {
        // The samples of the pixel at the file's own bit depth.
        for (let c = 0; c < channels; c += 1) {
          const n = i * channels + c;
          if (h.depth === 16) samples[c] = (raw[start + 2 * n]! << 8) | raw[start + 2 * n + 1]!;
          else if (h.depth === 8) samples[c] = raw[start + n]!;
          else {
            const bit = n * h.depth;
            samples[c] = (raw[start + (bit >> 3)]! >> (8 - h.depth - (bit & 7))) & ((1 << h.depth) - 1);
          }
        }
        const target = y * outRow + 1 + (pass.x0 + i * pass.dx) * outChannels;
        if (h.colourType === 3) {
          const index = samples[0]!;
          if (index >= paletteEntries) throw new Damaged('a palette index beyond the palette');
          out[target] = palette![3 * index]!;
          out[target + 1] = palette![3 * index + 1]!;
          out[target + 2] = palette![3 * index + 2]!;
          if (outChannels === 4) out[target + 3] = index < transparency!.length ? transparency![index]! : 255;
          continue;
        }
        for (let c = 0; c < channels; c += 1) {
          const v = samples[c]!;
          out[target + c] = h.depth === 16 ? Math.round(v / 257) : v * stretch;
        }
        if (keyValues) {
          let keyed = true;
          for (let c = 0; c < channels; c += 1) if (samples[c] !== keyValues[c]) keyed = false;
          out[target + channels] = keyed ? 0 : 255;
        }
      }
      previous = start;
      at = start + length;
    }
  }

  checkpoint();
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, h.width);
  view.setUint32(4, h.height);
  ihdr.set([8, outType, 0, 0, 0], 8);
  const idat = deflateSync(out, { level: 9 });
  checkpoint();
  const pieces = [SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const file = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of pieces) {
    file.set(p, offset);
    offset += p.length;
  }
  return file;
}
