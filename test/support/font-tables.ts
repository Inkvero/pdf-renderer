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
