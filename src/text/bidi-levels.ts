// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { getEmbeddingLevels, getMirroredCharacter } from '../vendor/bidi-js/index.js';
import type { ParagraphLevels } from './bidi.ts';

/**
 * The embedding levels of left-to-right paragraphs from the copied bidi-js source (`src/vendor/bidi-js`, UAX #9
 * with the data of Unicode 13). Every paragraph gets the level 0. The text is computed in one call, which
 * holds no checkpoint of its own: it is bounded by `MAX_BIDI_PARAGRAPH` (65,536 code units), checked before,
 * and `checkpoint` is called before and after it.
 */
export const vendoredLevels: ParagraphLevels = {
  levels(text, checkpoint) {
    checkpoint();
    const { levels } = getEmbeddingLevels(text, 'ltr');
    checkpoint();
    return levels;
  },
  mirror(codePoint) {
    const mirrored = getMirroredCharacter(String.fromCodePoint(codePoint));
    return mirrored === null ? undefined : mirrored.codePointAt(0);
  },
};
