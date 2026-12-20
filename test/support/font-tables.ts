// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fonts made at run time from the fonts in `test/fonts` with one table replaced or added, for the tests of what a
// font's layout tables decide.

/** The font with table `tag` holding `bytes`, in place of its own table of that name or as a new one. */
export const withTable = (font: Uint8Array, tag: string, bytes: Uint8Array): Uint8Array => {
  const source = Buffer.from(font);
  const tables: { tag: string; data: Buffer }[] = [];
  for (let i = 0; i < source.readUInt16BE(4); i += 1) {
    const entry = 12 + 16 * i;
    const offset = source.readUInt32BE(entry + 8);
    const name = source.toString('latin1', entry, entry + 4);
    if (name !== tag) tables.push({ tag: name, data: source.subarray(offset, offset + source.readUInt32BE(entry + 12)) });
  }
  tables.push({ tag, data: Buffer.from(bytes) });
  tables.sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const head = Buffer.alloc(12 + 16 * tables.length);
  source.copy(head, 0, 0, 4);
  head.writeUInt16BE(tables.length, 4);
  const parts = [head];
  let at = head.length;
  tables.forEach(({ tag: name, data }, i) => {
    const entry = 12 + 16 * i;
    head.write(name, entry, 'latin1');
    head.writeUInt32BE(at, entry + 8);
    head.writeUInt32BE(data.length, entry + 12);
    const padded = Buffer.alloc((data.length + 3) & ~3);
    data.copy(padded);
    parts.push(padded);
    at += padded.length;
  });
  return new Uint8Array(Buffer.concat(parts));
};

/** The bytes of table `tag` of the font. */
export const tableOf = (font: Uint8Array, tag: string): Buffer => {
  const source = Buffer.from(font);
  for (let entry = 12; entry < 12 + 16 * source.readUInt16BE(4); entry += 16) {
    if (source.toString('latin1', entry, entry + 4) !== tag) continue;
    const offset = source.readUInt32BE(entry + 8);
    return Buffer.from(source.subarray(offset, offset + source.readUInt32BE(entry + 12)));
  }
  throw new Error(`the font has no ${tag} table`);
};

/** The font with feature `tag` of its GSUB table under another name (`qqqq`), so that no entry of that tag acts in it. */
export const withoutFeature = (font: Uint8Array, tag: string): Uint8Array => {
  const table = tableOf(font, 'GSUB');
  const list = table.readUInt16BE(6);
  for (let i = 0; i < table.readUInt16BE(list); i += 1) {
    const record = list + 2 + 6 * i;
    if (table.toString('latin1', record, record + 4) === tag) table.write('qqqq', record, 'latin1');
  }
  return withTable(font, 'GSUB', table);
};

/**
 * The font with the script records of its GSUB and GPOS tables (those of `tables` it has) whose tags `names` has under
 * the names it gives them, so that the font lists those scripts under other tags.
 */
export const withScriptsRenamed = (font: Uint8Array, names: Readonly<Record<string, string>>, tables: readonly string[] = ['GSUB', 'GPOS']): Uint8Array => {
  const data = Buffer.from(font);
  for (let entry = 12; entry < 12 + 16 * data.readUInt16BE(4); entry += 16) {
    if (!tables.includes(data.toString('latin1', entry, entry + 4))) continue;
    const table = data.readUInt32BE(entry + 8);
    const list = table + data.readUInt16BE(table + 4);
    for (let i = 0; i < data.readUInt16BE(list); i += 1) {
      const record = list + 2 + 6 * i;
      const name = names[data.toString('latin1', record, record + 4)];
      if (name !== undefined) data.write(name, record, 'latin1');
    }
  }
  return new Uint8Array(data);
};

/**
 * The font with the script lists of its GSUB and GPOS tables (those of `tables` it has) absent (`'absent'`: the offset
 * to the list 0) or empty (`'empty'`: a list of no script).
 */
export const withScriptList = (font: Uint8Array, list: 'absent' | 'empty', tables: readonly string[] = ['GSUB', 'GPOS']): Uint8Array => {
  const data = Buffer.from(font);
  for (let entry = 12; entry < 12 + 16 * data.readUInt16BE(4); entry += 16) {
    if (!tables.includes(data.toString('latin1', entry, entry + 4))) continue;
    const table = data.readUInt32BE(entry + 8);
    if (list === 'absent') data.writeUInt16BE(0, table + 4);
    else data.writeUInt16BE(0, table + data.readUInt16BE(table + 4));
  }
  return new Uint8Array(data);
};

/** The font with its tables `tags` under other names (the first letter `z`), so that a reader finds none of them. */
export const withTablesRenamed = (font: Uint8Array, tags: readonly string[]): Uint8Array => {
  const data = Buffer.from(font);
  for (let entry = 12; entry < 12 + 16 * data.readUInt16BE(4); entry += 16) {
    if (tags.includes(data.toString('latin1', entry, entry + 4))) data.write('z', entry, 'latin1');
  }
  return new Uint8Array(data);
};

/**
 * An Apple `morx` table that draws glyph `to` for glyph `from` where one of `settings` (feature type and setting) is
 * asked for, and changes nothing otherwise.
 */
export const morxTable = (settings: readonly (readonly [number, number])[], from: number, to: number): Uint8Array => {
  const numbers: [value: number, bytes: number][] = [];
  const subtable = 12 + 2 + 4 + 2;
  // The version, an unused field and one chain: its default flags, length, number of features and of subtables.
  numbers.push([2, 2], [0, 2], [1, 4], [0, 4], [16 + 12 * settings.length + subtable, 4], [settings.length, 4], [1, 4]);
  // A setting asked for turns on flag 1, the flag of the subtable.
  for (const [type, setting] of settings) numbers.push([type, 2], [setting, 2], [1, 4], [0xffffffff, 4]);
  // The subtable: its length, coverage with type 4 (one glyph for one glyph), its flag, a look-up of format 8.
  numbers.push([subtable, 4], [4, 4], [1, 4], [8, 2], [from, 2], [1, 2], [to, 2]);
  const table = Buffer.alloc(numbers.reduce((sum, [, bytes]) => sum + bytes, 0));
  let at = 0;
  for (const [value, bytes] of numbers) at = table.writeUIntBE(value, at, bytes);
  return table;
};

/**
 * An Apple `morx` table with one rearrangement subtable, on by default, in which glyphs `edge` start and end a range
 * that is reordered by `verb` at each later `edge` glyph without moving on: a font for checking that every glyph a
 * reordering moves is counted.
 */
export const morxReordering = (edge: readonly number[], verb = 0xf): Uint8Array => {
  const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
  const u32 = (...values: number[]): number[] => values.flatMap((value) => [...u16(value >>> 16), ...u16(value & 0xffff)]);
  const low = Math.min(...edge);
  const high = Math.max(...edge);
  // A look-up of format 8 from the lowest edge glyph to the highest: class 4 for the edge glyphs, 1 (none) for others.
  const classes = [...u16(8, low, high - low + 1), ...u16(...Array.from({ length: high - low + 1 }, (_, i) => (edge.includes(low + i) ? 4 : 1)))];
  // Three states by five classes (end of text, none, deleted, end of line, edge), and four entries: advance; mark the
  // first and go to state 1; go to state 2; mark the last, reorder and stay.
  const states = u16(0, 0, 0, 0, 1, 0, 2, 0, 0, 2, 0, 2, 0, 0, 3);
  const entries = u16(0, 0, 1, 0x8000, 2, 0, 2, 0x2000 | 0x4000 | verb);
  const header = 16;
  const table = [...u32(5, header, header + classes.length, header + classes.length + states.length), ...classes, ...states, ...entries];
  const subtable = [...u32(12 + table.length, 0, 1), ...table];
  return new Uint8Array([...u16(2, 0), ...u32(1), ...u32(1, 16 + subtable.length, 0, 1), ...subtable]);
};

const u16s = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const u32s = (...values: number[]): number[] => values.flatMap((value) => [...u16s(value >>> 16), ...u16s(value & 0xffff)]);
/** A class look-up of format 8 over the glyphs `classes` names; others are of class 1 (none). */
const classesOf = (classes: ReadonlyMap<number, number>): number[] => {
  const low = Math.min(...classes.keys());
  const high = Math.max(...classes.keys());
  return [...u16s(8, low, high - low + 1), ...u16s(...Array.from({ length: high - low + 1 }, (_, i) => classes.get(low + i) ?? 1))];
};
/** A subtable of an Apple `morx` table, on by default: its type, its state table, and data after it at `tail(offset)`. */
const morxSubtable = (type: number, nClasses: number, classes: number[], states: number[], entries: number[], tail: { pointers: number; data: (at: number) => [number[], number[]] } = { pointers: 0, data: () => [[], []] }): number[] => {
  const header = 16 + 4 * tail.pointers;
  const end = header + classes.length + states.length + entries.length;
  const [pointers, data] = tail.data(end);
  const table = [...u32s(nClasses, header, header + classes.length, header + classes.length + states.length), ...pointers, ...classes, ...states, ...entries, ...data];
  return [...u32s(12 + table.length, type, 1), ...table];
};
const morxOf = (subtables: number[][]): Uint8Array => {
  const all = subtables.flat();
  return new Uint8Array([...u16s(2, 0), ...u32s(1), ...u32s(1, 16 + all.length, 0, subtables.length), ...all]);
};

/**
 * An Apple `morx` table of two subtables, on by default: an insertion of `count` glyphs `inserted` (by default `a`)
 * after each glyph `a`, then a rearrangement of the range from glyph `b` to glyph `z` by `verb`, without moving on: a
 * font for checking that the glyphs inserted into a run and then moved are counted.
 */
export const morxInsertingReordering = (a: number, b: number, z: number, count: number, verb = 3, inserted = a): Uint8Array => {
  const insertion = morxSubtable(5, 5, classesOf(new Map([[a, 4]])), u16s(0, 0, 0, 0, 1, 0, 0, 0, 0, 1), u16s(0, 0, 0xffff, 0xffff, 0, (count & 31) << 5, 0, 0xffff), {
    pointers: 1,
    data: (at) => [u32s(at), u16s(...Array.from({ length: 31 }, () => inserted))],
  });
  const reordering = morxSubtable(0, 5, classesOf(new Map([[b, 4], [z, 4]])), u16s(0, 0, 0, 0, 1, 0, 0, 0, 0, 2), u16s(0, 0, 1, 0x8000, 1, 0x2000 | 0x4000 | verb));
  return morxOf([insertion, reordering]);
};

/**
 * An Apple `morx` table of two subtables, on by default: the ligature subtable of `morxLigature`, then a contextual
 * subtable that sets glyph `a` to glyph `x`, and glyph `x` to itself, without moving on: a font for checking that the
 * characters of a glyph are counted each time a step sets it.
 */
export const morxLigatureThenContextual = (a: number, z: number, x: number, glyphs: number): Uint8Array => {
  const ligature = morxLigatureSubtable(a, z, glyphs);
  const low = Math.min(a, x);
  const high = Math.max(a, x);
  // A look-up of format 8 that gives `x` for `a` and for `x`.
  const lookup = u16s(8, low, high - low + 1, ...Array.from({ length: high - low + 1 }, (_, i) => (low + i === a || low + i === x ? x : 0)));
  // Entries (new state, flags, mark index, current index): nothing; change the current glyph by look-up 0 and stay.
  const contextual = morxSubtable(1, 5, classesOf(new Map([[a, 4], [x, 4]])), u16s(0, 0, 0, 0, 1, 0, 0, 0, 0, 1), u16s(0, 0, 0xffff, 0xffff, 0, 0x4000, 0xffff, 0), {
    pointers: 1,
    data: (at) => [u32s(at), [...u32s(4), ...lookup]],
  });
  return morxOf([ligature, contextual]);
};

/**
 * An Apple `morx` table, every subtable on by default: the ligature subtable of `morxLigature` with glyph `x` as the
 * ligature (each glyph `z` after a glyph `a` joined with the glyph before it); a contextual subtable that changes glyph
 * `x` to glyph `y`; `levels` insertion subtables, each putting `count` glyphs `y` after each glyph `y`; then `passes`
 * subtables that change glyph `y` to itself, one glyph for one glyph.
 */
export const morxSharedGlyph = (a: number, z: number, x: number, y: number, glyphs: number, levels: number, count: number, passes: number): Uint8Array => {
  const ligature = morxLigatureSubtable(a, z, glyphs, x);
  const low = Math.min(x, y);
  const high = Math.max(x, y);
  const lookup = u16s(8, low, high - low + 1, ...Array.from({ length: high - low + 1 }, (_, i) => (low + i === x ? y : 0)));
  // Entries (new state, flags, mark index, current index): nothing; change the current glyph by look-up 0.
  const contextual = morxSubtable(1, 5, classesOf(new Map([[x, 4]])), u16s(0, 0, 0, 0, 1, 0, 0, 0, 0, 1), u16s(0, 0, 0xffff, 0xffff, 0, 0, 0xffff, 0), {
    pointers: 1,
    data: (at) => [u32s(at), [...u32s(4), ...lookup]],
  });
  const insertion = morxSubtable(5, 5, classesOf(new Map([[y, 4]])), u16s(0, 0, 0, 0, 1, 0, 0, 0, 0, 1), u16s(0, 0, 0xffff, 0xffff, 0, (count & 31) << 5, 0, 0xffff), {
    pointers: 1,
    data: (at) => [u32s(at), u16s(...Array.from({ length: 31 }, () => y))],
  });
  // A subtable of type 4 with a look-up of format 8 from `y` to `y`.
  const same = [...u32s(12 + 8, 4, 1), ...u16s(8, y, 1, y)];
  return morxOf([ligature, contextual, ...Array.from({ length: levels }, () => insertion), ...Array.from({ length: passes }, () => same)]);
};

/**
 * An Apple `morx` table with one ligature subtable, on by default, that joins each glyph `z` after a glyph `a` with the
 * glyph before it into one glyph `a`; the font has `glyphs` glyphs: a font for checking that the characters a ligature
 * gathers are counted.
 */
export const morxLigature = (a: number, z: number, glyphs: number): Uint8Array => morxOf([morxLigatureSubtable(a, z, glyphs)]);

const morxLigatureSubtable = (a: number, z: number, glyphs: number, made = a): number[] => {
  // Six classes (end of text, none, deleted, end of line, a, z); state 1 is after an `a`. Entries: nothing; take the
  // glyph as a component; take it and join the last two.
  const ligature = morxSubtable(2, 6, classesOf(new Map([[a, 4], [z, 5]])), u16s(0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 2), u16s(0, 0, 0, 1, 0x8000, 0, 1, 0x8000 | 0x2000, 0), {
    pointers: 3,
    data: (at) => {
      const actions = u32s(0, 0x80000000);
      const parts = u16s(...Array.from({ length: glyphs }, () => 0));
      return [u32s(at, at + actions.length, at + actions.length + parts.length), [...actions, ...parts, ...u16s(made)]];
    },
  });
  return ligature;
};

/**
 * A `GDEF` table (version 1.0) with a glyph class table of `glyphRanges` ranges and a mark attachment class table of
 * `markRanges` ranges, each range one glyph id from `first` on; with `shared`, both point at one table of `glyphRanges`
 * ranges. A font for checking the bound on the class ranges of a font.
 */
export const gdefOf = (glyphRanges: number, markRanges: number, first: number, shared = false): Uint8Array => {
  const classes = (ranges: number): number[] => [...u16s(2, ranges), ...Array.from({ length: ranges }, (_, i) => u16s(first + i, first + i, 1)).flat()];
  const glyph = glyphRanges > 0 ? classes(glyphRanges) : [];
  const mark = shared || markRanges === 0 ? [] : classes(markRanges);
  const glyphAt = glyph.length > 0 ? 12 : 0;
  const markAt = shared ? glyphAt : mark.length > 0 ? 12 + glyph.length : 0;
  return new Uint8Array([...u16s(1, 0, glyphAt, 0, 0, markAt), ...glyph, ...mark]);
};
