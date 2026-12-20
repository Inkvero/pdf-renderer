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
