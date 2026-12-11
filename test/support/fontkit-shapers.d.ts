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
