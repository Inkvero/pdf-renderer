// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Written for this library, not part of the copied bidi-js source beside it: the types of the two functions
// of `index.js` that `src/text/bidi-levels.ts` uses.

/** The embedding levels of a text, one per UTF-16 code unit, and its paragraphs. */
export interface EmbeddingLevelsResult {
  levels: Uint8Array;
  paragraphs: { start: number; end: number; level: number }[];
}

/** Rules P1 to I2 of UAX #9; `baseDirection` `'ltr'` gives every paragraph the level 0. */
export function getEmbeddingLevels(string: string, baseDirection?: 'ltr' | 'rtl' | 'auto'): EmbeddingLevelsResult;

/** The Bidi_Mirroring_Glyph of a character, or `null`. */
export function getMirroredCharacter(char: string): string | null;
