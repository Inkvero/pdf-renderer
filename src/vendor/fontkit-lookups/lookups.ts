// Parts of fontkit 3.0.0 (https://github.com/foliojs/fontkit), Copyright (c) 2014-present Devon Govett, under the
// MIT License in LICENSE.txt beside this file: the loop of `OTProcessor.applyLookups`, and the work of
// `OTProcessor.lookupsForFeatures`, `OTProcessor.getClassID` and `CmapProcessor.lookup` kept in tables. Changed for
// this library, with the same results: see README.md beside this file for what is copied, what is changed and why.
// The changes are Copyright 2026 The Inkvero Authors, under the Apache License 2.0 of this library.

import { countMarkSet, countedMethods, countedTries } from './counted.ts';
import type { LayoutMeter } from './counted.ts';

/**
 * The bounds of the tables kept for one font file and for all of them. A table is made only once its cost is counted
 * and fits: its bytes (`tableBytes` more for the objects that hold it), and for a filter or a class table the widths of
 * the ranges it is made from, as steps. Past a bound, that table is not made and not tried again for that file, and
 * fontkit's own code runs for it.
 */
export const LOOKUP_TABLE_BOUNDS: Readonly<{
  fileBytes: number;
  fileSteps: number;
  fileLists: number;
  allBytes: number;
  tableBytes: number;
  listEntryBytes: number;
  cmapBytes: number;
}> = Object.freeze({
  /** Bytes of tables one font file holds at most. */
  fileBytes: 1_048_576,
  /** Range-width steps one font file counts at most, for its filters and class tables together. */
  fileSteps: 1_048_576,
  /** Lookup lists one font file remembers at most. */
  fileLists: 64,
  /** Bytes of tables all font files hold at most, together. */
  allBytes: 8 * 1_048_576,
  /** Bytes counted for each table besides what it holds. */
  tableBytes: 512,
  /** Bytes counted for each entry of a remembered lookup list. */
  listEntryBytes: 64,
  /** Bytes of a character map table: 65,536 entries of 2 bytes. */
  cmapBytes: 2 * 65_536,
});

/** The kinds of tables, for the counts. */
export interface TableCounts {
  /** First-glyph filters of lookups. */
  filter: number;
  /** Class definitions as arrays. */
  classes: number;
  /** Remembered lookup lists. */
  list: number;
  /** Character map tables. */
  cmap: number;
}
type Kind = keyof TableCounts;

const noTables = (): TableCounts => ({ filter: 0, classes: 0, list: 0, cmap: 0 });

/**
 * What the tables of one parse of a font file cost so far, and who holds it: each font book that uses the parse while
 * it runs, and the font memory while it keeps the file. Once neither holds it, its bytes are given back and it makes no
 * further table.
 * @internal
 */
export interface FileAccount {
  /** The number of glyphs of the file, once read; -1 before. */
  glyphs: number;
  bytes: number;
  steps: number;
  lists: number;
  /** Set once a lookup list was refused: no other list is remembered for the file from then on. */
  listsClosed: boolean;
  readonly made: TableCounts;
  readonly refused: TableCounts;
  /** Font books using the parse now. */
  holders: number;
  /** Whether a font memory keeps the file. */
  kept: boolean;
  /** Set once the bytes are given back. */
  closed: boolean;
}

/** The account of each parse, by the parse's `directory`, which every copy of a kept font shares. */
const accounts = new WeakMap<object, FileAccount>();
const totals = { bytes: 0, peakBytes: 0, steps: 0, files: 0, made: noTables(), refused: noTables() };

/** The account of the parse whose `directory` this is, made empty the first time. @internal */
export function accountOf(file: object): FileAccount {
  let account = accounts.get(file);
  if (account === undefined) {
    account = { glyphs: -1, bytes: 0, steps: 0, lists: 0, listsClosed: false, made: noTables(), refused: noTables(), holders: 0, kept: false, closed: false };
    accounts.set(file, account);
    totals.files += 1;
  }
  return account;
}

/** The account of the parse whose `directory` this is, if it has one; for tests. @internal */
export const knownAccount = (file: object): FileAccount | undefined => accounts.get(file);

/** Gives the bytes of an account back once nothing holds it; it makes no table after that. */
const settle = (account: FileAccount): void => {
  if (account.closed || account.holders > 0 || account.kept) return;
  account.closed = true;
  totals.bytes -= account.bytes;
  totals.files -= 1;
};

/** A font book starts to use the parse. @internal */
export const holdFile = (account: FileAccount): void => {
  account.holders += 1;
};
/** A font book that held the parse has ended. @internal */
export const releaseFile = (account: FileAccount): void => {
  account.holders -= 1;
  settle(account);
};
/** A font memory keeps the parse, or has dropped it. @internal */
export const keepFile = (account: FileAccount, kept: boolean): void => {
  account.kept = kept;
  settle(account);
};

/**
 * The tables made and refused so far, the bytes held now by the accounts not yet given back, the most held at once,
 * the steps counted, and the accounts not yet given back. For tests and measurements.
 * @internal
 */
export const lookupTableCounts = (): { bytes: number; peakBytes: number; steps: number; files: number; made: TableCounts; refused: TableCounts } => ({
  bytes: totals.bytes,
  peakBytes: totals.peakBytes,
  steps: totals.steps,
  files: totals.files,
  made: { ...totals.made },
  refused: { ...totals.refused },
});

/** Whether `payload` bytes more, and the charge for the table, fit the file's and the process's bounds. */
const room = (account: FileAccount, payload: number): boolean => {
  if (account.closed) return false;
  const cost = payload + LOOKUP_TABLE_BOUNDS.tableBytes;
  return account.bytes + cost <= LOOKUP_TABLE_BOUNDS.fileBytes && totals.bytes + cost <= LOOKUP_TABLE_BOUNDS.allBytes;
};
const take = (account: FileAccount, kind: Kind, payload: number): void => {
  const cost = payload + LOOKUP_TABLE_BOUNDS.tableBytes;
  account.bytes += cost;
  totals.bytes += cost;
  if (totals.bytes > totals.peakBytes) totals.peakBytes = totals.bytes;
  account.made[kind] += 1;
  totals.made[kind] += 1;
};
const refuse = (account: FileAccount, kind: Kind): null => {
  account.refused[kind] += 1;
  totals.refused[kind] += 1;
  return null;
};
/** Counts `steps`; false once the file's bound is passed. Steps counted for a table that is then refused stay counted. */
const count = (account: FileAccount, steps: number): boolean => {
  account.steps += steps;
  totals.steps += steps;
  return account.steps <= LOOKUP_TABLE_BOUNDS.fileSteps;
};
/** Counts the width of a range: clamped to the number of glyphs, and at least 1. */
const countRange = (account: FileAccount, start: unknown, end: unknown): boolean => {
  const width = typeof start === 'number' && typeof end === 'number' ? end - start + 1 : 1;
  return count(account, width >= 1 ? Math.max(1, Math.min(account.glyphs, width)) : 1);
};

/** fontkit's font object, as far as these tables read it. */
interface FontLike {
  type?: unknown;
  _tables?: { maxp?: { numGlyphs?: unknown } };
  directory?: { tables?: Record<string, { offset?: unknown; length?: unknown } | undefined> };
  stream?: { buffer?: unknown };
}

/**
 * The number of glyphs of the font, without decoding anything fontkit has not: its `maxp` table if fontkit has read
 * it, else for a TrueType or OpenType file the two bytes of it that hold the number. -1 when it cannot be told so (a
 * WOFF or WOFF2 file before fontkit reads `maxp`): no filter and no class table is made then, and they are tried
 * again later. The number only bounds the tables: a glyph at or past it is always looked up as fontkit does.
 */
function glyphCount(account: FileAccount, font: FontLike | undefined): number {
  if (account.glyphs >= 0) return account.glyphs;
  let n: unknown;
  try {
    n = font?._tables?.maxp?.numGlyphs;
    if (n === undefined && font?.type === 'TTF') {
      const record = font.directory?.tables?.maxp;
      const bytes = font.stream?.buffer;
      const at = record?.offset;
      if (bytes instanceof Uint8Array && typeof at === 'number' && typeof record?.length === 'number' && record.length >= 6 && at >= 0 && at + 6 <= bytes.length) {
        n = (bytes[at + 4]! << 8) | bytes[at + 5]!;
      }
    }
  } catch {
    n = undefined;
  }
  if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 65_535) account.glyphs = n;
  return account.glyphs;
}

// ---------------------------------------------------------------------------------------------------------------------
// (a) A lookup is tried at a glyph only if one of its subtables' first coverage holds the glyph.
//
// For every GSUB lookup type (1 to 8, 7 resolved to its extension) and GPOS type (1 to 9, 9 likewise), fontkit's
// `applyLookup` first looks the current glyph up in one coverage and returns false, having changed nothing, when it is
// not there. The union of these first coverages is therefore a filter with the same result. A chaining context of
// format 3 checks its backtrack coverages before its first input coverage: it gets a filter only when each of them is
// a table, so that the check of a glyph the filter passes over could neither throw nor match. A subtable whose first
// coverage cannot be told (another coverage format, another type, a missing table) leaves its lookup without a filter.

/** A coverage table as fontkit decodes it, of a format fontkit reads. */
type Coverage = { version: 1; glyphs: unknown[] } | { version: 2; rangeRecords: { start?: unknown; end?: unknown }[] };
const isCoverage = (value: unknown): value is Coverage => {
  if (typeof value !== 'object' || value === null) return false;
  const coverage = value as { version?: unknown; glyphs?: unknown; rangeRecords?: unknown };
  return (coverage.version === 1 && Array.isArray(coverage.glyphs)) || (coverage.version === 2 && Array.isArray(coverage.rangeRecords));
};
const firstOf = (list: unknown): unknown => (Array.isArray(list) ? list[0] : undefined);
/** Whether every backtrack coverage of a chaining context of format 3 is a table (fontkit checks them first). */
const backtrackChecks = (list: unknown): boolean => Array.isArray(list) && list.every((coverage) => typeof coverage === 'object' && coverage !== null);

/** The coverage fontkit checks the current glyph against first, for a subtable of the given type; else undefined. */
function firstCoverage(gpos: boolean, type: unknown, value: unknown, depth: number): Coverage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const table = value as Record<string, unknown>;
  let coverage: unknown;
  const chaining = (): unknown => (table.version === 3 ? (backtrackChecks(table.backtrackCoverage) ? firstOf(table.inputCoverage) : undefined) : table.coverage);
  const context = (): unknown => (table.version === 3 ? firstOf(table.coverages) : table.coverage);
  if (gpos) {
    switch (type) {
      case 1: case 2: case 3: coverage = table.coverage; break;
      case 4: case 5: coverage = table.markCoverage; break;
      case 6: coverage = table.mark1Coverage; break;
      case 7: coverage = context(); break;
      case 8: coverage = chaining(); break;
      case 9: return depth < 4 ? firstCoverage(gpos, table.lookupType, table.extension, depth + 1) : undefined;
      default: return undefined;
    }
  } else {
    switch (type) {
      case 1: case 2: case 3: case 4: case 8: coverage = table.coverage; break;
      case 5: coverage = context(); break;
      case 6: coverage = chaining(); break;
      case 7: return depth < 4 ? firstCoverage(gpos, table.lookupType, table.extension, depth + 1) : undefined;
      default: return undefined;
    }
  }
  return isCoverage(coverage) ? coverage : undefined;
}

/** The first glyphs of a lookup: a bit for each glyph below `n`. */
interface Filter {
  readonly n: number;
  readonly bits: Uint8Array;
}
/** The filter of each lookup (by fontkit's lookup table), or null: none (cannot be told, or past a bound). */
const filters = new WeakMap<object, Filter | null>();

function filterOf(account: FileAccount, gpos: boolean, lookup: unknown, font: FontLike | undefined, meter: LayoutMeter): Filter | null {
  if (typeof lookup !== 'object' || lookup === null) return null;
  const known = filters.get(lookup);
  if (known !== undefined) return known;
  const steps = account.steps;
  const made = makeFilter(account, gpos, lookup as { lookupType?: unknown; subTables?: unknown }, font);
  // The widths of the ranges it was made from, with the clock.
  meter.tick(1 + account.steps - steps);
  if (made !== undefined) filters.set(lookup, made);
  return made ?? null;
}

/** The filter of a lookup; null for none; undefined when the number of glyphs is not known yet (tried again later). */
function makeFilter(account: FileAccount, gpos: boolean, lookup: { lookupType?: unknown; subTables?: unknown }, font: FontLike | undefined): Filter | null | undefined {
  const subTables = lookup.subTables;
  if (!Array.isArray(subTables)) return null;
  const coverages: Coverage[] = [];
  for (const table of subTables) {
    const coverage = firstCoverage(gpos, lookup.lookupType, table, 0);
    if (coverage === undefined) return null;
    coverages.push(coverage);
  }
  if (account.closed) return null;
  const n = glyphCount(account, font);
  if (n < 0) return undefined;
  const bytes = Math.max(1, Math.ceil(n / 8));
  if (!room(account, bytes)) return refuse(account, 'filter');
  // The cost in steps, before anything is made: each glyph of a list counts 1, each range its width.
  for (const coverage of coverages) {
    if (coverage.version === 1) {
      if (!count(account, Math.max(1, coverage.glyphs.length))) return refuse(account, 'filter');
      continue;
    }
    if (coverage.rangeRecords.length === 0 && !count(account, 1)) return refuse(account, 'filter');
    for (const range of coverage.rangeRecords) if (!countRange(account, range.start, range.end)) return refuse(account, 'filter');
  }
  take(account, 'filter', bytes);
  const bits = new Uint8Array(bytes);
  for (const coverage of coverages) {
    if (coverage.version === 1) {
      for (const id of coverage.glyphs) if (typeof id === 'number' && id >= 0 && id < n && (id | 0) === id) bits[id >> 3]! |= 1 << (id & 7);
      continue;
    }
    for (const { start, end } of coverage.rangeRecords) {
      if (typeof start !== 'number' || typeof end !== 'number') continue;
      const last = Math.min(Math.floor(end), n - 1);
      for (let id = Math.max(0, Math.ceil(start)); id <= last; id += 1) bits[id >> 3]! |= 1 << (id & 7);
    }
  }
  return { n, bits };
}

// ---------------------------------------------------------------------------------------------------------------------
// (b) Lookup lists remembered by language system (a table's own object), variation, tags and exclusions: fontkit's
// `lookupsForFeatures` reads nothing else (the features of the language system and the lookup list of the table).

/** The lists remembered for each language system, by their key. */
const lists = new WeakMap<object, Map<string, unknown>>();

// ---------------------------------------------------------------------------------------------------------------------
// (c) A class definition of format 2 as an array over its glyph range, up to the number of glyphs: the first range
// holding a glyph gives its class, as in fontkit's loop; a glyph outside every range has class 0, as there; a glyph
// past the array but within a range is looked up by fontkit's loop.

interface Classes {
  readonly lo: number;
  readonly hi: number;
  readonly values: Uint16Array;
}
const classTables = new WeakMap<object, Classes | null>();

/** The array of a class definition; null for none; undefined when the number of glyphs is not known yet. */
function makeClasses(account: FileAccount, records: unknown, font: FontLike | undefined): Classes | null | undefined {
  if (!Array.isArray(records) || account.closed) return null;
  const n = glyphCount(account, font);
  if (n < 0) return undefined;
  let lo = Infinity;
  let hi = -Infinity;
  for (const record of records as unknown[]) {
    if (typeof record !== 'object' || record === null) return null;
    const { start, end, class: value } = record as { start?: unknown; end?: unknown; class?: unknown };
    if (typeof start !== 'number' || typeof end !== 'number' || typeof value !== 'number') return null;
    if (!countRange(account, start, end)) return refuse(account, 'classes');
    if (start < lo) lo = start;
    if (end > hi) hi = end;
  }
  lo = Math.max(0, Math.ceil(lo));
  const top = Math.min(Math.floor(hi), n - 1);
  if (!(top >= lo)) return null;
  const bytes = 2 * (top - lo + 1);
  if (!room(account, bytes)) return refuse(account, 'classes');
  take(account, 'classes', bytes);
  const values = new Uint16Array(top - lo + 1);
  // Filled from the last range to the first, so that the first range holding a glyph gives its class.
  for (let k = records.length - 1; k >= 0; k -= 1) {
    const { start, end, class: value } = records[k] as { start: number; end: number; class: number };
    const last = Math.min(Math.floor(end), top);
    for (let id = Math.max(Math.ceil(start), lo); id <= last; id += 1) values[id - lo] = value;
  }
  return { lo, hi, values };
}

// ---------------------------------------------------------------------------------------------------------------------
// The replaced methods of one OpenType processor (fontkit's GSUB or GPOS processor of one font object).

/** fontkit's glyph iterator (`src/opentype/GlyphIterator.js`), as far as the loop uses it. */
export interface GlyphIterator {
  index: number;
  readonly cur: { features: object; id: number };
  reset(options: unknown, index: number, markFilteringSet: unknown): void;
  move(direction: number): unknown;
}
/** fontkit's OpenType processor (`src/opentype/OTProcessor.js`), as far as the replaced methods use it. */
interface Processor {
  font?: FontLike;
  glyphs: unknown[];
  positions: unknown;
  glyphIterator: GlyphIterator;
  currentFeature: unknown;
  language: unknown;
  variationsIndex: unknown;
  isReverseLookup(lookup: unknown): boolean;
  getMarkFilteringSet(lookup: unknown): unknown;
  applyLookup(lookupType: unknown, table: unknown): boolean;
}
type ApplyLookups = (this: Processor, lookups: Iterable<{ feature: string; lookup: unknown }>, glyphs: unknown[], positions: unknown) => void;
export type { LayoutMeter };
type LookupsForFeatures = (this: unknown, userFeatures?: unknown[], exclude?: unknown[]) => unknown;
type GetClassID = (this: unknown, glyph: number, classDef: unknown) => number;

/** fontkit's `getClassID` over the ranges of a class definition (`original`), counted by the ranges it may look through. */
function lookedThrough(meter: LayoutMeter, original: { getClassID: GetClassID }, self: unknown, glyph: number, classDef: unknown): number {
  const records = (classDef as { classRangeRecord?: unknown }).classRangeRecord;
  meter.add(1 + (Array.isArray(records) ? records.length : 0));
  return original.getClassID.call(self, glyph, classDef);
}

/** The lookups fontkit's `lookupsForFeatures` goes through for these features, each compared with every exclusion. */
function listedLookups(self: unknown, userFeatures: unknown, exclude: unknown): number {
  const features = (self as { features?: Record<string, { lookupListIndexes?: unknown } | undefined> }).features;
  let entries = 0;
  if (Array.isArray(userFeatures) && typeof features === 'object' && features !== null) {
    for (const tag of userFeatures) {
      const indexes = typeof tag === 'string' && Object.hasOwn(features, tag) ? features[tag]?.lookupListIndexes : undefined;
      if (Array.isArray(indexes)) entries += indexes.length;
    }
  }
  return 1 + entries * (1 + (Array.isArray(exclude) ? exclude.length : 0));
}

/**
 * The methods to put on one GSUB (`gpos` false) or GPOS processor of a font object whose parse `account` counts:
 * `applyLookups`, fontkit's loop with the filter; `lookupsForFeatures`, fontkit's own (`original`) remembered;
 * `getClassID`, fontkit's own (`original`) with the arrays; and the copies of `applyLookup`, `applyLookupList`,
 * `coverageIndex` and `match` (`counted.ts`). Each counts its work into `meter`. `Iterator` is fontkit's glyph
 * iterator, `GlyphInfo` its glyph info class.
 * @internal
 */
export function processorMethods(
  account: FileAccount,
  gpos: boolean,
  Iterator: new (glyphs: unknown[]) => GlyphIterator,
  original: { lookupsForFeatures: LookupsForFeatures; getClassID: GetClassID },
  meter: LayoutMeter,
  GlyphInfo: Parameters<typeof countedMethods>[2],
): { applyLookups: ApplyLookups; lookupsForFeatures: LookupsForFeatures; getClassID: GetClassID } & ReturnType<typeof countedMethods> {
  const tries = countedTries(meter, gpos, GlyphInfo);
  return {
    ...countedMethods(meter, gpos, GlyphInfo),
    // fontkit 3.0.0's `OTProcessor.applyLookups`, line for line, with the filter and the counts: each glyph passed over
    // is a step, each glyph a lookup is tried at another.
    applyLookups(lookups, glyphs, positions) {
      this.glyphs = glyphs;
      this.positions = positions;
      this.glyphIterator = new Iterator(glyphs);
      for (const { feature, lookup } of lookups) {
        tries.pass();
        this.currentFeature = feature;
        const direction = this.isReverseLookup(lookup) ? -1 : 1;
        const startIndex = direction === -1 ? glyphs.length - 1 : 0;
        countMarkSet(this as never, lookup as never, meter);
        this.glyphIterator.reset((lookup as { flags: unknown }).flags, startIndex, this.getMarkFilteringSet(lookup));
        const first = filterOf(account, gpos, lookup, this.font, meter);
        const length = glyphs.length;
        meter.add(1 + length);
        // The glyphs the lookup is tried at, counted when the pass is done (each try counts its own work as it goes).
        let tried = 0;
        while (this.glyphIterator.index >= 0 && this.glyphIterator.index < glyphs.length) {
          const cur = this.glyphIterator.cur;
          if (feature in cur.features) {
            const id = cur.id;
            // A glyph the filter does not cover (a number at or past its glyphs) is tried, as fontkit does.
            if (first === null || !(id >= 0 && id < first.n && (id | 0) === id) || (first.bits[id >> 3]! & (1 << (id & 7))) !== 0) {
              tried += 1;
              const { lookupType, subTables } = lookup as { lookupType: unknown; subTables: Iterable<unknown> };
              tries.begin();
              for (const table of subTables) if (this.applyLookup(lookupType, table)) break;
              tries.end();
            }
          }
          this.glyphIterator.move(direction);
        }
        // Glyphs the lookup made, passed over too.
        meter.add(tried + (glyphs.length > length ? glyphs.length - length : 0));
      }
    },

    lookupsForFeatures(userFeatures = [], exclude) {
      const self = this as Processor;
      const language = self.language;
      if (typeof language !== 'object' || language === null) {
        meter.add(listedLookups(this, userFeatures, exclude));
        return original.lookupsForFeatures.call(this, userFeatures, exclude);
      }
      const key = JSON.stringify([self.variationsIndex, userFeatures, exclude ?? null]);
      let known = lists.get(language);
      const list = known?.get(key);
      if (list !== undefined) return list;
      meter.add(listedLookups(this, userFeatures, exclude));
      const lookups = original.lookupsForFeatures.call(this, userFeatures, exclude);
      // Once a list was refused, the lists remembered before are used and no other is remembered.
      if (!Array.isArray(lookups) || account.closed || account.listsClosed) return lookups;
      const bytes = lookups.length * LOOKUP_TABLE_BOUNDS.listEntryBytes;
      if (account.lists >= LOOKUP_TABLE_BOUNDS.fileLists || !room(account, bytes)) {
        account.listsClosed = true;
        refuse(account, 'list');
        return lookups;
      }
      account.lists += 1;
      take(account, 'list', bytes);
      if (known === undefined) lists.set(language, (known = new Map()));
      known.set(key, lookups);
      return lookups;
    },

    getClassID(glyph, classDef) {
      if (typeof classDef !== 'object' || classDef === null || (classDef as { version?: unknown }).version !== 2) {
        meter.add(1);
        return original.getClassID.call(this, glyph, classDef);
      }
      let table = classTables.get(classDef);
      if (table === undefined) {
        const steps = account.steps;
        const made = makeClasses(account, (classDef as { classRangeRecord?: unknown }).classRangeRecord, (this as Processor).font);
        meter.tick(1 + account.steps - steps);
        if (made === undefined) return lookedThrough(meter, original, this, glyph, classDef);
        classTables.set(classDef, (table = made));
      }
      if (table === null) return lookedThrough(meter, original, this, glyph, classDef);
      const i = glyph - table.lo;
      meter.add(1);
      if (i >= 0 && i < table.values.length && (i | 0) === i) return table.values[i]!;
      if (glyph < table.lo || glyph > table.hi) return 0;
      return lookedThrough(meter, original, this, glyph, classDef);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// (d) The glyph of a code point below U+10000 without a variation selector, remembered for each character map
// subtable in 65,536 entries of 2 bytes: the glyph + 1, 0 while not known. fontkit's `_lookupCode` reads nothing but
// the subtable. A result that is not a glyph number below 65,535, and an error, are not kept.

/** fontkit's character map processor (`src/CmapProcessor.js`), as far as the lookup reads it. */
interface CmapLike {
  cmap?: unknown;
  encoding?: unknown;
}
const cmapTables = new WeakMap<object, Uint16Array | null>();

/**
 * `lookup` for the character map processor of a font object whose parse `account` counts; `original` is fontkit's.
 * @internal
 */
export function cmapLookup(
  account: FileAccount,
  original: (this: unknown, codePoint: number, variationSelector?: number) => unknown,
): (this: CmapLike, codePoint: number, variationSelector?: number) => unknown {
  return function lookup(codePoint, variationSelector) {
    const cmap = this.cmap;
    if (variationSelector || this.encoding || typeof cmap !== 'object' || cmap === null || !(codePoint >= 0 && codePoint < 65_536) || (codePoint | 0) !== codePoint) {
      return original.call(this, codePoint, variationSelector);
    }
    let table = cmapTables.get(cmap);
    if (table === undefined) {
      if (room(account, LOOKUP_TABLE_BOUNDS.cmapBytes)) {
        take(account, 'cmap', LOOKUP_TABLE_BOUNDS.cmapBytes);
        table = new Uint16Array(65_536);
      } else table = refuse(account, 'cmap');
      cmapTables.set(cmap, table);
    }
    if (table === null) return original.call(this, codePoint, variationSelector);
    const known = table[codePoint]!;
    if (known !== 0) return known - 1;
    const glyph = original.call(this, codePoint, variationSelector);
    if (typeof glyph === 'number' && glyph >= 0 && glyph < 65_535 && (glyph | 0) === glyph) table[codePoint] = glyph + 1;
    return glyph;
  };
}
