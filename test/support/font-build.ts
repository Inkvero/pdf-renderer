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
 * The font with empty glyphs added after its own up to `total`, `count` of them a square: the first right after its own
 * glyphs, the others each `spacing` ids after the one before. Gives the font and the ids of the squares.
 */
export const withSpacedGlyphs = (font: Uint8Array, spacing: number, count: number, total: number): { font: Uint8Array; ids: number[] } => {
  const own = glyphCount(font);
  const ids = Array.from({ length: count }, (_, k) => own + k * spacing);
  if (ids.at(-1)! >= total || total > 65_535) throw new Error('the glyphs do not fit');
  const squares = new Set(ids);
  // A square of one contour of four points, all on the curve, 500 units wide.
  const square = Buffer.alloc(36);
  square.writeInt16BE(1, 0);
  square.writeInt16BE(500, 6);
  square.writeInt16BE(500, 8);
  square.writeUInt16BE(3, 10);
  for (let i = 0; i < 4; i += 1) square[14 + i] = 1;
  [0, 500, 0, -500].forEach((x, i) => square.writeInt16BE(x, 18 + 2 * i));
  [0, 0, 500, 0].forEach((y, i) => square.writeInt16BE(y, 26 + 2 * i));
  const offsets = glyphOffsets(font);
  const parts: Buffer[] = [tableOf(font, 'glyf')];
  const loca = Buffer.alloc(4 * (total + 1));
  let end = offsets[own]!;
  for (let glyph = 0; glyph < own; glyph += 1) loca.writeUInt32BE(offsets[glyph]!, 4 * glyph);
  for (let glyph = own; glyph < total; glyph += 1) {
    loca.writeUInt32BE(end, 4 * glyph);
    if (squares.has(glyph)) {
      parts.push(square);
      end += square.length;
    }
  }
  loca.writeUInt32BE(end, 4 * total);
  const head = tableOf(font, 'head');
  head.writeInt16BE(1, 50);
  head.writeUInt32BE(0, 8);
  const maxp = tableOf(font, 'maxp');
  maxp.writeUInt16BE(total, 4);
  const hmtx = Buffer.concat([tableOf(font, 'hmtx'), Buffer.alloc(2 * (total - own))]);
  return { font: withTables(font, { head, maxp, hmtx, loca, glyf: Buffer.concat(parts) }), ids };
};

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

/** A lookup of a GSUB table built by `gsubTable`, on one glyph. */
export type GsubLookup =
  /** Single substitution: `glyph` becomes `to`; its coverage lists `ahead` other entries before `glyph` (none by default). */
  | { single: { glyph: number; to: number; ahead?: number } }
  /** Multiple substitution: `glyph` becomes the glyphs `into`. */
  | { multiple: { glyph: number; into: readonly number[] } }
  /** Chaining context (format 3): at `glyph`, with nothing before or after it, apply lookup `call` to it. */
  | { chain: { glyph: number; call: number } }
  /**
   * Ligature substitution: at `glyph`, `count` ligatures, each of `glyph` followed by `components`, made into `glyph`;
   * with `ignoreMarks`, the lookup ignores marks.
   */
  | { ligatures: { glyph: number; count: number; components: readonly number[]; ignoreMarks?: boolean } }
  /**
   * Reverse chaining single substitution: `glyph` becomes `to` where `backtrack` glyphs before it are each `glyph`; every
   * coverage is one, written once after the subtable.
   */
  | { reverse: { glyph: number; to: number; backtrack: number } };

/** Big-endian bytes, with offsets written once their target is known. */
class Bytes {
  readonly out: number[] = [];
  get at(): number {
    return this.out.length;
  }
  u16(...values: number[]): void {
    for (const value of values) this.out.push((value >> 8) & 0xff, value & 0xff);
  }
  tag(value: string): void {
    for (let i = 0; i < 4; i += 1) this.out.push(value.charCodeAt(i));
  }
  /** Two bytes for an offset from `from`, written by the function returned, at the place it is called. */
  later(from: number): () => void {
    const place = this.at;
    this.u16(0);
    return () => {
      const value = this.at - from;
      this.out[place] = (value >> 8) & 0xff;
      this.out[place + 1] = value & 0xff;
    };
  }
}

/** A coverage of format 1 of one glyph, after `ahead` entries of glyph 0. */
const coverageOf = (w: Bytes, glyph: number, ahead = 0): void => {
  w.u16(1, ahead + 1);
  for (let i = 0; i < ahead; i += 1) w.u16(0);
  w.u16(glyph);
};

/**
 * A GSUB table with the scripts `DFLT` and `latn`, whose default language systems have one feature, `feature`, applying
 * lookup 0; the other lookups are applied only where a chaining context calls them.
 */
export const gsubTable = (lookups: readonly GsubLookup[], feature = 'ccmp'): Uint8Array => {
  const w = new Bytes();
  w.u16(1, 0);
  const scriptList = w.later(0);
  const featureList = w.later(0);
  const lookupList = w.later(0);
  scriptList();
  const scripts = w.at;
  w.u16(2);
  const records = ['DFLT', 'latn'].map((tag) => {
    w.tag(tag);
    return w.later(scripts);
  });
  for (const record of records) {
    record();
    const script = w.at;
    const langSys = w.later(script);
    w.u16(0);
    langSys();
    w.u16(0, 0xffff, 1, 0);
  }
  featureList();
  const features = w.at;
  w.u16(1);
  w.tag(feature);
  const featureTable = w.later(features);
  featureTable();
  w.u16(0, 1, 0);
  lookupList();
  const list = w.at;
  w.u16(lookups.length);
  const offsets = lookups.map(() => w.later(list));
  lookups.forEach((lookup, i) => {
    offsets[i]!();
    const start = w.at;
    const type = 'single' in lookup ? 1 : 'multiple' in lookup ? 2 : 'ligatures' in lookup ? 4 : 'reverse' in lookup ? 8 : 6;
    w.u16(type, 'ligatures' in lookup && lookup.ligatures.ignoreMarks ? 0x0008 : 0, 1);
    const subtable = w.later(start);
    subtable();
    const at = w.at;
    if ('single' in lookup && lookup.single.ahead !== undefined) {
      // Format 1, a change of the glyph number: the coverage comes right after it.
      w.u16(1);
      const coverage = w.later(at);
      w.u16((lookup.single.to - lookup.single.glyph) & 0xffff);
      coverage();
      coverageOf(w, lookup.single.glyph, lookup.single.ahead);
    } else if ('single' in lookup) {
      w.u16(2);
      const coverage = w.later(at);
      w.u16(1, lookup.single.to);
      coverage();
      coverageOf(w, lookup.single.glyph);
    } else if ('ligatures' in lookup) {
      const { glyph, count, components } = lookup.ligatures;
      w.u16(1);
      const coverage = w.later(at);
      w.u16(1);
      const set = w.later(at);
      coverage();
      coverageOf(w, glyph);
      set();
      // Every entry of the set is the same ligature, written once after them.
      const offset = 2 + 2 * count;
      w.u16(count);
      for (let i = 0; i < count; i += 1) w.u16(offset);
      w.u16(glyph, components.length + 1, ...components);
    } else if ('reverse' in lookup) {
      const { glyph, to, backtrack } = lookup.reverse;
      // The coverage follows the offsets, so every offset to it must fit in 16 bits.
      const offset = 12 + 2 * backtrack;
      if (offset > 0xffff) throw new RangeError('backtrack too long for one shared coverage');
      w.u16(1, offset, backtrack);
      for (let i = 0; i < backtrack; i += 1) w.u16(offset);
      w.u16(0, 1, to);
      coverageOf(w, glyph);
    } else if ('multiple' in lookup) {
      w.u16(1);
      const coverage = w.later(at);
      w.u16(1);
      const sequence = w.later(at);
      coverage();
      coverageOf(w, lookup.multiple.glyph);
      sequence();
      w.u16(lookup.multiple.into.length, ...lookup.multiple.into);
    } else {
      w.u16(3, 0, 1);
      const coverage = w.later(at);
      w.u16(0, 1, 0, lookup.chain.call);
      coverage();
      coverageOf(w, lookup.chain.glyph);
    }
  });
  return new Uint8Array(w.out);
};

/**
 * A GPOS table for the tests of the bound on the reads of a table: at most 8 times its length, and 4,096.
 */
export const gposOfManyReads = (scale: number, size: number): Uint8Array => {
  const scriptLength = 4 + 6 * scale;
  const shared = Buffer.alloc(6 + 2 * size);
  shared.writeUInt16BE(0xffff, 2);
  shared.writeUInt16BE(size, 4);
  const script = Buffer.alloc(scriptLength);
  script.writeUInt16BE(scale, 2);
  for (let i = 0; i < scale; i += 1) {
    script.write(`L${String(i % 1000).padStart(3, '0')}`, 4 + 6 * i, 'latin1');
    script.writeUInt16BE(scriptLength, 8 + 6 * i);
  }
  // The header and the lists.
  const head = Buffer.alloc(22);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt16BE(14, 4);
  head.writeUInt16BE(10, 6);
  head.writeUInt16BE(12, 8);
  head.writeUInt16BE(1, 14);
  head.write('latn', 16, 'latin1');
  head.writeUInt16BE(8, 20);
  return new Uint8Array(Buffer.concat([head, script, shared]));
};
