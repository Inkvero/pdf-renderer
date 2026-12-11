// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A stand-in for the bidirectional algorithm, for the tests that check what the library does with levels. It
// knows the levels of the sample lines (`bidi-lines.ts`) and of text made only of Hebrew letters and spaces,
// and refuses anything else. Installed only where no implementation is in place.

import { paragraphLevels, useParagraphLevels } from '../../src/text/bidi.ts';
import type { ParagraphLevels } from '../../src/text/bidi.ts';
import { SAMPLE_LINES, textOf } from './bidi-lines.ts';

const KNOWN = new Map(SAMPLE_LINES.map((line) => [textOf(line), Uint8Array.from(line.levels.split(',').map(Number))]));

/** Pairs of mirrored characters used by the sample lines and the tests. */
const MIRRORED = new Map<number, number>();
for (const [a, b] of ['()', '[]', '{}', '<>', '\u00ab\u00bb', '\u2039\u203a']) {
  MIRRORED.set(a!.codePointAt(0)!, b!.codePointAt(0)!);
  MIRRORED.set(b!.codePointAt(0)!, a!.codePointAt(0)!);
}

const HEBREW_AND_SPACES = /^[\u05d0-\u05ea ]*$/;

/**
 * Levels of text made only of Hebrew letters and spaces, for a left-to-right paragraph: a letter is at level
 * 1, and so is a space between two letters (rule N1); a space at the start or the end is between a letter and
 * the paragraph's own direction and gets the paragraph level 0 (rule N2).
 */
const hebrewOnly = (text: string): Uint8Array => {
  const levels = new Uint8Array(text.length);
  const first = text.search(/[^ ]/);
  const last = text.length - 1 - [...text].reverse().join('').search(/[^ ]/);
  if (first === -1) return levels;
  for (let i = first; i <= last; i += 1) levels[i] = 1;
  return levels;
};

export const sampleLevels: ParagraphLevels = {
  levels(text, checkpoint) {
    checkpoint();
    const known = KNOWN.get(text);
    if (known) return known.slice();
    if (HEBREW_AND_SPACES.test(text)) return hebrewOnly(text);
    throw new Error(`the test stand-in knows no levels for ${JSON.stringify(text.slice(0, 60))}`);
  },
  mirror: (codePoint) => MIRRORED.get(codePoint),
};

/** Installs the stand-in when no implementation is in place; returns what puts the state back. */
export function withLevels(): () => void {
  try {
    paragraphLevels();
    return () => {};
  } catch {
    const before = useParagraphLevels(sampleLevels);
    return () => {
      useParagraphLevels(before);
    };
  }
}
