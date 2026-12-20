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

import { deflateRawFlushed } from './deflate.ts';
import { crc32, inflateImageData } from './png.ts';
import type { PngHeader } from './png.ts';

/** The image data does not fit the header: wrong length, an unknown filter type, or a palette index beyond the palette. */
export class Damaged extends Error {}

/** Samples per pixel for each colour type. */
export const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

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

/** The parts of a PNG file whose structure `readPng` has checked that its pixels are read from. */
export interface PngParts {
  header: PngHeader;
  /** The data of the IDAT chunks, in order. */
  idat: Uint8Array[];
  /** The PLTE chunk of a palette file. */
  palette?: Uint8Array;
  /** The tRNS chunk: palette transparency or a colour key. */
  transparency?: Uint8Array;
}

/** One pass of the image (the whole image when it is not interlaced): where its pixels go and its size. */
export interface Pass {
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

/** 16-bit samples reduced to 8 bits, round(v / 257), by table. */
const scale16 = Uint8Array.from({ length: 65536 }, (_, v) => Math.round(v / 257));

/**
 * The zlib compression level of a rewritten file, chosen by measurement. A small valid file can become 16 MB
 * of rows with only a few distinct values, where zlib's search is slowest: compressing 16 MB of two- to
 * four-valued data took about 0.2 s at level 1, 0.45 s at level 4, 0.8 to 0.95 s at level 5, 3 s at level 6
 * and over a minute at level 9. Level 4 keeps the whole conversion of every such case at the limits under
 * a second; its files were about 20 percent larger than level 9 for logos and 3 percent for PngSuite. These
 * times are zlib's; the pinned deflate (see deflate.ts), which writes the same bytes, takes about three
 * times as long: about 0.45 s for the slowest 16 MB at level 4.
 */
export const LEVEL = 4;
/** Bytes of rows compressed between two checkpoints, see `compress`: under 40 ms of work at level 4 on the slowest data measured. */
export const SLICE_BYTES = 256 * 1024;

/** Adler-32 of `bytes`, continuing from `adler`, as zlib computes it. */
function adler32(bytes: Uint8Array, adler: number): number {
  let a = adler & 0xffff;
  let b = adler >>> 16;
  for (let i = 0; i < bytes.length; ) {
    // 5,552 bytes is the most that can be summed before the sums must be reduced (as in zlib).
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i += 1) {
      a += bytes[i]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * Compresses the scanlines of a rewritten file as one zlib stream, in slices of whole rows of about
 * `sliceBytes`, with a checkpoint after each, so that a time limit or an abort stops the work within a
 * slice. Each slice is deflated on its own and ended with a sync flush, so the bytes depend only on the
 * rows and the slice size, never on timing; an empty final block, the zlib header and the Adler-32 of all
 * rows close the stream. A slice does not reach back into the one before, which costs little: the slices
 * are far longer than the 32 KB that deflate looks back.
 * After each slice `pause` may hand a turn of the event loop to timers and other renders.
 */
export async function compress(
  rows: Uint8Array,
  rowBytes: number,
  checkpoint: () => void,
  pause: () => Promise<void> | undefined = () => undefined,
  level: number = LEVEL,
  sliceBytes: number = SLICE_BYTES,
): Promise<Uint8Array> {
  const step = Math.max(1, Math.floor(sliceBytes / rowBytes)) * rowBytes;
  // CMF: deflate with a 32 KB window; FLG: the level class, and a check value that makes CMF.FLG a multiple of 31.
  const levelClass = level <= 1 ? 0 : level <= 5 ? 1 : level === 6 ? 2 : 3;
  const flg = (levelClass << 6) | (31 - (((0x78 << 8) | (levelClass << 6)) % 31));
  const parts: Uint8Array[] = [Uint8Array.of(0x78, flg)];
  let adler = 1;
  for (let at = 0; at < rows.length; at += step) {
    const slice = rows.subarray(at, Math.min(rows.length, at + step));
    parts.push(deflateRawFlushed(slice, level));
    adler = adler32(slice, adler);
    checkpoint();
    const turn = pause();
    if (turn) await turn;
  }
  // The final block: fixed Huffman codes, no data.
  parts.push(Uint8Array.of(0x03, 0x00));
  const trailer = new Uint8Array(4);
  new DataView(trailer.buffer).setUint32(0, adler);
  parts.push(trailer);
  const stream = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    stream.set(p, offset);
    offset += p.length;
  }
  return stream;
}

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/**
 * The colour type a file is rewritten as: a palette becomes RGB, or RGBA when the file has palette
 * transparency; a colour key adds alpha to grey or RGB; every other type is kept, and a suggested palette
 * is dropped.
 */
export function outputType(h: PngHeader, transparency: Uint8Array | undefined): number {
  const key = h.colourType === 0 || h.colourType === 2 ? transparency : undefined;
  return h.colourType === 3 ? (transparency ? 6 : 2) : key ? (h.colourType === 0 ? 4 : 6) : h.colourType;
}

/**
 * Writes the `width` pixels of one unfiltered scanline (its filter byte first) into `out` as 8-bit samples of
 * the output type (see `outputType`), the first at `target` and each next one `step` bytes further.
 */
export type SampleWriter = (line: Uint8Array, width: number, out: Uint8Array, target: number, step: number) => void;

/**
 * The `SampleWriter` of a file: palette entries looked up, 16-bit samples reduced by round(v / 257), low-bit
 * grey stretched to 0..255, and a colour key turned into alpha 0 for the key and 255 otherwise, compared at
 * the bit depth of the file. Throws `Damaged` for a palette index beyond the palette.
 */
export function sampleWriter(parts: PngParts): SampleWriter {
  const { header: h, palette, transparency } = parts;
  const channels = CHANNELS[h.colourType]!;
  const outChannels = CHANNELS[outputType(h, transparency)]!;
  const key = h.colourType === 0 || h.colourType === 2 ? transparency : undefined;
  const keyValues = key ? Array.from({ length: channels }, (_, c) => (key[2 * c]! << 8) | key[2 * c + 1]!) : undefined;
  const paletteEntries = palette ? palette.length / 3 : 0;
  /** Multiplies a low-bit grey sample to 0..255. */
  const stretch = h.depth < 8 ? 255 / (2 ** h.depth - 1) : 1;

  return (line, width, out, target, step) => {
    if (h.colourType === 3) {
      for (let i = 0; i < width; i += 1, target += step) {
        const bit = i * h.depth;
        const index = h.depth === 8 ? line[1 + i]! : (line[1 + (bit >> 3)]! >> (8 - h.depth - (bit & 7))) & ((1 << h.depth) - 1);
        if (index >= paletteEntries) throw new Damaged('a palette index beyond the palette');
        out[target] = palette![3 * index]!;
        out[target + 1] = palette![3 * index + 1]!;
        out[target + 2] = palette![3 * index + 2]!;
        if (outChannels === 4) out[target + 3] = index < transparency!.length ? transparency![index]! : 255;
      }
      return;
    }
    // Grey, grey with alpha, RGB or RGBA; below 8 bits only grey. A colour key is compared with the samples
    // at the file's own bit depth, before they are scaled.
    let at = 1;
    for (let i = 0; i < width; i += 1, target += step) {
      let keyed = keyValues !== undefined;
      for (let c = 0; c < channels; c += 1) {
        let v: number;
        if (h.depth === 16) {
          v = (line[at]! << 8) | line[at + 1]!;
          at += 2;
          out[target + c] = scale16[v]!;
        } else if (h.depth === 8) {
          v = line[at]!;
          at += 1;
          out[target + c] = v;
        } else {
          const bit = i * h.depth;
          v = (line[1 + (bit >> 3)]! >> (8 - h.depth - (bit & 7))) & ((1 << h.depth) - 1);
          out[target + c] = v * stretch;
        }
        if (keyed && v !== keyValues![c]) keyed = false;
      }
      if (keyValues) out[target + channels] = keyed ? 0 : 255;
    }
  };
}

/**
 * Decompresses the image data piece by piece and hands each scanline as it comes, unfiltered and with its
 * filter byte first, to `onRow` with its pass and its index in the pass. Only the current and the previous
 * scanline are kept, and decompressing stops at the first byte beyond the length the header implies.
 * Throws `Damaged` for image data shorter or longer than the header implies or with an unknown filter type;
 * what `checkpoint` or `onRow` throws is passed on. `checkpoint` is called before decompressing, for every
 * piece of decompressed data and for every row.
 */
export async function readScanlines(
  parts: PngParts,
  checkpoint: () => void,
  onRow: (pass: Pass, row: number, line: Uint8Array) => void,
): Promise<void> {
  const h = parts.header;
  const passes = passesOf(h);
  const bpp = Math.max(1, (CHANNELS[h.colourType]! * h.depth) >> 3);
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
      onRow(pass, row, line);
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
  const stream = inflateImageData(parts.idat);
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
}

/** A complete PNG file of plain 8-bit rows: IHDR, the compressed rows `idat` as one IDAT chunk, and IEND. */
export function pngFile(width: number, height: number, colourType: number, idat: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, colourType, 0, 0, 0], 8);
  const pieces = [SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const file = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of pieces) {
    file.set(p, offset);
    offset += p.length;
  }
  return file;
}

/**
 * Decodes the image data of a PNG whose structure `readPng` has checked and returns a complete PNG file of
 * the same pixels in 8 bits, not interlaced, with filter type 0 on every row and only IHDR, IDAT and IEND:
 * grey, grey with alpha, RGB or RGBA. A colour key becomes alpha 0 for the key and 255 otherwise, compared
 * at the bit depth of the file; palette transparency becomes alpha. Throws `Damaged` for image data that
 * does not fit the header; what `checkpoint` throws is passed on. `checkpoint` is called for every row.
 */
export async function convertPng(
  parts: PngParts,
  checkpoint: () => void,
  pause?: () => Promise<void> | undefined,
): Promise<Uint8Array> {
  const h = parts.header;
  // The output form: palette and colour-key transparency become an alpha channel; a suggested palette is dropped.
  const outType = outputType(h, parts.transparency);
  const outChannels = CHANNELS[outType]!;
  const outRow = 1 + h.width * outChannels;
  // Rows start with filter type 0, the zero the buffer is made with.
  const out = new Uint8Array(h.height * outRow);
  const write = sampleWriter(parts);
  await readScanlines(parts, checkpoint, (pass, row, line) => {
    write(line, pass.width, out, (pass.y0 + row * pass.dy) * outRow + 1 + pass.x0 * outChannels, pass.dx * outChannels);
  });

  checkpoint();
  const idat = await compress(out, outRow, checkpoint, pause);
  checkpoint();
  return pngFile(h.width, h.height, outType, idat);
}
