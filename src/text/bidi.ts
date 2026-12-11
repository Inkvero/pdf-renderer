// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The Unicode Bidirectional Algorithm (UAX #9) for a left-to-right paragraph. The embedding levels come from
// an implementation of rules P1 to I2 behind `ParagraphLevels` (the copied bidi-js source, `bidi-levels.ts`);
// the order of a line (rules L1 and L2) is computed here from those levels.

import { vendoredLevels } from './bidi-levels.ts';

/** The embedding levels of left-to-right paragraphs. */
export interface ParagraphLevels {
  /**
   * The resolved embedding level of each UTF-16 code unit of `text`, by rules P1 to I2 of UAX #9 with the
   * paragraph level 0 for every paragraph. A paragraph separator (Bidi_Class B, a newline among them) ends a
   * paragraph (rule P1). The two code units of a character outside the BMP have the same level. A character
   * that rule X9 removes (an explicit formatting character or one of class BN) has some level that callers do
   * not use. `checkpoint` may throw to stop; an implementation calls it at least before and after its work (the
   * copied one computes a paragraph in one call, bounded by `MAX_BIDI_PARAGRAPH`).
   */
  levels(text: string, checkpoint: () => void): Uint8Array;
  /** The Bidi_Mirroring_Glyph of a code point, or `undefined` when it has none. */
  mirror(codePoint: number): number | undefined;
}

let current: ParagraphLevels | undefined = vendoredLevels;

/** The implementation in use. Without one (only in tests), an internal error: nothing is laid out without levels. */
export function paragraphLevels(): ParagraphLevels {
  if (current === undefined) throw new Error('internal error: no implementation of the bidirectional algorithm');
  return current;
}

/**
 * Replaces the implementation and returns the one before, for tests.
 * @internal
 */
export function useParagraphLevels(next: ParagraphLevels | undefined): ParagraphLevels | undefined {
  const before = current;
  current = next;
  return before;
}

/** Bidi_Class WS. */
// oxlint-disable-next-line no-control-regex -- form feed is of the class
const WHITE_SPACE = /[\u000c \u1680\u2000-\u200a\u2028\u205f\u3000]/;
/** Bidi_Class S and B. */
// oxlint-disable-next-line no-control-regex -- tab, line feed and the other separators are control characters
const SEPARATOR = /[\u0009\u000b\u001f\u000a\u000d\u001c-\u001e\u0085\u2029]/;
/** The isolate formatting characters LRI, RLI, FSI and PDI. */
const ISOLATE = /[\u2066-\u2069]/;
/**
 * Characters that rule X9 removes: the embedding and override characters LRE, RLE, PDF, LRO and RLO, and the
 * characters of class BN this library lets through (soft hyphen, zero-width space, joiners, word joiner).
 */
export const REMOVED_BY_X9: RegExp = /[\u202a-\u202e\u00ad\u200b-\u200d\u2060\ufeff]/;

/**
 * Rule L1 for the line [start, end) of `text`: its levels, with the level of every segment or paragraph
 * separator, and of every sequence of white space and isolate formatting characters before one or at the end
 * of the line, reset to the paragraph level 0. A character removed by X9 inside such a sequence goes with it.
 * The result has one entry per code unit of the line.
 */
export function lineLevels(text: string, levels: ArrayLike<number>, start: number, end: number, checkpoint: () => void = () => {}): Uint8Array {
  const out = new Uint8Array(end - start);
  for (let i = start; i < end; i += 1) out[i - start] = levels[i]!;
  // From the end backwards: inside a trailing sequence until a character that is none of these.
  let trailing = true;
  for (let i = end - 1; i >= start; i -= 1) {
    if ((i & 1023) === 0) checkpoint();
    const ch = text[i]!;
    if (SEPARATOR.test(ch)) {
      out[i - start] = 0;
      trailing = true;
    } else if (WHITE_SPACE.test(ch) || ISOLATE.test(ch) || REMOVED_BY_X9.test(ch)) {
      if (trailing) out[i - start] = 0;
    } else {
      trailing = false;
    }
  }
  return out;
}

/**
 * Rule L2: the order in which the units of a line are shown, left to right, as indices into `levels`. From the
 * highest level down to the lowest odd level, every maximal sequence at that level or higher is reversed.
 * `levels` may hold the levels of characters or of larger units (pieces of a line) alike.
 */
export function visualOrder(levels: ArrayLike<number>, checkpoint: () => void = () => {}): number[] {
  const order = Array.from({ length: levels.length }, (_, i) => i);
  let highest = 0;
  let lowestOdd = Infinity;
  for (let i = 0; i < levels.length; i += 1) {
    const level = levels[i]!;
    if (level > highest) highest = level;
    if (level % 2 === 1 && level < lowestOdd) lowestOdd = level;
  }
  for (let level = highest; level >= lowestOdd; level -= 1) {
    checkpoint();
    for (let i = 0; i < order.length; ) {
      if (levels[order[i]!]! < level) {
        i += 1;
        continue;
      }
      let j = i;
      while (j < order.length && levels[order[j]!]! >= level) j += 1;
      for (let a = i, b = j - 1; a < b; a += 1, b -= 1) [order[a], order[b]] = [order[b]!, order[a]!];
      i = j;
    }
  }
  return order;
}
