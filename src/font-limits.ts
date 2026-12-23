// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The bounds a font file is read and laid out within (the reader, the glyph checks, the container, the work of text
// layout), what each thing read is counted for, and the counts a measuring host can have written out.

/** What each thing the reader sees is counted for, in bytes of the memory it may make the font library hold. */
export const CHARGES: Readonly<{
  number: number;
  copy: number;
  copyByte: number;
  position: number;
  programNumber: number;
  glyphCFF: number;
  glyphSimple: number;
  glyphOther: number;
  glyphEntries: number;
  glyphIdSlot: number;
  pathCommand: number;
  timesGPOS: number;
  timesGDEF: number;
  timesCFF: number;
  subroutine: number;
  subroutineMap: number;
  subroutineKey: number;
  subroutineMapAsMade: number;
  subroutineSlot: number;
  setEntry: number;
  fixed: number;
  budget: number;
  budgetFloor: number;
}> = Object.freeze({
  /** A number read while a table is decoded: an array slot or a field. */
  number: 16,
  /** A string or a byte range: the copy. */
  copy: 48,
  copyByte: 2,
  /** `pos` asked for while a table is decoded: a struct or array begun, a field ended, a pointer followed. */
  position: 40,
  /** A number read while a glyph program runs. */
  programNumber: 16,
  /**
   * A glyph object made, by kind, with what is added to it later counted when it is made (its metrics, and the box of a
   * CFF glyph) and the array of its characters; then 16 bytes a character. CFF; TrueType with an outline of its own;
   * other TrueType (made of parts, or empty).
   */
  glyphCFF: 1_304,
  glyphSimple: 776,
  glyphOther: 712,
  /**
   * The entries a glyph object made takes in what the library keeps by glyph while it reads a font (the glyphs counted,
   * the checks of their programs, their outlines): as the tables they are in hold them, up to twice that as they double.
   */
  glyphEntries: 192,
  /**
   * Each glyph id up to the highest one a glyph object was made for, and 14 more for the first entries: what the stores
   * kept by glyph id hold (the checks of the glyphs, the font library's glyphs, the subset's map), each entry of each
   * store taken with what it grows by, half again.
   */
  glyphIdSlot: 36,
  /** A path command of a glyph's path while the path is alive. */
  pathCommand: 300,
  /** What numbers and positions of these tables count for more than elsewhere: their structs are larger. */
  timesGPOS: 2.8,
  timesGDEF: 2.2,
  timesCFF: 3.3,
  /** A subroutine of a font or of one of its font dicts in use: embedding makes an array for each, used or not. */
  subroutine: 300,
  /**
   * Each of the two maps of the subroutines its program called that a CFF glyph object keeps once its path is made (the
   * subset reads them), kept by key, and each key in it.
   */
  subroutineMap: 256,
  subroutineKey: 80,
  /** The same maps where they are not trimmed, as fontkit makes them, and each number up to the highest key in them. */
  subroutineMapAsMade: 192,
  subroutineSlot: 16,
  /** A glyph id of a mark set. */
  setEntry: 40,
  /** What a font holds besides what is counted of its tables: its objects and the directory; its bytes come on top. */
  fixed: 1_048_576,
  /**
   * The memory the fonts of one render may be counted for: `budget` times `maxInputBytes`, and never less than
   * `budgetFloor` bytes, so that a low input limit does not refuse a font every render with a larger limit reads.
   */
  budget: 32,
  budgetFloor: 256_000_000,
});

/**
 * What V8 keeps for each kind of object the font library makes from a font's tables, in bytes (`table-memory.ts`), the
 * largest of Node 22, 24 and 26: what the fonts of a render are counted for.
 * - A struct: `struct` with no field, and `structFields` + `slot` × (fields + 2) more with any; with `manyFields` fields
 *   or more, the hidden ones counted, a dictionary: `fieldDictionary` + `fieldDictionarySlot` × its capacity (a power of
 *   two at least 1.5 times its fields). One that holds lazy pointers is a dictionary however many fields it has:
 *   `accessorDictionary` + `fieldDictionarySlot` × its capacity (at least `accessorDictionaryCapacity`), and
 *   `lazyPointer` each. A number that may not be a small integer (of 32 bits, or with a fraction): `heapNumber` more.
 * - An object the font library builds itself, its keys from the file (the names of a name table, the features of GSUB
 *   and GPOS by tag): as a struct with no hidden field; with `manyFields` keys or more, each key a string as well. Its
 *   keys that are indexes are items, kept as the cache of a lazy list is.
 * - A value record of a positioning table (a dictionary): `valueRecord` + `valueRecordField` a field.
 * - An array made by pushing: `array` + `slot` × its capacity, or `emptyArray` with no item; `arrayFields` more when the
 *   decoder hides its fields on it (an array read with its count in front).
 * - The cache of a lazy list, with `cacheMarks` for what is noted of it on the list: `cache` + `slot` × its capacity,
 *   or, once an item lands `cacheGap` past it, a dictionary: `dictionary` + `fieldDictionarySlot` × its capacity;
 *   `cacheAgain` more once it is, or may be, a store again. An item kept under a name that is no index: the name, and `cacheName`
 *   for each of the first 19 (and once more), then a dictionary of fields.
 * - A string: `string` + its length (twice that when a character is above U+00FF), rounded up to 8.
 */
export const TABLE_SIZES: Readonly<{
  struct: number;
  structFields: number;
  slot: number;
  valueRecord: number;
  valueRecordField: number;
  manyFields: number;
  fieldDictionary: number;
  fieldDictionarySlot: number;
  accessorDictionary: number;
  accessorDictionaryCapacity: number;
  lazyPointer: number;
  array: number;
  emptyArray: number;
  arrayFields: number;
  cache: number;
  cacheGap: number;
  cacheSmall: number;
  cacheAgain: number;
  cacheMarks: number;
  cacheName: number;
  dictionary: number;
  metItems: number;
  metItem: number;
  foundSlot: number;
  layoutList: number;
  layoutItem: number;
  lookupWeight: number;
  lazyList: number;
  lazyContext: number;
  byteView: number;
  function: number;
  heapNumber: number;
  string: number;
  indexEntry: number;
  stateMachine: number;
  runGlyph: number;
}> = Object.freeze({
  struct: 56,
  structFields: 16,
  slot: 8,
  valueRecord: 480,
  valueRecordField: 24,
  manyFields: 20,
  fieldDictionary: 96,
  fieldDictionarySlot: 24,
  accessorDictionary: 232,
  accessorDictionaryCapacity: 16,
  /** A lazy pointer: the getter the decoder makes, with what it keeps, and the counting accessor put in its place. */
  lazyPointer: 392,
  array: 48,
  emptyArray: 32,
  arrayFields: 64,
  cache: 16,
  /** How far past its capacity a store may land and the cache still grows; further, it becomes a dictionary. */
  cacheGap: 1_024,
  /** The capacity up to which a cache stays a store, however few items it holds. */
  cacheSmall: 500,
  cacheAgain: 128,
  cacheMarks: 40,
  cacheName: 112,
  dictionary: 48,
  /** The weak set a list keeps of the objects its door counted, and each object in it. */
  metItems: 96,
  metItem: 48,
  /** The most the slot of one item takes, in a dictionary or in the store one becomes. */
  foundSlot: 216,
  /** What counts the work of a list of a subtable, each of its items gone through, and what one use of a lookup costs. */
  layoutList: 480,
  layoutItem: 56,
  lookupWeight: 64,
  /**
   * A lazy list (restructure's or fontkit's unbounded one) before any item, with the own property that counts its items,
   * and the context object one may make.
   */
  lazyList: 120,
  lazyContext: 56,
  byteView: 96,
  function: 64,
  /** A number that is not a small integer. */
  heapNumber: 16,
  string: 16,
  /** An entry of a CFF INDEX of no type: its offset and length, with the slot that holds it (V8 holds 40 and 8 to 12). */
  indexEntry: 48,
  /** What the font library keeps for each subtable of a morx table it runs. */
  stateMachine: 256,
  /** What the layout engine of a font object keeps of its last run, a glyph, until its next run. */
  runGlyph: 512,
});

/** The bounds. Those of the layout of text (`nesting` to `classRanges`) are enforced while `ENFORCE_LAYOUT` is set. */
export const CAPS: Readonly<{
  tables: number;
  readsPerByte: number;
  readsBase: number;
  kernSubtables: number;
  programDepth: number;
  programStack: number;
  programOperators: number;
  pointsTimesContours: number;
  compositeDepth: number;
  compositePoints: number;
  nesting: number;
  runGlyphsPerCharacter: number;
  runGlyphsBase: number;
  runGlyphs: number;
  stepsPerCharacter: number;
  markSetWidth: number;
  markDistances: number;
  classRanges: number;
  clockSteps: number;
}> = Object.freeze({
  tables: 64,
  readsPerByte: 8,
  readsBase: 4096,
  kernSubtables: 64,
  programDepth: 10,
  programStack: 48,
  programOperators: 65_536,
  pointsTimesContours: 150_000_000,
  compositeDepth: 16,
  compositePoints: 65_535,
  /** Lists of lookups a context calls, one inside the other. */
  nesting: 16,
  /** Glyphs of a run: 16 a character and 64, at most `runGlyphs` (or the characters, if more). */
  runGlyphsPerCharacter: 16,
  runGlyphsBase: 64,
  runGlyphs: 16_384,
  /** Counted steps of layout a character of the run (and 16 more characters). */
  stepsPerCharacter: 2_000_000,
  /** Glyphs of one set of marks; the distances of the marks of a run to what they are placed on, together. */
  markSetWidth: 262_144,
  markDistances: 50_000_000,
  /** Ranges of the glyph classes and the mark attachment classes of a font, together: each glyph is looked up among them. */
  classRanges: 2_048,
  /** Counted steps of layout between two looks at the clock, at most. */
  clockSteps: 262_144,
});

/** Whether the bounds of the layout of text refuse a run that passes them; else they are counted only. */
export const ENFORCE_LAYOUT = true;

/**
 * Replaced when the package is built: `false` in the published build, which then has no counting mode at all (the code
 * below folds away). Only a measuring build, made from the same source with `true`, has it. Left undefined (as when
 * the source runs as it is) it counts as `false`.
 */
declare const __FONT_COUNTS__: boolean | undefined;
const COUNTING: boolean = typeof __FONT_COUNTS__ !== 'undefined' && __FONT_COUNTS__ === true;

/**
 * What a measuring build reads: an object a host sets as `globalThis.__fontCounts` before a render. In a measuring
 * build alone (`COUNTING`), while it is set, every count is written into it (the largest value seen of each, and the
 * tables of the last render) and **no bound refuses anything** (counting mode); the clock is still read. Each field
 * is the largest value seen since the object was set. The published build ignores it.
 */
export interface FontCounts {
  /** Per table of each font of the last render, by `family/tag`: numbers read, positions asked, bytes copied, length. */
  tables?: Record<string, { reads: number; positions: number; copied: number; programReads: number; length: number }>;
  /** The charge of the last render when it ended, the part of it that is glyph programs and sets, and its budget. */
  charge?: number;
  programs?: number;
  budget?: number;
  /** Renders that were done again on fonts read for them alone (a count kept on a shared font passed a bound). */
  secondRuns?: number;
  /** Books of a text checker opened again because what its checks made of the fonts passed half of their budget. */
  checkerReopened?: number;
  /** Reads of a font table that no render or checker was counting (outside `FontSession.enter`). */
  outsideReads?: number;
  /** Reads of one table over its length: the largest ratio of `reads` to `readsPerByte * length + readsBase`. */
  readsOverCap?: number;
  nesting?: number;
  runGlyphs?: number;
  /** Run glyphs over the bound of the run (1 is at the bound). */
  runGlyphsOverCap?: number;
  stepsPerCharacter?: number;
  steps?: number;
  kern?: number;
  markSetWidth?: number;
  markDistances?: number;
  sequence?: number;
  classRanges?: number;
  operators?: number;
  depth?: number;
  stack?: number;
  pointsTimesContours?: number;
  compositeDepth?: number;
  compositePoints?: number;
  /** Layouts whose processors were counted by the copied code, by the fallback meter, or of Apple's tables. */
  layoutsCopied?: number;
  layoutsFallback?: number;
  layoutsApple?: number;
  /**
   * Called just before a render or a check lets the outlines it kept go: with what they are counted for, why (`end`: the
   * render or check ended; `cap`: they passed their bound; `memory`: before a refusal for memory) and how many there are.
   */
  outlinesGiven?: (bytes: number, reason: OutlinesGiven, outlines: number) => void;
}

/** Why the outlines a render kept are let go. */
export type OutlinesGiven = 'end' | 'cap' | 'memory';

/** The counts object while counting mode is on, else `undefined`. */
export const counts = (): FontCounts | undefined => {
  if (!COUNTING) return undefined;
  const seen = (globalThis as { __fontCounts?: unknown }).__fontCounts;
  return typeof seen === 'object' && seen !== null ? (seen as FontCounts) : undefined;
};

/** Whether a bound refuses what passes it: never in counting mode. */
export const enforced = (): boolean => counts() === undefined;

type Largest = Exclude<keyof FontCounts, 'tables' | 'outlinesGiven'>;
/** Notes the largest value seen, in counting mode. */
export const most = (key: Largest, value: number): void => {
  const seen = counts();
  if (seen && !(seen[key]! >= value)) seen[key] = value;
};
/** Adds to a count, in counting mode. */
export const tally = (key: Largest, value = 1): void => {
  const seen = counts();
  if (seen) seen[key] = (seen[key] ?? 0) + value;
};
