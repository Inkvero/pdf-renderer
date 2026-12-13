// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The parts of fontkit 3 that this package uses (fontkit ships no types of its own).
declare module 'fontkit' {
  export interface Glyph {
    id: number;
    advanceWidth: number;
    /** The glyph's name from the font, for tests. */
    name: string;
  }

  export interface GlyphRun {
    glyphs: Glyph[];
    positions: { xAdvance: number; yAdvance: number; xOffset: number; yOffset: number }[];
  }

  export interface Font {
    unitsPerEm: number;
    ascent: number;
    descent: number;
    directory: { tables: Record<string, unknown> };
    glyphForCodePoint(codePoint: number): Glyph;
    layout(text: string, features?: string[] | Record<string, boolean>): GlyphRun;
    /** With an explicit OpenType script tag; the direction follows from the script. */
    layout(text: string, features: string[] | undefined, script: string | undefined): GlyphRun;
    /** With an explicit OpenType script tag (or `undefined`: from the text) and direction. */
    layout(text: string, features: string[], script: string | undefined, language: undefined, direction: 'ltr' | 'rtl'): GlyphRun;
  }

  export interface FontCollection {
    fonts: Font[];
  }

  export function create(data: Uint8Array, postscriptName?: string): Font | FontCollection;
}
