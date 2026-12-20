// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// An OpenType font with CFF outlines, made at run time: two glyphs (.notdef and one drawn with a given number of
// lines), and a character map of format 13 that maps every code point of the given ranges to the drawn glyph, as a
// font for a large script may map many characters to one shape; or many drawn glyphs, each mapped from a code point of
// its own.

const u16 = (value: number): Buffer => {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value & 0xffff);
  return out;
};
const u32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0);
  return out;
};

/** A CFF INDEX of `items`, with 4-byte offsets. */
const cffIndex = (items: readonly Buffer[]): Buffer => {
  if (items.length === 0) return u16(0);
  const offsets = [1];
  for (const item of items) offsets.push(offsets.at(-1)! + item.length);
  return Buffer.concat([u16(items.length), Buffer.from([4]), ...offsets.map(u32), ...items]);
};

/** A CFF DICT integer of 5 bytes, so that offsets can be set after their size is known. */
const int5 = (value: number): Buffer => Buffer.concat([Buffer.from([29]), u32(value)]);
/** A small CFF number of one byte (-107 to 107). */
const small = (value: number): number => value + 139;

/** A glyph program: a move, then `lines` lines in groups of 24, then its end. */
const drawn = (lines: number): Buffer => {
  const code: number[] = [small(0), small(0), 21];
  for (let left = lines; left > 0; left -= 24) {
    const pairs = Math.min(24, left);
    for (let i = 0; i < pairs; i += 1) code.push(small(i % 2 === 0 ? 10 : -10), small(1));
    code.push(5);
  }
  code.push(14);
  return Buffer.from(code);
};

/** How the glyphs of a CFF table are named and encoded: by a charset of ranges of one glyph each (else a list), and with an encoding of its own (else the standard one). */
export interface CffShape {
  ranges?: boolean;
  encoded?: boolean;
}

const cffTable = (lines: number, glyphs = 1, shape: CffShape = {}): Buffer => {
  const header = Buffer.from([1, 0, 4, 4]);
  const names = cffIndex([Buffer.from('Generated', 'latin1')]);
  const strings = cffIndex([]);
  const globals = cffIndex([]);
  const charStrings = cffIndex([Buffer.from([14]), ...Array.from({ length: glyphs }, () => drawn(lines))]);
  // Format 0: the SID of each glyph after .notdef. Format 1: a range a glyph, each its first SID and no more.
  const charset = shape.ranges
    ? Buffer.concat([Buffer.from([1]), ...Array.from({ length: glyphs }, () => Buffer.concat([u16(34), Buffer.from([0])]))])
    : Buffer.concat([Buffer.from([0]), ...Array.from({ length: glyphs }, () => u16(34))]);
  // Format 0: a code for each of the first glyphs after .notdef.
  const codes = Math.min(glyphs, 255);
  const encoding = shape.encoded ? Buffer.from([0, codes, ...Array.from({ length: codes }, (_, i) => i + 1)]) : Buffer.alloc(0);
  const privateDict = Buffer.from([small(0), 20]); // defaultWidthX 0
  const topOf = (charsetAt: number, charStringsAt: number, privateAt: number, encodingAt: number): Buffer =>
    Buffer.concat([
      int5(charsetAt),
      Buffer.from([15]),
      ...(shape.encoded ? [int5(encodingAt), Buffer.from([16])] : []),
      int5(charStringsAt),
      Buffer.from([17]),
      int5(privateDict.length),
      int5(privateAt),
      Buffer.from([18]),
    ]);
  const topSize = cffIndex([topOf(0, 0, 0, 0)]).length;
  const charsetAt = header.length + names.length + topSize + strings.length + globals.length;
  const encodingAt = charsetAt + charset.length;
  const charStringsAt = encodingAt + encoding.length;
  const privateAt = charStringsAt + charStrings.length;
  const top = cffIndex([topOf(charsetAt, charStringsAt, privateAt, encodingAt)]);
  return Buffer.concat([header, names, top, strings, globals, charset, encoding, charStrings, privateDict]);
};

/** A CFF number of three bytes (-32,768 to 32,767). */
const int3 = (value: number): number[] => [28, (value >> 8) & 0xff, value & 0xff];
/** The bias of a subroutine index of `count` subroutines: a call names its subroutine less the bias. */
const biasOf = (count: number): number => (count < 1240 ? 107 : count < 33900 ? 1131 : 32768);

/**
 * A CFF table of `glyphs` drawn glyphs, each a move and then a call of each of `globals` global subroutines; global
 * subroutine `g` calls the local subroutines `from + (g * locals + s) * apart` for `s` from 0 to `locals - 1`, each of
 * which only returns.
 */
const cffTableWithSubroutines = (glyphs: number, globals: number, locals: number, from = 0, apart = 1): Buffer => {
  const header = Buffer.from([1, 0, 4, 4]);
  const names = cffIndex([Buffer.from('Generated', 'latin1')]);
  const strings = cffIndex([]);
  const all = from + (globals * locals - 1) * apart + 1;
  const globalIndex = cffIndex(
    Array.from({ length: globals }, (_, g) => {
      const code: number[] = [];
      for (let s = 0; s < locals; s += 1) code.push(...int3(from + (g * locals + s) * apart - biasOf(all)), 10);
      code.push(11);
      return Buffer.from(code);
    }),
  );
  const program = (): Buffer => {
    const code: number[] = [small(0), small(0), 21];
    for (let g = 0; g < globals; g += 1) code.push(...int3(g - biasOf(globals)), 29);
    code.push(14);
    return Buffer.from(code);
  };
  const charStrings = cffIndex([Buffer.from([14]), ...Array.from({ length: glyphs }, program)]);
  const charset = Buffer.concat([Buffer.from([0]), ...Array.from({ length: glyphs }, () => u16(34))]);
  const localIndex = cffIndex(Array.from({ length: all }, () => Buffer.from([11])));
  // defaultWidthX 0, then the local subroutines, right after the private dict (an offset from its start).
  const privateSize = 2 + 5 + 1;
  const privateDict = Buffer.concat([Buffer.from([small(0), 20]), int5(privateSize), Buffer.from([19])]);
  const topOf = (charsetAt: number, charStringsAt: number, privateAt: number): Buffer =>
    Buffer.concat([int5(charsetAt), Buffer.from([15]), int5(charStringsAt), Buffer.from([17]), int5(privateDict.length), int5(privateAt), Buffer.from([18])]);
  const topSize = cffIndex([topOf(0, 0, 0)]).length;
  const charsetAt = header.length + names.length + topSize + strings.length + globalIndex.length;
  const charStringsAt = charsetAt + charset.length;
  const privateAt = charStringsAt + charStrings.length;
  const top = cffIndex([topOf(charsetAt, charStringsAt, privateAt)]);
  return Buffer.concat([header, names, top, strings, globalIndex, charset, charStrings, privateDict, localIndex]);
};

const cmapTable = (ranges: readonly (readonly [number, number])[]): Buffer => {
  const groups = ranges.map(([first, last]) => Buffer.concat([u32(first), u32(last), u32(1)]));
  const sub = Buffer.concat([u16(13), u16(0), u32(16 + 12 * ranges.length), u32(0), u32(ranges.length), ...groups]);
  return Buffer.concat([u16(0), u16(1), u16(3), u16(10), u32(12), sub]);
};

/** A character map of format 12 that maps `count` code points from `first` on to glyphs 1 to `count`. */
const cmapOneToOne = (first: number, count: number): Buffer => {
  const sub = Buffer.concat([u16(12), u16(0), u32(16 + 12), u32(0), u32(1), u32(first), u32(first + count - 1), u32(1)]);
  return Buffer.concat([u16(0), u16(1), u16(3), u16(10), u32(12), sub]);
};

const nameTable = (family: string): Buffer => {
  const records: [number, string][] = [
    [1, family],
    [2, 'Regular'],
    [4, `${family} Regular`],
    [6, `${family.replaceAll(' ', '')}-Regular`],
  ];
  const strings = records.map(([, text]) => Buffer.from(text, 'utf16le').swap16());
  let at = 0;
  const entries = records.map(([id], i) => {
    const entry = Buffer.concat([u16(3), u16(1), u16(0x409), u16(id), u16(strings[i]!.length), u16(at)]);
    at += strings[i]!.length;
    return entry;
  });
  return Buffer.concat([u16(0), u16(records.length), u16(6 + 12 * records.length), ...entries, ...strings]);
};

const headTable = (): Buffer => {
  const out = Buffer.alloc(54);
  out.writeUInt32BE(0x00010000, 0);
  out.writeUInt32BE(0x00010000, 4);
  out.writeUInt32BE(0x5f0f3cf5, 12);
  out.writeUInt16BE(1000, 18);
  out.writeInt16BE(0, 36);
  out.writeInt16BE(-200, 38);
  out.writeInt16BE(1000, 40);
  out.writeInt16BE(800, 42);
  out.writeInt16BE(2, 48);
  return out;
};

const hheaTable = (): Buffer => {
  const out = Buffer.alloc(36);
  out.writeUInt32BE(0x00010000, 0);
  out.writeInt16BE(800, 4);
  out.writeInt16BE(-200, 6);
  out.writeUInt16BE(600, 10);
  out.writeInt16BE(1, 18);
  out.writeUInt16BE(2, 34);
  return out;
};

const os2Table = (): Buffer => {
  const out = Buffer.alloc(96);
  out.writeUInt16BE(4, 0);
  out.writeInt16BE(600, 2);
  out.writeUInt16BE(400, 4);
  out.writeUInt16BE(5, 6);
  out.writeInt16BE(800, 68);
  out.writeInt16BE(-200, 70);
  out.writeUInt16BE(800, 74);
  out.writeUInt16BE(200, 76);
  out.writeInt16BE(500, 86);
  out.writeInt16BE(700, 88);
  return out;
};

const postTable = (): Buffer => {
  const out = Buffer.alloc(32);
  out.writeUInt32BE(0x00030000, 0);
  return out;
};

/** The font file: tables in the order of their tags, each at a 4-byte boundary. */
const assemble = (tables: Record<string, Buffer>): Uint8Array => {
  const tags = Object.keys(tables).sort();
  const head = Buffer.alloc(12 + 16 * tags.length);
  head.writeUInt32BE(0x4f54544f, 0); // 'OTTO'
  head.writeUInt16BE(tags.length, 4);
  const parts = [head];
  let at = head.length;
  tags.forEach((tag, i) => {
    const data = tables[tag]!;
    const entry = 12 + 16 * i;
    head.write(tag, entry, 'latin1');
    head.writeUInt32BE(at, entry + 8);
    head.writeUInt32BE(data.length, entry + 12);
    const padded = Buffer.alloc((data.length + 3) & ~3);
    data.copy(padded);
    parts.push(padded);
    at += padded.length;
  });
  return new Uint8Array(Buffer.concat(parts));
};

/**
 * A CFF font named `family` whose one drawn glyph has a move and `lines` lines (so `lines + 2` path commands), mapped
 * from every code point of `ranges` (first and last, both included) by a character map of format 13.
 */
export const manyToOneFont = (family: string, ranges: readonly (readonly [number, number])[], lines: number): Uint8Array =>
  assemble({
    'CFF ': cffTable(lines),
    'OS/2': os2Table(),
    cmap: cmapTable(ranges),
    head: headTable(),
    hhea: hheaTable(),
    hmtx: Buffer.concat([u16(500), u16(0), u16(600), u16(0)]),
    maxp: Buffer.concat([u32(0x00005000), u16(2)]),
    name: nameTable(family),
    post: postTable(),
  });

/**
 * A CFF font named `family` with `glyphs` drawn glyphs, each a move and `lines` lines (so `lines + 2` path commands),
 * mapped one to one from the code points `first` to `first + glyphs - 1` by a character map of format 12: the shape of a
 * font for a large script. `shape` names and encodes its glyphs otherwise (`CffShape`).
 */
export const manyGlyphsFont = (family: string, first: number, glyphs: number, lines: number, shape: CffShape = {}): Uint8Array =>
  assemble({
    'CFF ': cffTable(lines, glyphs, shape),
    'OS/2': os2Table(),
    cmap: cmapOneToOne(first, glyphs),
    head: headTable(),
    hhea: hheaTable(),
    // Two advances, then the left side bearing of each glyph after them.
    hmtx: Buffer.concat([u16(500), u16(0), u16(600), u16(0), Buffer.alloc(2 * (glyphs - 1))]),
    maxp: Buffer.concat([u32(0x00005000), u16(glyphs + 1)]),
    name: nameTable(family),
    post: postTable(),
  });

/**
 * A CFF font named `family` with `glyphs` drawn glyphs whose programs call `globals` global subroutines and, through
 * each, `locals` local ones, mapped one to one from the code points `first` to `first + glyphs - 1`: a font for checking
 * that what a glyph object keeps of the subroutines its program called is counted. The local subroutines called are
 * those from number `from` on, `apart` numbers apart; the ones between are in the font and not called.
 */
export const subroutinesFont = (family: string, first: number, glyphs: number, globals: number, locals: number, from = 0, apart = 1): Uint8Array =>
  assemble({
    'CFF ': cffTableWithSubroutines(glyphs, globals, locals, from, apart),
    'OS/2': os2Table(),
    cmap: cmapOneToOne(first, glyphs),
    head: headTable(),
    hhea: hheaTable(),
    hmtx: Buffer.concat([u16(500), u16(0), u16(600), u16(0), Buffer.alloc(2 * (glyphs - 1))]),
    maxp: Buffer.concat([u32(0x00005000), u16(glyphs + 1)]),
    name: nameTable(family),
    post: postTable(),
  });
