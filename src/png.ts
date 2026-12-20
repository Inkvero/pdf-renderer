// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Checks a PNG before it reaches the writer: structure, checksums and size, all from the chunks and the
// header before any image data is decompressed. Files the writer (pdfkit 0.21 with png-js) draws correctly
// are passed on as they are; the kinds it draws wrongly (16-bit, interlaced, colour key, palette transparency
// below 8 bits or listing only part of a 256-colour palette, a suggested palette in a truecolour file) are
// rewritten as plain 8-bit files first, see png-convert.ts.

import { RenderError } from './errors.ts';
import { Damaged, convertPng, needsConversion } from './png-convert.ts';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_SIDE = 4096;
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The bit depths each colour type allows, and its samples per pixel. */
const COLOUR_TYPES: Record<number, { depths: number[]; channels: number }> = {
  0: { depths: [1, 2, 4, 8, 16], channels: 1 },
  2: { depths: [8, 16], channels: 3 },
  3: { depths: [1, 2, 4, 8], channels: 1 },
  4: { depths: [8, 16], channels: 2 },
  6: { depths: [8, 16], channels: 4 },
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 as PNG uses it (ISO 3309). */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface PngHeader {
  width: number;
  height: number;
  depth: number;
  colourType: number;
  /** 1 for Adam7 interlacing. */
  interlace: 0 | 1;
}

/**
 * The image data of all IDAT chunks of `data` as one piece (at most the 8 MB a file may have), without a
 * copy when there is one chunk. Handed to the decompressor as hundreds of thousands of tiny pieces, the data
 * of a file split into tiny chunks takes seconds to decompress, with no checkpoint in between.
 */
export function joinImageData(data: Uint8Array, starts: number[], ends: number[], checkpoint: () => void): Uint8Array {
  if (starts.length === 1) return data.subarray(starts[0], ends[0]);
  let length = 0;
  for (let i = 0; i < starts.length; i += 1) length += ends[i]! - starts[i]!;
  const joined = new Uint8Array(length);
  let at = 0;
  for (let i = 0; i < starts.length; i += 1) {
    if (i % 65_536 === 0) checkpoint();
    joined.set(data.subarray(starts[i], ends[i]), at);
    at += ends[i]! - starts[i]!;
  }
  return joined;
}

/** The image data of all IDAT chunks decompressed, as a stream of pieces; the data is not copied. */
export function inflateImageData(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  const data = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
  return source.pipeThrough(new DecompressionStream('deflate') as unknown as TransformStream<Uint8Array, Uint8Array>);
}

/** Decompresses zlib data and checks that it holds exactly the scanlines of the header, each with a valid filter type. */
async function checkImageData(chunks: Uint8Array[], header: PngHeader, checkpoint: () => void): Promise<boolean> {
  const rowBytes = Math.ceil((header.width * COLOUR_TYPES[header.colourType]!.channels * header.depth) / 8);
  const expected = header.height * (rowBytes + 1);
  const stream = inflateImageData(chunks);
  const reader = stream.getReader();
  let total = 0;
  /** Where the next scanline starts: its first byte is the filter type, 0 to 4. */
  let row = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      checkpoint();
      for (; row < total + value.length; row += rowBytes + 1) if (value[row - total]! > 4) return false;
      total += value.length;
      if (total > expected) return false;
    }
  } catch (error) {
    // A time limit or an abort is passed on; anything else means the data could not be decompressed.
    if (error instanceof RenderError) throw error;
    return false;
  } finally {
    reader.cancel().catch(() => {});
  }
  return total === expected;
}

/** Refuses a PNG of more than `maxPixels` pixels (width times height) with `ASSET_INVALID` naming `asset`. */
export function checkPixels(width: number, height: number, asset: string, maxPixels: number): void {
  if (width * height > maxPixels) {
    const reason = `more than ${maxPixels} pixels (maxImagePixels)`;
    throw new RenderError('ASSET_INVALID', `asset "${asset}": ${reason}`, { asset, reason });
  }
}

export interface PngOptions {
  /** More pixels (width times height) than this is `ASSET_INVALID`, found in the header. */
  maxPixels?: number;
  /**
   * Called with the number of pixels once the structure of the file is checked and before its image data is
   * decompressed, the costly part; may throw to stop.
   */
  reserve?: (pixels: number) => void;
  /**
   * A turn of the event loop to await, or `undefined`; asked for between the slices of a file being
   * rewritten, so that the work of a large one gives way to timers and other renders.
   */
  pause?: () => Promise<void> | undefined;
}

/**
 * Checks a PNG file and returns its size in pixels and the file to embed: `data` itself when the writer
 * draws it correctly, otherwise the same pixels rewritten as a plain 8-bit file. Throws `ASSET_INVALID`
 * with `{ asset, reason }`. `checkpoint` is called for every chunk, every piece of decompressed data and
 * every row converted, and may throw to stop.
 */
export async function readPng(
  data: Uint8Array,
  asset: string,
  checkpoint: () => void = () => {},
  options: PngOptions = {},
): Promise<{ width: number; height: number; data: Uint8Array }> {
  const { maxPixels = Infinity, reserve, pause } = options;
  const refuse = (reason: string): never => {
    throw new RenderError('ASSET_INVALID', `asset "${asset}": ${reason}`, { asset, reason });
  };
  if (data.length > MAX_BYTES) refuse('larger than 8 MB');
  if (data.length < 8 || SIGNATURE.some((b, i) => data[i] !== b)) refuse('not a PNG file');

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let header: PngHeader | undefined;
  let palette: Uint8Array | undefined;
  let paletteEntries = 0;
  let transparency: Uint8Array | undefined;
  /**
   * Where the data of each IDAT chunk starts and ends, as numbers: a file may hold hundreds of thousands of
   * tiny chunks, and a view of each would cost far more memory than the file.
   */
  const imageStarts: number[] = [];
  const imageEnds: number[] = [];
  let ended = false;
  let at = 8;
  while (at < data.length) {
    checkpoint();
    if (ended) refuse('data after IEND');
    if (at + 12 > data.length) refuse('truncated chunk');
    const length = view.getUint32(at);
    if (length > data.length - at - 12) refuse('truncated chunk');
    const type = String.fromCharCode(...data.subarray(at + 4, at + 8));
    if (!/^[A-Za-z]{4}$/.test(type)) refuse('invalid chunk type');
    const body = data.subarray(at + 8, at + 8 + length);
    if (crc32(data.subarray(at + 4, at + 8 + length)) !== view.getUint32(at + 8 + length)) refuse('chunk CRC mismatch');
    at += 12 + length;

    if (!header && type !== 'IHDR') refuse('missing IHDR');
    switch (type) {
      case 'IHDR': {
        if (header || length !== 13) refuse('invalid IHDR');
        const h = new DataView(body.buffer, body.byteOffset, 13);
        const [width, height] = [h.getUint32(0), h.getUint32(4)];
        const [depth, colourType, compression, filter, interlace] = body.subarray(8, 13);
        if (width === 0 || height === 0) refuse('width or height is 0');
        if (width > MAX_SIDE || height > MAX_SIDE) refuse('larger than 4096 pixels on a side');
        if (!COLOUR_TYPES[colourType!]?.depths.includes(depth!)) refuse('invalid bit depth or colour type');
        if (compression !== 0 || filter !== 0 || interlace! > 1) refuse('invalid IHDR');
        checkPixels(width, height, asset, maxPixels);
        header = { width, height, depth: depth!, colourType: colourType!, interlace: interlace as 0 | 1 };
        break;
      }
      case 'PLTE':
        if (paletteEntries > 0 || imageStarts.length > 0 || length === 0 || length % 3 !== 0 || length / 3 > 256) refuse('invalid PLTE');
        if (header!.colourType === 0 || header!.colourType === 4) refuse('invalid PLTE');
        // In a truecolour file the palette is only a suggestion; the file is rewritten without it.
        palette = body;
        paletteEntries = length / 3;
        break;
      case 'tRNS':
        transparency = body;
        break;
      case 'IDAT':
        imageStarts.push(at - 4 - length);
        imageEnds.push(at - 4);
        break;
      case 'IEND':
        ended = true;
        break;
      default:
        // An unknown critical chunk changes how the image must be read; ancillary ones can be skipped.
        if (type.charCodeAt(0) < 0x61) refuse(`unknown critical chunk ${type}`);
    }
  }
  if (!header) return refuse('missing IHDR');
  if (imageStarts.length === 0) refuse('missing IDAT');
  if (!ended) refuse('missing IEND');

  if (header.colourType === 3) {
    if (paletteEntries === 0) refuse('missing PLTE');
    if (paletteEntries > 2 ** header.depth) refuse('invalid PLTE');
  }
  let hasColourKey = false;
  let partialPalette = false;
  if (transparency) {
    // A colour key is one 16-bit sample for grey and three for RGB.
    if (header.colourType === 0 || header.colourType === 2) {
      if (transparency.length !== (header.colourType === 0 ? 2 : 6)) refuse('invalid tRNS');
      hasColourKey = true;
    } else if (header.colourType !== 3 || transparency.length > paletteEntries) refuse('invalid tRNS');
    else partialPalette = header.depth < 8 || (paletteEntries === 256 && transparency.length < 256);
  }
  const suggestedPalette = header.colourType !== 3 && palette !== undefined;
  reserve?.(header.width * header.height);
  const imageData = [joinImageData(data, imageStarts, imageEnds, checkpoint)];
  const size = { width: header.width, height: header.height };
  if (!needsConversion(header, hasColourKey, partialPalette, suggestedPalette)) {
    if (!(await checkImageData(imageData, header, checkpoint))) refuse('image data is damaged');
    return { ...size, data };
  }
  try {
    const converted = await convertPng(
      { header, idat: imageData, palette: header.colourType === 3 ? palette : undefined, transparency },
      checkpoint,
      pause,
    );
    return { ...size, data: converted };
  } catch (error) {
    if (error instanceof Damaged) refuse('image data is damaged');
    throw error;
  }
}
