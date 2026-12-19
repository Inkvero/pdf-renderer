// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The parts of fontkit 3 that this package uses (fontkit ships no types of its own).
declare module 'fontkit' {
  export interface Glyph {
    id: number;
    /**
     * The characters the glyph was made for, from which pdfkit writes the text a PDF gives when it is copied (its
     * ToUnicode map). Empty for a glyph made for none, unless the parse made another glyph of that id first.
     */
    codePoints: number[];
    advanceWidth: number;
    /** The glyph's name from the font, for tests. */
    name: string;
    /** The glyph's bounding box in font units. */
    bbox: { maxY: number };
  }

  export interface GlyphRun {
    glyphs: Glyph[];
    positions: { xAdvance: number; yAdvance: number; xOffset: number; yOffset: number }[];
  }

  /** The part of a GSUB or GPOS table that names the font's features: one record for each, some tags more than once. */
  export interface LayoutTable {
    featureList?: { tag: string }[] | null;
  }

  export interface Font {
    unitsPerEm: number;
    ascent: number;
    descent: number;
    directory: { tables: Record<string, unknown> };
    glyphForCodePoint(codePoint: number): Glyph;
    /**
     * The glyph of an id, made for `codePoints` (absent: none) unless the font object made one of that id before:
     * every glyph fontkit makes while it shapes comes from here, and is remembered on the font object.
     */
    getGlyph(id: number, codePoints?: number[]): Glyph;
    hasGlyphForCodePoint(codePoint: number): boolean;
    /** The OS/2 table; `capHeight` is absent before its version 2. */
    readonly 'OS/2'?: { capHeight?: number };
    /** The OpenType layout tables, read when asked for; absent without one and when it cannot be read. */
    readonly GSUB?: LayoutTable;
    readonly GPOS?: LayoutTable;
    /** The Apple layout table, read likewise; with one, fontkit shapes by it and reads neither GSUB nor GPOS. */
    readonly morx?: object;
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
