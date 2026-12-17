// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Test faces made at run time from the fonts in `test/fonts`: the same outlines with other vertical metrics
// (hhea ascent and descent, OS/2 cap height), with the cap height left out, with a character dropped from the
// character map, or with a character mapped to the glyph of another or to a glyph of advance 0. Only the table
// entries named are changed; the result is a complete font that the renderer reads like any other.

import * as fontkit from "fontkit";
import type { Font } from "fontkit";

export interface Scaling {
  /** Ascent, descent and cap height in em; left out, the value of the source font stays. */
  ascent?: number;
  descent?: number;
  /** The OS/2 cap height in em, or `'none'` for a font that carries none (the face then falls back to `H`). */
  cap?: number | "none";
  /** Characters taken out of the character map. */
  drop?: string[];
  /** Characters added to the character map, each with the glyph of the character it names. */
  add?: Record<string, string>;
  /** Maps U+007F to a glyph of advance 0 (the glyph of U+2713, whose advance is set to 0). */
  zeroDel?: boolean;
}

interface Directory {
  buffer: Buffer;
  tables: Map<string, { entry: number; offset: number; length: number }>;
}

const directoryOf = (bytes: Uint8Array): Directory => {
  const buffer = Buffer.from(bytes);
  const count = buffer.readUInt16BE(4);
  const tables = new Map<
    string,
    { entry: number; offset: number; length: number }
  >();
  for (let i = 0; i < count; i += 1) {
    const entry = 12 + 16 * i;
    tables.set(buffer.toString("latin1", entry, entry + 4), {
      entry,
      offset: buffer.readUInt32BE(entry + 8),
      length: buffer.readUInt32BE(entry + 12),
    });
  }
  return { buffer, tables };
};

const need = (
  directory: Directory,
  tag: string,
): { entry: number; offset: number; length: number } => {
  const table = directory.tables.get(tag);
  if (!table) throw new Error(`the font has no ${tag} table`);
  return table;
};

/** Appends a table's bytes to the file and points the directory entry at them. */
const replaceTable = (
  directory: Directory,
  tag: string,
  bytes: Buffer,
): Directory => {
  const { entry } = need(directory, tag);
  const pad = (4 - (directory.buffer.length % 4)) % 4;
  const offset = directory.buffer.length + pad;
  const buffer = Buffer.concat([directory.buffer, Buffer.alloc(pad), bytes]);
  buffer.writeUInt32BE(offset, entry + 8);
  buffer.writeUInt32BE(bytes.length, entry + 12);
  return directoryOf(buffer);
};

/** A character map of format 12 for `map` (code point to glyph number), for platforms 0 and 3. */
const cmapOf = (map: Map<number, number>): Buffer => {
  const points = [...map.keys()].sort((a, b) => a - b);
  const groups: [number, number, number][] = [];
  for (const point of points) {
    const glyph = map.get(point)!;
    const last = groups.at(-1);
    if (
      last &&
      last[1] + 1 === point &&
      last[2] + (last[1] - last[0]) + 1 === glyph
    )
      last[1] = point;
    else groups.push([point, point, glyph]);
  }
  const subtable = Buffer.alloc(16 + 12 * groups.length);
  subtable.writeUInt16BE(12, 0);
  subtable.writeUInt32BE(subtable.length, 4);
  subtable.writeUInt32BE(groups.length, 12);
  groups.forEach(([start, end, glyph], i) => {
    subtable.writeUInt32BE(start, 16 + 12 * i);
    subtable.writeUInt32BE(end, 20 + 12 * i);
    subtable.writeUInt32BE(glyph, 24 + 12 * i);
  });
  const header = Buffer.alloc(20);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(2, 2);
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(4, 6);
  header.writeUInt32BE(20, 8);
  header.writeUInt16BE(3, 12);
  header.writeUInt16BE(10, 14);
  header.writeUInt32BE(20, 16);
  return Buffer.concat([header, subtable]);
};

/** `source` with the vertical metrics, character map and advances changed as `scaling` says. */
export const scaledFont = (
  source: Uint8Array,
  scaling: Scaling,
): Uint8Array => {
  const parsed = fontkit.create(Buffer.from(source)) as Font;
  // Properties of fontkit's fonts that its type declarations leave out.
  const extras = parsed as unknown as { characterSet: number[]; numGlyphs: number };
  let directory = directoryOf(source);
  const upem = directory.buffer.readUInt16BE(
    need(directory, "head").offset + 18,
  );
  const units = (em: number): number => Math.round(em * upem);

  const hhea = need(directory, "hhea").offset;
  if (scaling.ascent !== undefined)
    directory.buffer.writeInt16BE(units(scaling.ascent), hhea + 4);
  if (scaling.descent !== undefined)
    directory.buffer.writeInt16BE(-units(scaling.descent), hhea + 6);

  const os2 = need(directory, "OS/2");
  const version = directory.buffer.readUInt16BE(os2.offset);
  if (scaling.ascent !== undefined) {
    directory.buffer.writeInt16BE(units(scaling.ascent), os2.offset + 68);
    directory.buffer.writeUInt16BE(units(scaling.ascent), os2.offset + 74);
  }
  if (scaling.descent !== undefined) {
    directory.buffer.writeInt16BE(-units(scaling.descent), os2.offset + 70);
    directory.buffer.writeUInt16BE(units(scaling.descent), os2.offset + 76);
  }
  if (scaling.cap !== undefined) {
    const value = scaling.cap === "none" ? 0 : units(scaling.cap);
    if (version >= 2) directory.buffer.writeInt16BE(value, os2.offset + 88);
    else if (value > 0) {
      // A table of version 1 has no cap height: extend it to version 2 (96 bytes) with the fields it adds.
      const extended = Buffer.alloc(96);
      directory.buffer.copy(
        extended,
        0,
        os2.offset,
        os2.offset + Math.min(os2.length, 86),
      );
      extended.writeUInt16BE(2, 0);
      extended.writeInt16BE(units(0.5), 86);
      extended.writeInt16BE(value, 88);
      extended.writeUInt16BE(0, 90);
      extended.writeUInt16BE(32, 92);
      extended.writeUInt16BE(1, 94);
      directory = replaceTable(directory, "OS/2", extended);
    }
  }

  if (scaling.drop?.length || scaling.add || scaling.zeroDel) {
    const map = new Map<number, number>();
    for (const point of extras.characterSet)
      map.set(point, parsed.glyphForCodePoint(point).id);
    for (const ch of scaling.drop ?? []) map.delete(ch.codePointAt(0)!);
    for (const [ch, like] of Object.entries(scaling.add ?? {}))
      map.set(ch.codePointAt(0)!, parsed.glyphForCodePoint(like.codePointAt(0)!).id);
    if (scaling.zeroDel) {
      const glyph = parsed.glyphForCodePoint(0x2713).id;
      if (glyph === 0)
        throw new Error("the font has no U+2713 to use as the empty glyph");
      map.set(0x7f, glyph);
      // Give every glyph an entry of its own in hmtx (a monospaced font keeps one for all), then empty this one's.
      const hheaAt = need(directory, "hhea").offset;
      const long = directory.buffer.readUInt16BE(hheaAt + 34);
      const glyphs = extras.numGlyphs;
      const hmtx = need(directory, "hmtx");
      const widened = Buffer.alloc(4 * glyphs);
      for (let g = 0; g < glyphs; g += 1) {
        const advance = directory.buffer.readUInt16BE(
          hmtx.offset + 4 * Math.min(g, long - 1),
        );
        const bearing =
          g < long
            ? directory.buffer.readInt16BE(hmtx.offset + 4 * g + 2)
            : directory.buffer.readInt16BE(
                hmtx.offset + 4 * long + 2 * (g - long),
              );
        widened.writeUInt16BE(g === glyph ? 0 : advance, 4 * g);
        widened.writeInt16BE(bearing, 4 * g + 2);
      }
      directory = replaceTable(directory, "hmtx", widened);
      directory.buffer.writeUInt16BE(glyphs, hheaAt + 34);
    }
    directory = replaceTable(directory, "cmap", cmapOf(map));
  }
  return new Uint8Array(directory.buffer);
};
