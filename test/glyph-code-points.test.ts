// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A glyph of a run holds the code points of the characters it stands for: one or two as the text gives them, as many as
// a ligature joins. fontkit reads, copies or compares them in many places while it lays a text out. Each such place in
// the pinned fontkit is listed here with how its work is counted for the layout under way, or why it stays within a
// small multiple of the text; a place not listed (a new one, or one moved, in another fontkit) fails this test, so that
// it is looked at before the library uses that code.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// fontkit's build for Node, as the library loads it.
const fontkitDir = dirname(fileURLToPath(import.meta.resolve('fontkit')));

const filesOf = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesOf(join(dir, entry.name)) : entry.name.endsWith('.js') ? [join(dir, entry.name)] : [],
  );

/**
 * For each file and function or class method (one tab deep) of fontkit's build, how often its code (comments left out)
 * names a glyph's code points (`codePoints`), the code points a glyph is asked for with (`characters`), or copies an
 * object (`.copy()`), as `file function: count`.
 */
const places = (): Record<string, number> => {
  const found: Record<string, number> = {};
  for (const file of filesOf(fontkitDir)) {
    let method = '';
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (/^\s*(?:\*|\/\*|\/\/)/.test(line)) continue;
      const head = /^(?:\t| {2})(?:static |get |set |async )?([A-Za-z_$][\w$]*)\(.*\) \{$/.exec(line) ?? /^function ([A-Za-z_$][\w$]*)\(/.exec(line);
      if (head) method = head[1]!;
      for (const _ of line.matchAll(/(?<![\w$])(?:codePoints|characters)(?![\w$])|\.copy\(\)/g)) {
        const key = `${relative(fontkitDir, file)} ${method}`;
        found[key] = (found[key] ?? 0) + 1;
      }
    }
  }
  return found;
};

// Why the work of each place is counted, or stays within a small multiple of the text.
const COUNTED_BY_MAKER = "counted where the glyph object is made: the guard's _getBaseGlyph and _getGlyphForCharacters count more than 16";
const ASKED = 'work in proportion to the code points a glyph is asked for with, counted by each caller that asks with many (below)';
const ONE_A_GLYPH = 'reads one code point, or the number of them, of a glyph: a step for each glyph it visits';
const BEFORE_LOOKUPS =
  'runs before the layout tables, on the glyphs of the text as given: one or two code points a glyph, all charged with the characters when the run starts';
const NOT_LAID_OUT = 'not reached in a layout of the library: it lays out strings, with a script where it has one';

/** Each place, with how often it names code points there and why its work is bounded. */
const PLACES: Readonly<Record<string, readonly [count: number, why: string]>> = {
  // Glyph objects of a font, and how one is found or made for code points.
  'formats/TTFFont.js constructor': [6, `the Glyph class tests each code point for a mark: ${COUNTED_BY_MAKER}`],
  'formats/TTFFont.js _getBaseGlyph': [3, COUNTED_BY_MAKER],
  'formats/TTFFont.js _getGlyphForCharacters': [3, COUNTED_BY_MAKER],
  'formats/TTFFont.js getGlyph': [8, ASKED],
  'formats/TTFFont.js needsCodePoints': [3, `a helper of getGlyph: ${ASKED}`],
  'formats/TTFFont.js hasCodePoints': [5, `a helper of getGlyph, comparing code point by code point: ${ASKED}`],
  'formats/WOFF2Font.js _getBaseGlyph': [3, 'WOFF2 files are refused before the font library reads them'],
  'formats/WOFF2Font.js _decode': [1, 'copies the points of an outline, not code points; WOFF2 files are refused'],
  'formats/TTFFont.js transformPoints': [2, 'copies the points of an outline, not code points'],
  // The run, from its start to its end.
  'formats/TTFFont.js layout': [4, NOT_LAID_OUT],
  'shapers/DefaultShaper.js forCodePoints': [3, NOT_LAID_OUT],
  'formats/TTFFont.js setup': [1, BEFORE_LOOKUPS],
  'formats/TTFFont.js substitute': [1, 'each glyph of the run asked for once with its code points, which are those of its characters, at most four a character: charged with the characters when the run starts'],
  'formats/TTFFont.js hideDefaultIgnorables': [1, ONE_A_GLYPH],
  'formats/TTFFont.js positionCluster': [3, `${ONE_A_GLYPH}; the copy is of a box`],
  // OpenType layout tables.
  'shapers/DefaultShaper.js constructor': [3, 'sets the id of a GlyphInfo: see its setter'],
  'shapers/DefaultShaper.js id': [3, 'tests each code point for a mark in a font without glyph classes: counted at each id the copied lookups set, and by the meter of fontkit\'s own lookups'],
  'shapers/DefaultShaper.js copy': [1, 'a GlyphInfo with the same code points: made only by the Indic shaper, see there'],
  'formats/TTFFont.js applyLookup': [9, "a ligature joins the code points of its parts: counted by the copied lookups and the meter of fontkit's own; a mark on a ligature reads their number"],
  // Apple layout tables.
  'formats/TTFFont.js processLigature': [5, 'the code points of the parts gathered, and the ligature asked for with them: counted by the copied ligature step, or as fontkit spreads the code points'],
  'formats/TTFFont.js processContextualSubstitution': [2, 'the glyph put in is asked for with the code points of the one it replaces: counted at each contextual step when more than 16'],
  'formats/TTFFont.js processNoncontextualSubstitutions': [1, 'each glyph put in is asked for with the code points of the one it replaces: counted for each subtable of one glyph for one, those of every glyph that holds more than 16'],
  'formats/TTFFont.js stringsForGlyph': [2, NOT_LAID_OUT],
  'formats/TTFFont.js _addStrings': [2, NOT_LAID_OUT],
  // The shapers: the normaliser and the script shapers.
  'shapers/DefaultShaper.js assignFeatures': [3, BEFORE_LOOKUPS],
  'shapers/DefaultShaper.js composeGlyphs': [5, `${BEFORE_LOOKUPS}; it takes only glyphs of one code point`],
  'shapers/DefaultShaper.js composeCodePoints': [5, BEFORE_LOOKUPS],
  'shapers/DefaultShaper.js recompose': [2, BEFORE_LOOKUPS],
  'shapers/DefaultShaper.js planPostprocessing': [1, 'the empty reorderMarks of the default shaper, written on one line'],
  'shapers/ArabicShaper.js assignFeatures': [1, BEFORE_LOOKUPS],
  'shapers/ArabicShaper.js reorderMarks': [7, `the normaliser's marks, one code point each: ${BEFORE_LOOKUPS}`],
  'shapers/HangulShaper.js assignFeatures': [1, BEFORE_LOOKUPS],
  'shapers/HangulShaper.js decompose': [1, BEFORE_LOOKUPS],
  'shapers/HangulShaper.js compose': [5, BEFORE_LOOKUPS],
  'shapers/HangulShaper.js reorderToneMark': [2, BEFORE_LOOKUPS],
  'shapers/HangulShaper.js insertDottedCircle': [1, BEFORE_LOOKUPS],
  'shapers/HebrewShaper.js composeHebrew': [4, BEFORE_LOOKUPS],
  'shapers/HebrewShaper.js reorderMarksHebrew': [4, BEFORE_LOOKUPS],
  'shapers/ThaiShaper.js preprocessThai': [2, BEFORE_LOOKUPS],
  'shapers/ThaiShaper.js applyThaiPuaShaping': [5, `${BEFORE_LOOKUPS}; only for a Thai font whose layout tables have no Thai script`],
  'shapers/IndicShaper.js assignFeatures': [1, BEFORE_LOOKUPS],
  'shapers/IndicShaper.js indicCategory': [1, ONE_A_GLYPH],
  'shapers/IndicShaper.js indicPosition': [1, ONE_A_GLYPH],
  'shapers/IndicShaper.js finalReordering': [1, ONE_A_GLYPH],
  'shapers/IndicShaper.js initialReordering': [
    6,
    'copies glyphs, each code point tested for a mark in a font without glyph classes: each glyph a few times, and the code points of the glyphs of a run are those of its characters, at most four a character',
  ],
  'shapers/MyanmarShaper.js setupSyllables': [1, ONE_A_GLYPH],
  'shapers/UniversalShaper.js assignFeatures': [1, BEFORE_LOOKUPS],
  'shapers/UniversalShaper.js useCategory': [1, ONE_A_GLYPH],
};

describe('the code points of glyphs, in the pinned fontkit', () => {
  it('are read, copied or compared only in the places listed, each with how its work is bounded', () => {
    const found = places();
    expect(Object.keys(found).sort()).toEqual(Object.keys(PLACES).sort());
    for (const [place, [count]] of Object.entries(PLACES)) expect(found[place], place).toBe(count);
  });
});
