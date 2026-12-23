// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Puts the readers, the glyph checks and the count of the work of layout on one parsed font, as own properties of it,
// which its copies inherit. Nothing of the font library itself is changed.

import type { Font, Glyph } from 'fontkit';
import { RenderError } from './errors.ts';
import { CAPS, CHARGES, enforced, most } from './font-limits.ts';
import { walkCharstring, walkOutline } from './font-program.ts';
import type { CalledSubroutines, CffTable, Outline } from './font-program.ts';
import { fingerprint } from './fonts.ts';
import { session, TableReader } from './font-reader.ts';
import type { FontOwner, FontSession, SubroutineKeys } from './font-reader.ts';
import { classRanges, liveMeter } from './text/shaping-meter.ts';
import { countTable, endLastRun, holdLastRun, holdRun, keepRun } from './table-memory.ts';

/** The private parts of a fontkit 3.0.0 font the guard stands on. */
interface Inside extends Font {
  stream: { buffer: Uint8Array };
  directory: { tables: Record<string, { tag: string; offset: number; length: number }> };
  _getTableStream(tag: string): unknown;
  _decodeTable(table: { tag: string }): unknown;
  getGlyph(glyph: number, characters?: number[]): Glyph;
  _getBaseGlyph(glyph: number, characters?: number[]): Glyph | null;
  _getGlyphForCharacters(base: Glyph, characters: number[]): Glyph;
  _glyphs: Record<number, Glyph | undefined>;
  createSubset(): unknown;
  loca?: { offsets: number[] };
  maxp: { numGlyphs: number };
  'CFF '?: CffTable;
}

/** Glyph objects already counted for the render that made them. */
const seen = new WeakSet<object>();

/** Whether a glyph object was made by the guard's makers, checked and counted. @internal */
export const madeByGuard = (glyph: object): boolean => seen.has(glyph);

/**
 * Tables whose glyphs fontkit makes in `getGlyph` itself, not through `_getBaseGlyph`: never in the directory of a
 * guarded font (`readContainer` keeps none of them), so every glyph object is made by one of the two makers below.
 */
const UNGUARDED_MAKERS = ['sbix', 'COLR', 'CPAL', 'CFF2'] as const;

/**
 * Guards a font that was just read and nothing was asked of yet. Throws when the font library is not the one the
 * guard is written for: a font is never used without it. `meterLayout` makes sure the layout engine of a font object
 * counts its work into the meter given, before the object lays anything out.
 */
export function guardFont(font: Font, owner: FontOwner, meterLayout: (font: Font) => void): void {
  const kept = font as Inside;
  // fontkit's methods are looked up on its class at each call, as a font object without the guard finds them.
  const library = Object.getPrototypeOf(font) as Inside;
  for (const method of [library._getTableStream, library._decodeTable, library._getBaseGlyph, library._getGlyphForCharacters, library.layout, library.createSubset]) {
    if (typeof method !== 'function') throw new Error('internal error: the font library is not the one this is written for');
  }
  for (const tag of UNGUARDED_MAKERS) {
    if (Object.hasOwn(kept.directory.tables, tag)) throw new Error('internal error: a table the guard does not read is in the directory');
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
      // A stop of ours, or a refusal of the font (outside a render too), says nothing of the table. Anything else does:
      // it counts as absent, once and for all.
      if (error instanceof RenderError || session().stop) throw error;
      return undefined;
    }
    // What the table holds, counted by its size (door 1 of `table-memory.ts`).
    countTable(table.tag, read, owner.readers.get(table.tag));
    if (table.tag === 'kern') checkKern(read as { tables?: unknown[] }, owner);
    if (table.tag === 'CFF ') owner.readers.get('CFF ')?.runPrograms(true);
    return read;
  });

  // Where fontkit makes a glyph object: `_getBaseGlyph` (by id: the layout, the glyphs of a composite, the subsetter,
  // the widths pdfkit writes, all through `getGlyph`) and `_getGlyphForCharacters` (another object of a glyph made, for
  // other code points). Each checks the glyph first (rows 8 to 10) and counts the object it made for the render.
  const outlines = new Map<number, Outline | undefined>();
  // By glyph id, for this parse alone: the path commands of a glyph found sound (as `owner.programs` has them). A glyph
  // made again takes this one look and no more.
  const sound: (number | undefined)[] = [];
  // The highest glyph id a glyph object was made for (`CHARGES.glyphIdSlot`): the stores by glyph id grow with it. Before
  // the first, 14 below id 0: the first entries of the stores are counted with the first glyph.
  let highest = -14;
  const checked = (now: FontSession, id: number): number => {
    const small = id >= 0 && id < 65536 && (id | 0) === id;
    let found: number | string | undefined = small ? sound[id] : undefined;
    if (found !== undefined) return found;
    found = owner.programs.get(id);
    if (found === undefined) {
      found = check(kept, owner, outlines, id);
      owner.programs.set(id, found);
    }
    if (typeof found === 'string') now.refuse(owner, found);
    if (small) sound[id] = found as number;
    return found as number;
  };
  const hold = (now: FontSession, glyph: Glyph, found: number, characters: readonly number[] | undefined, id: number): void => {
    seen.add(glyph);
    // The glyph's path is made only when it is asked for (by layout for the box of a glyph of a font without vertical
    // metrics, by the subset of a CFF font for each glyph it writes): counted while it is alive (`letPathGo`), or, where
    // that cannot be done, as kept with the object.
    const letGo = letPathGo(glyph, found, owner.subroutineKeys.get(id));
    let above = 0;
    if ((id | 0) === id && id > highest) {
      above = id - highest;
      highest = id;
    }
    now.hold(glyphCharge(kept, owner, id) + CHARGES.glyphEntries + above * CHARGES.glyphIdSlot + 16 * (characters?.length ?? 0) + (letGo ? 0 : found * CHARGES.pathCommand));
    if (kept.directory.tables['CFF ']) holdSubroutines(kept, owner, id, letGo);
  };

  put('_getBaseGlyph', function (this: Inside, id: number, characters?: number[]): Glyph | null {
    const before = this._glyphs[id];
    if (before) return library._getBaseGlyph.call(this, id, characters);
    const now = session();
    if (characters !== undefined && characters.length > 16) now.tick(characters.length);
    const found = checked(now, id);
    const glyph = library._getBaseGlyph.call(this, id, characters);
    if (glyph !== null && !seen.has(glyph)) hold(now, glyph, found, characters, id);
    return glyph;
  });

  put('_getGlyphForCharacters', function (this: Inside, base: Glyph, characters: number[]): Glyph {
    const now = session();
    // Its key joins the code points: work of the layout under way, if there is one.
    if (characters.length > 16) {
      now.tick(characters.length);
      liveMeter.add(characters.length);
    }
    const found = checked(now, base.id);
    const glyph = library._getGlyphForCharacters.call(this, base, characters);
    if (!seen.has(glyph)) hold(now, glyph, found, characters, base.id);
    return glyph;
  });

  // The subset of the font for a document adds each glyph it writes by running its program: what that read is given back
  // when the glyph is added, as for a path. The bytes it copies of the glyph stay counted.
  put('createSubset', function (this: Inside) {
    const subset = library.createSubset.call(this) as { _addGlyph?: unknown };
    const add = subset._addGlyph;
    if (typeof add !== 'function') return subset;
    Object.defineProperty(subset, '_addGlyph', {
      configurable: true,
      writable: true,
      value(this: unknown, ...given: unknown[]): unknown {
        const now = session();
        const numbers = now.programNumbers;
        try {
          return add.apply(this, given) as unknown;
        } finally {
          now.endPrograms(numbers);
        }
      },
    });
    return subset;
  });

  // Each run is counted from its start: the work of its layout (`ShapingMeter`) on the render that lays it out. The
  // layout engine keeps the last run of the font object until the next one begins: counted while it is kept.
  put('layout', function (this: Font, ...given: Parameters<Font['layout']>) {
    const meter = session().meter;
    meterLayout(this);
    endLastRun(this);
    const text = given[0] as unknown;
    let glyphs = 0;
    // While it is laid out, the run may hold as many glyphs as it may have: counted so until it is done.
    let held = 0;
    try {
      // Inside the try: a run stopped as it begins (by the clock) is ended too, so that the meter of no ended run is left current.
      meter.begin(owner, typeof text === 'string' ? text.length : Array.isArray(text) ? text.length : 0, classRanges(this));
      held = holdRun(meter.mostGlyphs);
      const run = library.layout.apply(this, given);
      glyphs = run.glyphs.length;
      meter.session.giveBack(held);
      held = 0;
      holdLastRun(this, glyphs);
      return run;
    } finally {
      // A run stopped as it is laid out stays on the layout engine as its last run, as far as it got.
      if (held > 0) keepRun(this, held);
      meter.end(glyphs);
    }
  });
}

/**
 * Counts the subroutines the glyph may call, once a render: those of the font and those of the font dict of the glyph,
 * which are read here, as a part of the table. Embedding makes an array for each of them, whether it is called or not,
 * and reads nothing for it. Where the glyph's path is not let go (`letGo` false), its maps of the subroutines called are
 * not trimmed either, and are counted here as fontkit keeps them, at most: a slot for each subroutine it may call.
 */
function holdSubroutines(font: Inside, owner: FontOwner, id: number, letGo: boolean): void {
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
  if (!letGo) now.hold(2 * CHARGES.subroutineMapAsMade + ((cff.globalSubrIndex?.length ?? 0) + (local?.length ?? 0)) * CHARGES.subroutineSlot);
  for (const list of [cff.globalSubrIndex, local]) {
    if (!list || now.subroutines.has(list)) continue;
    now.subroutines.add(list);
    now.hold(list.length * CHARGES.subroutine);
  }
}

/** What a glyph object of the font is counted for, by its kind, as `CHARGES` gives it. */
function glyphCharge(font: Inside, owner: FontOwner, id: number): number {
  if (font.directory.tables['CFF '] !== undefined) return CHARGES.glyphCFF;
  const offsets = font.loca?.offsets;
  const at = offsets?.[id];
  if (offsets === undefined || at === undefined || at === offsets[id + 1]) return CHARGES.glyphOther;
  const glyf = bytesOf(font, owner, 'glyf');
  // The number of contours of the glyph, a signed 16-bit number: below 0, the glyph is made of parts.
  if (at + 2 > glyf.length) return CHARGES.glyphOther;
  return ((glyf[at]! << 24) >> 16) + glyf[at + 1]! >= 0 ? CHARGES.glyphSimple : CHARGES.glyphOther;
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
  if (cff === undefined) return 0;
  const called: CalledSubroutines = { local: [], global: [] };
  const found = walkCharstring(cff, bytesOf(font, owner, 'CFF '), id, called);
  // The subroutines the program calls are those the library notes when it makes the glyph's path: their maps are made
  // here, once, for every glyph object of the glyph. They are kept with the font, and counted on it, once, as its tables
  // are, whether the glyph's path is ever made or not.
  if (typeof found === 'number') {
    const local = keysOf(called.local);
    const global = keysOf(called.global);
    const bytes = 2 * CHARGES.subroutineMap + (local.keys + global.keys) * CHARGES.subroutineKey;
    owner.charge += bytes;
    session().take(bytes, 0, owner);
    owner.subroutineKeys.set(id, { local: local.map, global: global.map });
  }
  return found;
}

/**
 * A map of the subroutine numbers `called`, each once, in ascending order (as the library's maps, keyed by number, give
 * them), kept by key alone, as `trimSubroutineMaps` makes one; and the number of its keys.
 */
const keysOf = (called: readonly number[]): { map: object; keys: number } => {
  const sorted = [...new Set(called)].sort((a, b) => a - b);
  const map: Record<number, true> = {};
  // Read only, never written to again: a property that cannot be changed keeps the map by key, its size by the number
  // of keys, not the highest of them.
  for (const key of sorted) Object.defineProperty(map, key, { value: true, enumerable: true });
  return { map: Object.freeze(map), keys: sorted.length };
};

const bytesOf = (font: Inside, owner: FontOwner, tag: string): Uint8Array => {
  const reader = owner.readers.get(tag);
  if (reader) return reader.buffer;
  const table = font.directory.tables[tag]!;
  return font.stream.buffer.subarray(table.offset, table.offset + table.length);
};

/**
 * fontkit 3.0.0's `path` of a glyph object, by fingerprint (`fingerprint` in `fonts.ts`): the getter `cache` makes, which
 * makes the path once (`_getPath`) and keeps it on the object for the object's life; and the `_getPath` of each kind of
 * glyph the guard lets make one.
 * @internal
 */
export const FONTKIT_PATH_CODE: Readonly<Record<string, string>> = Object.freeze({
  'Glyph.path': '0ad09859db8db1:116',
  'CFFGlyph._getPath': '1c5b8c94591639:11903',
  'TTFGlyph._getPath': '14aa45bfe38215:1314',
});
const PATH_MAKERS = new Set([FONTKIT_PATH_CODE['CFFGlyph._getPath'], FONTKIT_PATH_CODE['TTFGlyph._getPath']]);

/** The fingerprint of each function read, once per function (a function replaced in the process is read anew). */
const codes = new WeakMap<object, string>();
const codeOf = (fn: object): string => {
  let code = codes.get(fn);
  if (code === undefined) {
    code = fingerprint(Function.prototype.toString.call(fn));
    codes.set(fn, code);
  }
  return code;
};

/** Whether a glyph object makes its path as fontkit 3.0.0 does: its `path` getter and its `_getPath`, as found now. */
const makesPathAsExpected = (glyph: object): boolean => {
  let at: object | null = Object.getPrototypeOf(glyph) as object | null;
  while (at !== null && !Object.hasOwn(at, 'path')) at = Object.getPrototypeOf(at) as object | null;
  const getter = at === null ? undefined : Object.getOwnPropertyDescriptor(at, 'path')?.get;
  const maker = (glyph as { _getPath?: unknown })._getPath;
  return typeof getter === 'function' && codeOf(getter) === FONTKIT_PATH_CODE['Glyph.path'] && typeof maker === 'function' && PATH_MAKERS.has(codeOf(maker));
};

/** The maps a CFF glyph object keeps of the subroutines its program called, by number; the subset reads their keys. */
const SUBROUTINE_MAPS = ['_usedSubrs', '_usedGsubrs'] as const;

/**
 * Puts in place of each map of the subroutines the program of a CFF glyph object called, just made, a map of the same
 * keys, in the same order, kept by key alone: its size follows the number of keys, not the highest of them. Gives what
 * the maps are counted for: each map, and each key in it.
 */
const trimSubroutineMaps = (glyph: object): number => {
  let bytes = 0;
  for (const name of SUBROUTINE_MAPS) {
    if (!Object.hasOwn(glyph, name)) continue;
    const map: unknown = (glyph as Record<string, unknown>)[name];
    if (typeof map !== 'object' || map === null) continue;
    const trimmed: Record<string, true> = {};
    let keys = 0;
    for (const key in map) {
      if (!Object.hasOwn(map, key)) continue;
      // Read only, never written to again: a property that cannot be changed keeps the map by key.
      Object.defineProperty(trimmed, key, { value: true, enumerable: true });
      keys += 1;
    }
    (glyph as Record<string, unknown>)[name] = trimmed;
    bytes += CHARGES.subroutineMap + keys * CHARGES.subroutineKey;
  }
  return bytes;
};

/** What the maps of the subroutines a CFF glyph object keeps are counted for, as `trimSubroutineMaps` gives it. */
const subroutineMaps = (glyph: object): number => {
  let bytes = 0;
  for (const name of SUBROUTINE_MAPS) {
    if (!Object.hasOwn(glyph, name)) continue;
    const map: unknown = (glyph as Record<string, unknown>)[name];
    if (typeof map !== 'object' || map === null) continue;
    let keys = 0;
    for (const key in map) if (Object.hasOwn(map, key)) keys += 1;
    bytes += CHARGES.subroutineMap + keys * CHARGES.subroutineKey;
  }
  return bytes;
};

/** The most the outlines a render or a check keeps until it ends are counted for, in bytes. @internal */
export const OUTLINES_KEPT = 16_777_216;

/** A path as fontkit 3.0.0 makes it: its commands, and the boxes it works out from them when asked. */
interface PathMade {
  commands: { command: string; args: number[] }[];
  _bbox: unknown;
  _cbox: unknown;
}

/**
 * A path of the same class, commands and boxes as `path`, made by this code: what is kept of a path is this copy, and the
 * one fontkit made is let go at once (the engine then keeps fontkit's paths no longer than they are used).
 */
const copyPath = (path: PathMade): PathMade => {
  const copy = Object.create(Object.getPrototypeOf(path) as object | null) as PathMade;
  copy.commands = path.commands.map(({ command, args }) => ({ command, args }));
  copy._bbox = path._bbox;
  copy._cbox = path._cbox;
  return copy;
};

/**
 * Gives a glyph object just made a `path` of its own that makes the path when it is asked for, counted with `commands`
 * path commands from just before it is made. In a session that keeps outlines (a render's or a check's), the path is kept
 * there, counted, until the session ends, and the glyph object gives it again when asked for again; while the kept
 * outlines stay within `OUTLINES_KEPT`, and until the session would be refused for memory, when they are all let go and
 * every path is made again each time it is asked for. Elsewhere it is counted until it is handed over, and kept by nobody
 * but whoever asked. So a path lives at most as long as the render that made it, not as long as the glyph object
 * (fontkit's own `path` keeps it). Only where fontkit makes paths as 3.0.0 does, and the object has no `path` of its own
 * yet; returns whether it was done. `keys`: the maps of the subroutines its program calls, if it is a CFF glyph found sound.
 */
function letPathGo(glyph: Glyph, commands: number, keys?: SubroutineKeys): boolean {
  if (Object.hasOwn(glyph, 'path') || !makesPathAsExpected(glyph)) return false;
  const bytes = commands * CHARGES.pathCommand;
  Object.defineProperty(glyph, 'path', {
    configurable: true,
    enumerable: false,
    get(this: { _getPath(): PathMade; _usedSubrs?: unknown; _usedGsubrs?: unknown }) {
      const now = session();
      const stored = now.outlines.get(this);
      if (stored !== undefined) return stored;
      // The numbers its program reads are counted as they are read, on top of the path while it is made, and given back
      // with it: they are what the path is made of. Tables read for good on the way are counted for their font, as ever.
      const numbers = now.programNumbers;
      // What the glyph object keeps of making it stays counted: the maps of the subroutines its program called, trimmed
      // (those made with the glyph's check are counted on the font).
      const maps = keys === undefined ? subroutineMaps(this) : 0;
      let kept = false;
      try {
        now.hold(bytes);
        const path = this._getPath();
        if (!now.keepsOutlines) return path;
        if (now.outlineBytes + bytes > OUTLINES_KEPT) {
          // Past the bound: the outlines kept are let go, and from now on each is made when it is asked for.
          now.keepsOutlines = false;
          now.letOutlinesGo('cap');
          return path;
        }
        const copy = copyPath(path);
        now.outlines.set(this, copy);
        now.outlineBytes += bytes;
        kept = true;
        return copy;
      } finally {
        // A path kept stays counted, by `outlineBytes`, until it is let go.
        now.endPrograms(numbers, kept ? 0 : bytes);
        if (keys === undefined) {
          const more = trimSubroutineMaps(this) - maps;
          if (more > 0) now.hold(more);
          else if (more < 0) now.giveBack(-more);
        } else {
          // The maps made with the glyph's check, in place of those the library just made: the same keys, counted once
          // on the font.
          this._usedSubrs = keys.local;
          this._usedGsubrs = keys.global;
        }
      }
    },
  });
  return true;
}
