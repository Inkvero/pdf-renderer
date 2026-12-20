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
}

/** The counts object while counting mode is on, else `undefined`. */
export const counts = (): FontCounts | undefined => {
  if (!COUNTING) return undefined;
  const seen = (globalThis as { __fontCounts?: unknown }).__fontCounts;
  return typeof seen === 'object' && seen !== null ? (seen as FontCounts) : undefined;
};

/** Whether a bound refuses what passes it: never in counting mode. */
export const enforced = (): boolean => counts() === undefined;

type Largest = Exclude<keyof FontCounts, 'tables'>;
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
