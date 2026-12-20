// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Inter with a character map of many records at one subtable, made at run time: a font for checking that the subtables
// of a character map are read only where the font library reads them, and counted each time it does.

import { glyphOf } from './font-build.ts';
import { tableOf, withTable } from './font-tables.ts';
import { loadFont } from './fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');

/**
 * Inter with a character map of the given records, after a first record (platform 3, encoding 1) at Inter's own subtable
 * of format 4 unless `preferred` is false: `others` records of platform 1, encoding 0 at one subtable of format 0 (each
 * byte its own glyph), or at a subtable of a format no reader knows (`damaged`).
 */
export function interWithCmap(others: number, { preferred = true, damaged = false } = {}): Uint8Array {
  const own = tableOf(INTER, 'cmap');
  // Inter's subtable for platform 3, encoding 1.
  const count = own.readUInt16BE(2);
  let format4: Buffer | undefined;
  for (let i = 0; i < count; i += 1) {
    const at = 4 + 8 * i;
    if (own.readUInt16BE(at) === 3 && own.readUInt16BE(at + 2) === 1) {
      const offset = own.readUInt32BE(at + 4);
      format4 = own.subarray(offset, offset + own.readUInt16BE(offset + 2));
    }
  }
  const byteMap = Buffer.alloc(262);
  byteMap.writeUInt16BE(0, 0);
  byteMap.writeUInt16BE(262, 2);
  for (let byte = 0; byte < 256; byte += 1) byteMap[6 + byte] = byte < 0x80 ? Math.min(255, glyphOf(INTER, Math.max(0x20, byte))) : 0;
  const unknown = Buffer.from([0, 99, 0, 8, 0, 0, 0, 0]);
  const other = damaged ? unknown : byteMap;
  const records = (preferred ? 1 : 0) + others;
  const head = 4 + 8 * records;
  const out = Buffer.alloc(head + (preferred ? format4!.length : 0) + other.length);
  out.writeUInt16BE(0, 0);
  out.writeUInt16BE(records, 2);
  let record = 4;
  if (preferred) {
    out.writeUInt16BE(3, record);
    out.writeUInt16BE(1, record + 2);
    out.writeUInt32BE(head, record + 4);
    record += 8;
    format4!.copy(out, head);
  }
  const otherAt = head + (preferred ? format4!.length : 0);
  for (let i = 0; i < others; i += 1, record += 8) {
    out.writeUInt16BE(1, record);
    out.writeUInt16BE(0, record + 2);
    out.writeUInt32BE(otherAt, record + 4);
  }
  other.copy(out, otherAt);
  return withTable(INTER, 'cmap', new Uint8Array(out));
}

/**
 * Inter with a character map of two records: a subtable of format 14 (platform 0, encoding 5) of one variation selector,
 * U+FE00, with one range of default glyphs (U+0041) and one glyph of its own (U+0042 to the glyph of "b"); then Inter's
 * own subtable of format 4 (platform 3, encoding 1).
 */
export function interWithVariations(): Uint8Array {
  const own = tableOf(INTER, 'cmap');
  let format4: Buffer | undefined;
  for (let i = 0; i < own.readUInt16BE(2); i += 1) {
    const at = 4 + 8 * i;
    if (own.readUInt16BE(at) === 3 && own.readUInt16BE(at + 2) === 1) {
      const offset = own.readUInt32BE(at + 4);
      format4 = own.subarray(offset, offset + own.readUInt16BE(offset + 2));
    }
  }
  // Format 14: its head (10 bytes), one record (11), the default ranges at 21 (8), the glyphs of its own at 29 (9).
  const variations = Buffer.alloc(38);
  variations.writeUInt16BE(14, 0);
  variations.writeUInt32BE(38, 2);
  variations.writeUInt32BE(1, 6);
  variations.writeUIntBE(0xfe00, 10, 3);
  variations.writeUInt32BE(21, 13);
  variations.writeUInt32BE(29, 17);
  variations.writeUInt32BE(1, 21);
  variations.writeUIntBE(0x41, 25, 3);
  variations[28] = 0;
  variations.writeUInt32BE(1, 29);
  variations.writeUIntBE(0x42, 33, 3);
  variations.writeUInt16BE(glyphOf(INTER, 0x62), 36);
  const head = 4 + 8 * 2;
  const out = Buffer.alloc(head + variations.length + format4!.length);
  out.writeUInt16BE(0, 0);
  out.writeUInt16BE(2, 2);
  out.writeUInt16BE(0, 4);
  out.writeUInt16BE(5, 6);
  out.writeUInt32BE(head, 8);
  out.writeUInt16BE(3, 12);
  out.writeUInt16BE(1, 14);
  out.writeUInt32BE(head + variations.length, 16);
  variations.copy(out, head);
  format4!.copy(out, head + variations.length);
  return withTable(INTER, 'cmap', new Uint8Array(out));
}
