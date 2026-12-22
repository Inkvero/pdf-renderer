// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Reduces a PNG picture to fewer pixels, for a picture drawn smaller than its pixels need at a given
// resolution. Each pixel of the result is the exact area average of the source pixels under it: source
// column x covers [x·dstW, (x+1)·dstW) and result column i covers [i·srcW, (i+1)·srcW), so every source
// pixel counts with the length it shares with the result's column times the length it shares with its row.
// With alpha the average is premultiplied: alpha is round(Sa / T) and each colour round(Sc / Sa), where
// T = srcW·srcH is the area of one result pixel, Sa the weighted sum of alpha and Sc of colour times alpha;
// so a transparent ground lends no colour to the edge of a drawing. Without alpha each sample is
// round(Sc / T). Values are averaged as stored, after the conversion png-convert.ts makes (16-bit samples
// reduced by round(v / 257), low-bit grey stretched, a palette looked up, a colour key turned into alpha).
//
// Only +, −, × and exact division on integers are used, so the result is the same on every platform. The
// sums are held in doubles, exact below 2^53: readPng allows at most 4,096 pixels on a side, so T is at most
// 2^24, a sum of colour times alpha below 255 · 255 · T < 2^40, and the 2·n + d of a rounding below 2^42.
//
// A file that is not interlaced is read as png-convert.ts reads it: decompressed in pieces and taken apart
// into scanlines, each one unfiltered against the previous one, converted to 8-bit samples, summed into
// one row of result columns, and that into the at most two result rows it overlaps; a result row is
// finished as soon as its last source row has been added. Only these few rows and the small result are
// held: the full source picture is never in memory. An interlaced file has its passes in no row order, so
// it is first decoded into one full 8-bit picture of the output type, as convertPng does (bounded by the
// pixel limit, and dropped once averaged), whose rows are then averaged in the same way.

import { CHANNELS, compress, outputType, pngFile, readScanlines, sampleWriter } from './png-convert.ts';
import type { PngParts } from './png-convert.ts';
import { joinImageData } from './png.ts';
import type { PngHeader } from './png.ts';

/** Floor of `n / d` for non-negative integers: exact, as the division of n − n mod d by d leaves no remainder. */
const quotient = (n: number, d: number): number => (n - (n % d)) / d;

/** round(n / d), halves up, for non-negative integers: floor((2n + d) / 2d). */
const rounded = (n: number, d: number): number => quotient(2 * n + d, 2 * d);

/**
 * The size in pixels a picture of `width` by `height` pixels is reduced to when drawn `drawnWidth` points
 * wide at no more than `resolution` pixels per inch: the width that resolution needs, rounded up, and the
 * height in proportion, rounded to the nearest whole pixel, each at least 1 and never more than the picture has.
 */
export function reducedSize(
  width: number,
  height: number,
  drawnWidth: number,
  resolution: number,
): { width: number; height: number } {
  const w = Math.min(width, Math.max(1, Math.ceil((drawnWidth * resolution) / 72)));
  return { width: w, height: Math.min(height, Math.max(1, rounded(height * w, width))) };
}

/**
 * The parts of a PNG file whose structure `readPng` has checked, for `reducePng`: its header, its palette
 * when it is a palette file (a suggested palette in a truecolour file is left out), its transparency, and
 * the data of its IDAT chunks as one piece. `checkpoint` is called between chunks.
 */
export function partsOf(file: Uint8Array, checkpoint: () => void = () => {}): PngParts {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let header: PngHeader | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const starts: number[] = [];
  const ends: number[] = [];
  for (let at = 8, count = 0; at + 12 <= file.length; count += 1) {
    if (count % 65_536 === 0) checkpoint();
    const length = view.getUint32(at);
    const type = String.fromCharCode(file[at + 4]!, file[at + 5]!, file[at + 6]!, file[at + 7]!);
    const start = at + 8;
    at = start + length + 4;
    if (type === 'IHDR') {
      header = {
        width: view.getUint32(start),
        height: view.getUint32(start + 4),
        depth: file[start + 8]!,
        colourType: file[start + 9]!,
        interlace: file[start + 12] as 0 | 1,
      };
    } else if (type === 'PLTE') palette = file.subarray(start, start + length);
    else if (type === 'tRNS') transparency = file.subarray(start, start + length);
    else if (type === 'IDAT') {
      starts.push(start);
      ends.push(start + length);
    } else if (type === 'IEND') break;
  }
  if (!header || starts.length === 0) throw new Error('not a PNG file checked by readPng');
  return {
    header,
    idat: [joinImageData(file, starts, ends, checkpoint)],
    palette: header.colourType === 3 ? palette : undefined,
    transparency,
  };
}

/**
 * Reduces the picture of `parts` (see `partsOf`) to `size` by an exact area average, and returns a
 * complete PNG file of it: 8 bits, not interlaced, filter type 0 on every row and only IHDR, IDAT and IEND.
 * Its colour type is the one `convertPng` writes: grey stays grey, a palette becomes RGB, a colour key or
 * palette transparency becomes alpha, and an opaque file gains none. `size` must be whole numbers of
 * pixels, at least 1 and at most the picture's own; anything else is a plain `Error`. Throws `Damaged` for
 * image data that does not fit the header; what `checkpoint` throws is passed on. `checkpoint` is called
 * for every piece of decompressed data and every source row; `pause` may hand a turn of the event loop to
 * timers and other renders while the result is compressed.
 */
export async function reducePng(
  parts: PngParts,
  size: { width: number; height: number },
  checkpoint: () => void,
  pause?: () => Promise<void> | undefined,
): Promise<Uint8Array> {
  const h = parts.header;
  const srcW = h.width;
  const srcH = h.height;
  const dstW = size.width;
  const dstH = size.height;
  if (!(Number.isInteger(dstW) && Number.isInteger(dstH) && dstW >= 1 && dstH >= 1 && dstW <= srcW && dstH <= srcH)) {
    throw new Error(`a picture of ${srcW} by ${srcH} pixels cannot be reduced to the size ${dstW} by ${dstH}`);
  }
  const outType = outputType(h, parts.transparency);
  const channels = CHANNELS[outType]!;
  const outRow = 1 + dstW * channels;
  // Rows start with filter type 0, the zero the buffer is made with.
  const out = new Uint8Array(dstH * outRow);
  const add = averager(srcW, srcH, dstW, dstH, channels, outType === 4 || outType === 6, out);
  const write = sampleWriter(parts);

  if (h.interlace === 0) {
    // An 8-bit file that keeps its colour type is its own samples, after the filter byte.
    const direct = h.depth === 8 && outType === h.colourType;
    const samples = new Uint8Array(direct ? 0 : srcW * channels);
    await readScanlines(parts, checkpoint, (_pass, row, line) => {
      if (direct) add(line, 1, row);
      else {
        write(line, srcW, samples, 0, channels);
        add(samples, 0, row);
      }
    });
  } else {
    const rowBytes = srcW * channels;
    const full = new Uint8Array(srcH * rowBytes);
    await readScanlines(parts, checkpoint, (pass, row, line) => {
      write(line, pass.width, full, (pass.y0 + row * pass.dy) * rowBytes + pass.x0 * channels, pass.dx * channels);
    });
    for (let y = 0; y < srcH; y += 1) {
      checkpoint();
      add(full, y * rowBytes, y);
    }
  }

  checkpoint();
  // Compressed as png-convert.ts compresses a rewritten file: at its level, in slices of rows with a
  // checkpoint after each and a turn of the event loop when asked. Its slowest case (16 MB of rows with only
  // a few distinct values) is measured and bounded there, and the rows here are never more than convertPng
  // would write for the same file.
  const idat = await compress(out, outRow, checkpoint, pause);
  checkpoint();
  return pngFile(dstW, dstH, outType, idat);
}

/**
 * The averaging of `srcW` by `srcH` pixels of `channels` 8-bit samples (alpha last when `alpha`) into `out`,
 * rows of `dstW` pixels each after a filter byte. The function returned adds source row `y`, its samples
 * from `samples[at]` on, and writes each result row into `out` once its last source row has been added;
 * the rows must come in order.
 */
function averager(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  channels: number,
  alpha: boolean,
  out: Uint8Array,
): (samples: Uint8Array, at: number, y: number) => void {
  const area = srcW * srcH;
  const colours = alpha ? channels - 1 : channels;
  const outRow = 1 + dstW * channels;
  // For each source column: the first result column it overlaps (as an index of its first sum), how many
  // it overlaps (one or two, since dstW <= srcW), and the length shared with each.
  const first = new Int32Array(srcW);
  const count = new Uint8Array(srcW);
  const weights = new Float64Array(srcW * 2);
  for (let x = 0; x < srcW; x += 1) {
    const i0 = quotient(x * dstW, srcW);
    const i1 = quotient((x + 1) * dstW - 1, srcW);
    first[x] = i0 * channels;
    count[x] = i1 - i0 + 1;
    for (let i = i0; i <= i1; i += 1) weights[2 * x + i - i0] = Math.min((x + 1) * dstW, (i + 1) * srcW) - Math.max(x * dstW, i * srcW);
  }
  /** The sums of one source row by result column: premultiplied colours, then alpha. */
  const across = new Float64Array(dstW * channels);
  /** The sums of the result rows in progress: a source row overlaps at most two, j and j + 1, kept at j mod 2. */
  const rows = [new Float64Array(dstW * channels), new Float64Array(dstW * channels)];

  const finish = (j: number, sums: Float64Array): void => {
    const o = j * outRow + 1;
    if (!alpha) {
      for (let k = 0; k < sums.length; k += 1) out[o + k] = rounded(sums[k]!, area);
    } else {
      for (let k = 0; k < sums.length; k += channels) {
        const sa = sums[k + colours]!;
        out[o + k + colours] = rounded(sa, area);
        // A pixel with no alpha at all keeps colour 0, the zero the buffer is made with.
        if (sa > 0) for (let c = 0; c < colours; c += 1) out[o + k + c] = rounded(sums[k + c]!, sa);
      }
    }
    sums.fill(0);
  };

  return (samples, at, y) => {
    across.fill(0);
    if (alpha) {
      for (let x = 0, p = at; x < srcW; x += 1, p += channels) {
        const a = samples[p + colours]!;
        // A fully transparent pixel adds nothing to any sum.
        if (a === 0) continue;
        const n = count[x]!;
        for (let k = 0, s = first[x]!; k < n; k += 1, s += channels) {
          const w = weights[2 * x + k]!;
          const wa = w * a;
          for (let c = 0; c < colours; c += 1) across[s + c] += wa * samples[p + c]!;
          across[s + colours] += wa;
        }
      }
    } else {
      for (let x = 0, p = at; x < srcW; x += 1, p += channels) {
        const n = count[x]!;
        for (let k = 0, s = first[x]!; k < n; k += 1, s += channels) {
          const w = weights[2 * x + k]!;
          for (let c = 0; c < channels; c += 1) across[s + c] += w * samples[p + c]!;
        }
      }
    }
    const j0 = quotient(y * dstH, srcH);
    const j1 = quotient((y + 1) * dstH - 1, srcH);
    for (let j = j0; j <= j1; j += 1) {
      const wy = Math.min((y + 1) * dstH, (j + 1) * srcH) - Math.max(y * dstH, j * srcH);
      const sums = rows[j & 1]!;
      for (let k = 0; k < across.length; k += 1) sums[k] += wy * across[k]!;
      if ((j + 1) * srcH <= (y + 1) * dstH) finish(j, sums);
    }
  };
}
