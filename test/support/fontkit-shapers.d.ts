// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The part of fontkit's Arabic shaper that the joining test reads: the joining forms it assigns to a row of glyphs.
declare module 'fontkit/shapers/ArabicShaper' {
  export const ArabicShaper: {
    assignFeatures(
      plan: { font: { hasGlyphForCodePoint(codePoint: number): boolean; glyphForCodePoint(codePoint: number): { id: number } } },
      glyphs: { codePoints: number[]; features: Record<string, boolean> }[],
    ): void;
  };
}

// fontkit's OpenType processor and glyph class, whose prototypes the tests of the faster lookups check are unchanged.
declare module 'fontkit/shapers/DefaultShaper' {
  export const OTProcessor: { prototype: object };
  export const GlyphInfo: { prototype: object };
}
