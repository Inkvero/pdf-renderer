// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fonts built at run time from the fonts in `test/fonts`, for the tests of the limits a font is read and laid out
// within: glyphs rewritten in place, tables replaced or added, and layout tables of a chosen size.

import { deflateSync } from 'node:zlib';
import { tableOf, withTable } from './font-tables.ts';

/** The font with each table of `tables` holding its bytes, in place of its own table of that name or as a new one. */
export const withTables = (font: Uint8Array, tables: Readonly<Record<string, Uint8Array>>): Uint8Array =>
  Object.entries(tables).reduce((built, [tag, bytes]) => withTable(built, tag, bytes), font);

/** The offsets of the glyphs in the font's `glyf` table, from its `loca` table: one more than it has glyphs. */
export const glyphOffsets = (font: Uint8Array): number[] => {
  const long = tableOf(font, 'head').readInt16BE(50) === 1;
  const loca = tableOf(font, 'loca');
  const offsets: number[] = [];
  for (let at = 0; at < loca.length; at += long ? 4 : 2) offsets.push(long ? loca.readUInt32BE(at) : 2 * loca.readUInt16BE(at));
  return offsets;
};

/** The number of glyphs the font says it has (`maxp`). */
export const glyphCount = (font: Uint8Array): number => tableOf(font, 'maxp').readUInt16BE(4);

/**
 * The font with glyph `glyph` rewritten in place as a glyph put together from one part, glyph `part`, at no offset.
 * The glyph keeps its place and length in `glyf`, so nothing else of the font moves; it must be at least 16 bytes.
 */
export const withComposite = (font: Uint8Array, glyph: number, part: number): Uint8Array => {
  const offsets = glyphOffsets(font);
  const start = offsets[glyph]!;
  if (offsets[glyph + 1]! - start < 16) throw new Error(`glyph ${glyph} is too short to rewrite`);
  const glyf = tableOf(font, 'glyf');
  glyf.writeInt16BE(-1, start);
  // Flags: arguments are bytes, nothing more follows.
  glyf.writeUInt16BE(0, start + 10);
  glyf.writeUInt16BE(part, start + 12);
  glyf.writeInt8(0, start + 14);
  glyf.writeInt8(0, start + 15);
  return withTable(font, 'glyf', glyf);
};

/** The font with glyph `glyph` made of a part that is not in the font, a glyph the font check refuses. */
export const withMissingPart = (font: Uint8Array, glyph: number): Uint8Array => withComposite(font, glyph, 0xffff);

/** The glyphs of the font that are at least 16 bytes long, the ones `withComposite` can rewrite. */
export const rewritableGlyphs = (font: Uint8Array): number[] => {
  const offsets = glyphOffsets(font);
  const found: number[] = [];
  for (let glyph = 0; glyph + 1 < offsets.length; glyph += 1) if (offsets[glyph + 1]! - offsets[glyph]! >= 16) found.push(glyph);
  return found;
};

/** The glyph id format 4 of the font's `cmap` gives `codePoint`, or 0. */
export const glyphOf = (font: Uint8Array, codePoint: number): number => {
  const cmap = tableOf(font, 'cmap');
  for (let i = 0; i < cmap.readUInt16BE(2); i += 1) {
    const record = 4 + 8 * i;
    const sub = cmap.readUInt32BE(record + 4);
    if (cmap.readUInt16BE(sub) !== 4) continue;
    const segments = cmap.readUInt16BE(sub + 6) / 2;
    const ends = sub + 14;
    const starts = ends + 2 * segments + 2;
    const deltas = starts + 2 * segments;
    const ranges = deltas + 2 * segments;
    for (let s = 0; s < segments; s += 1) {
      if (codePoint > cmap.readUInt16BE(ends + 2 * s) || codePoint < cmap.readUInt16BE(starts + 2 * s)) continue;
      const delta = cmap.readInt16BE(deltas + 2 * s);
      const range = cmap.readUInt16BE(ranges + 2 * s);
      if (range === 0) return (codePoint + delta) & 0xffff;
      const at = ranges + 2 * s + range + 2 * (codePoint - cmap.readUInt16BE(starts + 2 * s));
      const id = cmap.readUInt16BE(at);
      return id === 0 ? 0 : (id + delta) & 0xffff;
    }
  }
  return 0;
};

/** A table of `length` zero bytes, for a table whose presence alone is what a test looks at. */
export const zeros = (length: number): Uint8Array => new Uint8Array(length);

/**
 * The font as a WOFF file: each table deflated where that makes it smaller, else stored as it is, in the order of the
 * font's directory.
 */
export const woff = (font: Uint8Array): Uint8Array => {
  const source = Buffer.from(font);
  const count = source.readUInt16BE(4);
  const tables: { tag: string; checksum: number; plain: Buffer; packed: Buffer }[] = [];
  let sfntSize = 12 + 16 * count;
  for (let i = 0; i < count; i += 1) {
    const entry = 12 + 16 * i;
    const offset = source.readUInt32BE(entry + 8);
    const plain = source.subarray(offset, offset + source.readUInt32BE(entry + 12));
    const deflated = deflateSync(plain);
    tables.push({ tag: source.toString('latin1', entry, entry + 4), checksum: source.readUInt32BE(entry + 4), plain, packed: deflated.length < plain.length ? deflated : plain });
    sfntSize += (plain.length + 3) & ~3;
  }
  const head = Buffer.alloc(44 + 20 * count);
  head.write('wOFF', 0, 'latin1');
  source.copy(head, 4, 0, 4);
  head.writeUInt16BE(count, 12);
  head.writeUInt32BE(sfntSize, 16);
  head.writeUInt16BE(1, 20);
  const parts: Buffer[] = [head];
  let at = head.length;
  tables.forEach(({ tag, checksum, plain, packed }, i) => {
    const entry = 44 + 20 * i;
    head.write(tag, entry, 'latin1');
    head.writeUInt32BE(at, entry + 4);
    head.writeUInt32BE(packed.length, entry + 8);
    head.writeUInt32BE(plain.length, entry + 12);
    head.writeUInt32BE(checksum, entry + 16);
    const padded = Buffer.alloc((packed.length + 3) & ~3);
    packed.copy(padded);
    parts.push(padded);
    at += padded.length;
  });
  head.writeUInt32BE(at, 8);
  return new Uint8Array(Buffer.concat(parts));
};

/** The font with its `name` table followed by `extra` bytes, each `fill`, that nothing reads: a larger file. */
export const withLargerName = (font: Uint8Array, extra: number, fill: number): Uint8Array =>
  withTable(font, 'name', Buffer.concat([tableOf(font, 'name'), Buffer.alloc(extra, fill)]));
