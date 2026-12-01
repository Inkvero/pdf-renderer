// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { create } from 'qrcode/lib/core/qrcode.js';

/**
 * The dark modules of the QR code for `payload` as rectangles in module units, adjacent dark modules of a
 * row merged into one. `modules` is the side length including `quietZone` modules on every side, and the
 * rectangles sit inside that zone. Throws the library's error when the payload does not fit at `ecc`.
 * `checkpoint` is called for every row of modules, and may throw to stop.
 */
export function qrRects(
  payload: string,
  ecc: 'L' | 'M' | 'Q' | 'H',
  quietZone: number,
  checkpoint: () => void = () => {},
): { modules: number; rects: { x: number; y: number; w: number; h: number }[] } {
  const symbol = create(payload, { errorCorrectionLevel: ecc }).modules;
  const n = symbol.size;
  const rects: { x: number; y: number; w: number; h: number }[] = [];
  for (let row = 0; row < n; row += 1) {
    checkpoint();
    let col = 0;
    while (col < n) {
      if (!symbol.get(row, col)) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < n && symbol.get(row, col)) col += 1;
      rects.push({ x: quietZone + start, y: quietZone + row, w: col - start, h: 1 });
    }
  }
  return { modules: n + 2 * quietZone, rects };
}
