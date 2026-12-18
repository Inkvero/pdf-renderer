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

// fontkit's OpenType processor and glyph class, whose prototypes the tests of the faster lookups check are unchanged;
// and its default shaper, the shaper it chooses for a script, the Unicode script of an OpenType script tag and the
// script tags of code points, which the tests of the text memory read fontkit's shapers and scripts with.
declare module 'fontkit/shapers/DefaultShaper' {
  export const OTProcessor: { prototype: object };
  export const GlyphInfo: { prototype: object };
  export const DefaultShaper: ShaperClass;
  export function choose(script: string | readonly string[] | undefined): ShaperClass;
  export function fromOpenType(tag: string): string | undefined;
  export function forCodePoints(codePoints: number[]): string | readonly string[] | undefined;
  /** A shaper: a class fontkit uses by its static methods and fields, and never makes objects of. */
  export interface ShaperClass {
    readonly name: string;
    readonly scripts: readonly string[];
    plan(plan: object, glyphs: object[], features: unknown): void;
  }
}
