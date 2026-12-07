// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What a PNG should look like once it is embedded, according to an independent decoder (pngjs): 8-bit RGBA,
// 16-bit samples reduced by round(v / 257), low-bit greyscale stretched to 0..255, the colour key and the
// palette transparency turned into alpha.

import { PNG } from 'pngjs';

export interface Pixels {
  width: number;
  height: number;
  /** 8-bit RGBA, row by row. */
  rgba: Uint8Array;
}

/** The pixels of a PNG file as pngjs decodes them. */
export function expectedPixels(file: Uint8Array): Pixels {
  const { width, height, data } = PNG.sync.read(Buffer.from(file.buffer, file.byteOffset, file.byteLength));
  return { width, height, rgba: new Uint8Array(data) };
}

/**
 * The first pixel where two decodes differ, as a message, or `undefined` when they agree. The colour of a
 * fully transparent pixel is not compared: it is never seen, and pngjs sets it to black for a colour key.
 */
export function pixelDifference(actual: Pixels, expected: Pixels): string | undefined {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return `size ${actual.width}x${actual.height}, expected ${expected.width}x${expected.height}`;
  }
  for (let i = 0; i < expected.rgba.length; i += 4) {
    const a = actual.rgba.subarray(i, i + 4);
    const e = expected.rgba.subarray(i, i + 4);
    const same = a[3] === e[3] && (e[3] === 0 || (a[0] === e[0] && a[1] === e[1] && a[2] === e[2]));
    if (!same) {
      const at = i / 4;
      return `pixel (${at % expected.width}, ${Math.floor(at / expected.width)}) is ${[...a].join(',')}, expected ${[...e].join(',')}`;
    }
  }
  return undefined;
}
