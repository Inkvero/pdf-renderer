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
// length the header implies, and no further, unfiltered and converted row by row into the output as it
// comes; only the output and two scanlines are held.
// Gamma, chromaticities and colour profiles are not applied, as for every other PNG.

import { deflateSync } from 'node:zlib';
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
 * Undoes the filter of a scanline in place: `row[0]` is its filter type, the rest its bytes. `previous` is
 * the previous scanline of the same pass, already unfiltered, or `undefined` for the first.
 */
function unfilter(row: Uint8Array, previous: Uint8Array | undefined, bpp: number): void {
  const length = row.length;
  const up = (i: number): number => (previous === undefined ? 0 : previous[i]!);
  switch (row[0]) {
    case 0:
      return;
    case 1:
      for (let i = 1 + bpp; i < length; i += 1) row[i] = (row[i]! + row[i - bpp]!) & 0xff;
      return;
    case 2:
      if (previous) for (let i = 1; i < length; i += 1) row[i] = (row[i]! + previous[i]!) & 0xff;
      return;
    case 3:
      for (let i = 1; i < length; i += 1) {
        const left = i > bpp ? row[i - bpp]! : 0;
        row[i] = (row[i]! + ((left + up(i)) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let i = 1; i < length; i += 1) {
        const left = i > bpp ? row[i - bpp]! : 0;
        const upLeft = i > bpp ? up(i - bpp) : 0;
        row[i] = (row[i]! + paeth(left, up(i), upLeft)) & 0xff;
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

  /** Converts one unfiltered scanline of `pass` (its filter byte first) into its pixels of the output. */
  const convertRow = (pass: Pass, row: number, line: Uint8Array): void => {
    const y = pass.y0 + row * pass.dy;
    for (let i = 0; i < pass.width; i += 1) {
      // The samples of the pixel at the file's own bit depth.
      for (let c = 0; c < channels; c += 1) {
        const n = i * channels + c;
        if (h.depth === 16) samples[c] = (line[1 + 2 * n]! << 8) | line[2 + 2 * n]!;
        else if (h.depth === 8) samples[c] = line[1 + n]!;
        else {
          const bit = n * h.depth;
          samples[c] = (line[1 + (bit >> 3)]! >> (8 - h.depth - (bit & 7))) & ((1 << h.depth) - 1);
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
  };

  // The image data is decompressed piece by piece and taken apart into scanlines as it comes: only the
  // current and the previous scanline are kept, and decompressing stops at the first byte beyond the
  // length the header implies. Shorter or longer is damaged.
  let passIndex = 0;
  let row = 0;
  let line = new Uint8Array(1 + rowBytesOf(passes[0]!.width, h));
  let previous = new Uint8Array(line.length);
  let filled = 0;
  const take = (piece: Uint8Array): void => {
    for (let at = 0; at < piece.length; ) {
      if (passIndex === passes.length) throw new Damaged('more image data than the header implies');
      const n = Math.min(piece.length - at, line.length - filled);
      line.set(piece.subarray(at, at + n), filled);
      filled += n;
      at += n;
      if (filled < line.length) continue;
      checkpoint();
      const pass = passes[passIndex]!;
      unfilter(line, row === 0 ? undefined : previous, bpp);
      convertRow(pass, row, line);
      [line, previous] = [previous, line];
      filled = 0;
      row += 1;
      if (row === pass.height) {
        passIndex += 1;
        row = 0;
        if (passIndex < passes.length) {
          line = new Uint8Array(1 + rowBytesOf(passes[passIndex]!.width, h));
          previous = new Uint8Array(line.length);
        }
      }
    }
  };

  checkpoint();
  const stream = new Blob(parts.idat as Uint8Array<ArrayBuffer>[]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  try {
    for (;;) {
      const piece = await reader.read().catch(() => {
        throw new Damaged('the image data cannot be decompressed');
      });
      if (piece.done) break;
      checkpoint();
      take(piece.value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  if (passIndex !== passes.length) throw new Damaged('less image data than the header implies');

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
