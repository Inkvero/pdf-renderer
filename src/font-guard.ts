// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Puts the readers, the glyph checks and the count of the work of layout on one parsed font, as own properties of it,
// which its copies inherit. Nothing of the font library itself is changed.

import type { Font, Glyph } from 'fontkit';
import { CAPS, CHARGES, enforced, most } from './font-limits.ts';
import { walkCharstring, walkOutline } from './font-program.ts';
import type { CffTable, Outline } from './font-program.ts';
import { session, TableReader } from './font-reader.ts';
import type { FontOwner, FontSession } from './font-reader.ts';
import { classRanges } from './text/shaping-meter.ts';

/** The private parts of a fontkit 3.0.0 font the guard stands on. */
interface Inside extends Font {
  stream: { buffer: Uint8Array };
  directory: { tables: Record<string, { tag: string; offset: number; length: number }> };
  _getTableStream(tag: string): unknown;
  _decodeTable(table: { tag: string }): unknown;
  getGlyph(glyph: number, characters?: number[]): Glyph;
  loca?: { offsets: number[] };
  maxp: { numGlyphs: number };
  'CFF '?: CffTable;
}

/** What records a call of `getGlyph` on a font object for the text memory, by the font object (`recordGlyphs`). */
type Recorder = (glyph: number, characters: readonly number[] | undefined) => void;
const recorders = new WeakMap<object, Recorder>();
/** Whether any font object has had a recorder: until then the guard's `getGlyph` does not look for one. */
let recording = false;
/** The `getGlyph` functions the guard installed: the only own `getGlyph` the text memory accepts (`recordGlyphs`). */
const guardedGetGlyph = new WeakSet<object>();
/** Glyph objects already counted for the render that made them. */
const seen = new WeakSet<object>();

/**
 * Has a guarded font object record each call of `getGlyph` with `record`, made after the glyph is checked and before
 * fontkit makes it. `false`, and nothing set, for a font object whose own `getGlyph` is not the guard's.
 */
/** Whether the glyphs `font` gives are recorded for the text memory (its own `getGlyph` is always the guard's). */
export function recordsGlyphs(font: object): boolean {
  return recorders.has(font);
}

export function recordGlyphs(font: Font, record: Recorder): boolean {
  const own = Object.getOwnPropertyDescriptor(font, 'getGlyph')?.value as unknown;
  if (typeof own !== 'function' || !guardedGetGlyph.has(own)) return false;
  recorders.set(font, record);
  recording = true;
  return true;
}

/**
 * Guards a font that was just read and nothing was asked of yet. Throws when the font library is not the one the
 * guard is written for: a font is never used without it. `meterLayout` makes sure the layout engine of a font object
 * counts its work into the meter given, before the object lays anything out.
 */
export function guardFont(font: Font, owner: FontOwner, meterLayout: (font: Font) => void): void {
  const kept = font as Inside;
  // fontkit's methods are looked up on its class at each call, as a font object without the guard finds them.
  const library = Object.getPrototypeOf(font) as Inside;
  for (const method of [library._getTableStream, library._decodeTable, library.getGlyph, library.layout]) {
    if (typeof method !== 'function') throw new Error('internal error: the font library is not the one this is written for');
  }
  const put = (name: string, value: unknown): void => void Object.defineProperty(font, name, { value, configurable: true, writable: true });

  put('_getTableStream', (tag: string): TableReader | null => {
    let reader = owner.readers.get(tag);
    if (reader === undefined) {
      const table = kept.directory.tables[tag];
      if (table === undefined) return null;
      reader = new TableReader(owner, tag, kept.stream.buffer.subarray(table.offset, table.offset + table.length));
      owner.readers.set(tag, reader);
    }
    reader.at = 0;
    return reader;
  });

  put('_decodeTable', (table: { tag: string }): unknown => {
    // A table left out of the directory (`readContainer`) is absent, whatever the font library still knows of it.
    if (kept.directory.tables[table.tag] !== table) return undefined;
    let read: unknown;
    try {
      read = library._decodeTable.call(kept, table);
    } catch (error) {
      // A stop of ours says nothing of the table. Anything else does: it counts as absent, once and for all.
      if (session().stop) throw error;
      return undefined;
    }
    if (table.tag === 'kern') checkKern(read as { tables?: unknown[] }, owner);
    if (table.tag === 'CFF ') owner.readers.get('CFF ')?.runPrograms(true);
    return read;
  });

  // The one own `getGlyph` of the font and its copies: checks the glyph (rows 8 to 10), then records the call for the
  // text memory (`recordGlyphs`), then makes the glyph as fontkit does, counted for the render.
  const outlines = new Map<number, Outline | undefined>();
  // By glyph id, for this object alone: the path commands of a glyph found sound (as `owner.programs` has them), and
  // the glyph object last given and already charged. A glyph asked for again takes these two looks and no more.
  const sound: (number | undefined)[] = [];
  const charged: (Glyph | undefined)[] = [];
  const guarded = function (this: Inside, id: number, characters?: number[]): Glyph | null {
    const now: FontSession = session();
    if (characters !== undefined && characters.length > 16) now.tick(characters.length);
    // Only a whole glyph number is kept in the two arrays; anything else is looked up as the first time, each time.
    const small = id >= 0 && id < 65536 && (id | 0) === id;
    let found: number | string | undefined = small ? sound[id] : undefined;
    if (found === undefined) {
      found = owner.programs.get(id);
      if (found === undefined) {
        found = check(kept, owner, outlines, id);
        owner.programs.set(id, found);
      }
      if (typeof found === 'string') now.refuse(owner, found);
      if (small) sound[id] = found as number;
    }
    if (recording) recorders.get(this)?.(id, characters);
    const glyph = library.getGlyph.call(this, id, characters) as Glyph | null;
    if (glyph !== null && !(small && charged[id] === glyph) && !seen.has(glyph)) {
      if (small) charged[id] = glyph;
      seen.add(glyph);
      now.hold(CHARGES.glyph + 16 * (characters?.length ?? 0) + found * CHARGES.pathCommand);
      if (kept.directory.tables['CFF ']) holdSubroutines(kept, owner, id);
    }
    return glyph;
  };
  guardedGetGlyph.add(guarded);
  put('getGlyph', guarded);

  // Each run is counted from its start: the work of its layout (`ShapingMeter`) on the render that lays it out.
  put('layout', function (this: Font, ...given: Parameters<Font['layout']>) {
    const meter = session().meter;
    meterLayout(this);
    const text = given[0] as unknown;
    meter.begin(owner, typeof text === 'string' ? text.length : Array.isArray(text) ? text.length : 0, classRanges(this));
    let glyphs = 0;
    try {
      const run = library.layout.apply(this, given);
      glyphs = run.glyphs.length;
      return run;
    } finally {
      meter.end(glyphs);
    }
  });
}

/**
 * Counts the subroutines the glyph may call, once a render: those of the font and those of the font dict of the glyph,
 * which are read here, as a part of the table. Embedding makes an array for each of them, whether it is called or not,
 * and reads nothing for it.
 */
function holdSubroutines(font: Inside, owner: FontOwner, id: number): void {
  const now = session();
  const reader = owner.readers.get('CFF ');
  const cff = font['CFF '];
  if (cff === undefined) return;
  reader?.runPrograms(false);
  let local: unknown[] | null | undefined;
  try {
    local = cff.privateDictForGlyph(id)?.Subrs;
  } catch (error) {
    // Damaged: the library fails there too, if it gets as far.
    if (now.stop) throw error;
  } finally {
    reader?.runPrograms(true);
  }
  for (const list of [cff.globalSubrIndex, local]) {
    if (!list || now.subroutines.has(list)) continue;
    now.subroutines.add(list);
    now.hold(list.length * CHARGES.subroutine);
  }
}

/** Row 7. */
function checkKern(kern: { tables?: unknown[] }, owner: FontOwner): void {
  const tables = kern?.tables?.length ?? 0;
  most('kern', tables);
  if (tables > CAPS.kernSubtables && enforced()) {
    owner.failed = `it has more than ${CAPS.kernSubtables} kerning tables`;
    session().refuse(owner, owner.failed);
  }
}

/** Rows 8 to 10: the path commands the glyph draws, or why it is refused. */
function check(font: Inside, owner: FontOwner, outlines: Map<number, Outline | undefined>, id: number): number | string {
  const { tables } = font.directory;
  if (tables.glyf) {
    const offsets = font.loca?.offsets;
    if (offsets === undefined) return 0;
    return walkOutline(bytesOf(font, owner, 'glyf'), offsets, font.maxp.numGlyphs, id, outlines);
  }
  const cff = font['CFF '];
  return cff === undefined ? 0 : walkCharstring(cff, bytesOf(font, owner, 'CFF '), id);
}

const bytesOf = (font: Inside, owner: FontOwner, tag: string): Uint8Array => {
  const reader = owner.readers.get(tag);
  if (reader) return reader.buffer;
  const table = font.directory.tables[tag]!;
  return font.stream.buffer.subarray(table.offset, table.offset + table.length);
};
