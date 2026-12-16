// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { Face, FontBook, Shaping } from '../fonts.ts';
import type { NeutralScript } from '../text/neutral-script.ts';
import type { Run } from '../text/lines.ts';

/**
 * How page tokens are measured in headers and footers once the page count is known: a page count as the count, a
 * page number as the widest of the numbers from 1 to the count. Each is measured with the same call, face, size,
 * features, shaping and script that pagination uses to place the drawn number again (`resolveTokens`), so no number
 * the document prints is wider than its placeholder.
 */
export interface TokenReserve {
  /** The page count. */
  count: number;
  /** The most digits a placeholder has: those of the count. */
  longest: number;
  /** The placeholder of a page token run, measured with `shaping` and `script` (see `BreakOptions.tokenText`). */
  text(run: Run, shaping: Shaping | undefined, script: NeutralScript | undefined): string;
}

/**
 * A reserve for `count` pages. The widest page number is found by measuring every number from 1 to `count`, once per
 * face, size, features, shaping and script in one render; `checkpoint` is called for every number. The first of
 * equally wide numbers is taken.
 */
export function createTokenReserve(count: number, book: FontBook, checkpoint: () => void): TokenReserve {
  const countText = String(count);
  const widest = new Map<Face, Map<string, string>>();
  return {
    count,
    longest: countText.length,
    text(run, shaping, script) {
      if (run.token !== 'pageNumber') return countText;
      // What the width of a number depends on, as the font book tells measurements apart (the level of a shaping
      // does not change a width).
      // The first number measured is one digit.
      const own = book.ownFeatures(run.face, run.features, 1);
      const key = `${run.size}\0${JSON.stringify(own)}\0${shaping ? `${shaping.script ?? ''}\0${shaping.direction}` : `=${script ?? ''}`}`;
      let byFace = widest.get(run.face);
      if (byFace === undefined) {
        byFace = new Map();
        widest.set(run.face, byFace);
      }
      const known = byFace.get(key);
      if (known !== undefined) return known;
      let best = '1';
      let bestWidth = -Infinity;
      for (let n = 1; n <= count; n += 1) {
        checkpoint();
        const text = String(n);
        const width = book.measure(run.face, text, run.size, run.features, shaping, script);
        if (width > bestWidth) {
          best = text;
          bestWidth = width;
        }
      }
      byFace.set(key, best);
      return best;
    },
  };
}
