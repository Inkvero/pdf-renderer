// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import * as fontkit from 'fontkit';
import type { Font, Glyph, GlyphRun } from 'fontkit';
import { refuseCharacter, RenderError } from './errors.ts';
import { FontRefusal, isWoff, readContainer, WOFF_UNPACKED } from './font-file.ts';
import type { Contained } from './font-file.ts';
import { guardFont } from './font-guard.ts';
import { fontKey } from './font-key.ts';
import { CAPS, ENFORCE_LAYOUT, enforced, tally } from './font-limits.ts';
import { FontOwner, FontSession } from './font-reader.ts';
import { registerMemory } from './memory.ts';
import { FontFeatures } from './text/features.ts';
import type { NeutralScript } from './text/neutral-script.ts';
import { shapeRun } from './text/shape.ts';
import { classRanges, liveMeter, meterEngine, unmeteredLayout } from './text/shaping-meter.ts';
import { glyphInfoOf } from './vendor/fontkit-lookups/counted.ts';
import { accountOf, cmapLookup, holdFile, keepFile, processorMethods, releaseFile } from './vendor/fontkit-lookups/lookups.ts';
import type { FileAccount, GlyphIterator } from './vendor/fontkit-lookups/lookups.ts';

/**
 * How a piece of a paragraph with right-to-left text is shaped: always with an explicit direction, and with an
 * explicit script for Hebrew and Arabic. Text without right-to-left characters has none and is shaped as it
 * always was.
 */
export interface Shaping {
  /**
   * `hebr` or `arab`; for a piece without a script of its own, `latn`, `grek` or `cyrl`, that of the text around it
   * (see `NeutralScripts`); absent, the script the shaper takes from the text itself.
   */
  script?: 'hebr' | 'arab' | NeutralScript;
  direction: 'ltr' | 'rtl';
  /** The embedding level of the piece (UAX #9): even left to right, odd right to left. */
  level: number;
}

/** A shaped piece: its glyphs and their positions, in font units, in the order they are drawn. */
export interface ShapedRun {
  glyphs: readonly { id: number; name: string; advanceWidth: number }[];
  positions: readonly { xAdvance: number; yAdvance: number; xOffset: number; yOffset: number }[];
}

/**
 * The glyphs and positions, in font units, that the shaper gave for a text the layout measured and the writer
 * draws (see `FontBook.keptRun`). The glyphs are the shaper's own objects. The positions are four numbers a glyph
 * in turn, `xAdvance`, `yAdvance`, `xOffset` and `yOffset`, each exactly as the shaper gave it, in a typed array of
 * the run's own whose memory is outside the JavaScript heap (see `packPositions`): an `Int32Array` when every one
 * of them is a whole number within its range, as they are with most fonts, and a `Float64Array` otherwise. Never
 * changed: the writer draws a copy.
 * @internal
 */
export interface KeptRun {
  readonly glyphs: readonly Glyph[];
  readonly positions: Int32Array | Float64Array;
}

export interface FontInput {
  family: string;
  weight: 400 | 600 | 700;
  style: 'normal' | 'italic';
  data: Uint8Array;
}

export interface Face {
  /** Unique name of this face, for example `Inter-600-italic`. */
  readonly key: string;
  /** The font file bytes exactly as they were supplied. */
  readonly data: Uint8Array;
  /** Distance from the baseline to the top of the line, in points. */
  ascent(size: number): number;
  /** Distance from the baseline to the bottom of the line, in points (positive). */
  descent(size: number): number;
  /**
   * Height of the capital letters above the baseline, in points: the font's OS/2 cap height; without one (or 0),
   * the top of its `H` glyph if it has one, else the ascent.
   */
  capHeight(size: number): number;
  /** @internal The parsed font; opaque to callers. */
  readonly _font: unknown;
  /**
   * @internal A second parsed font of the same file, for the writer to draw with, so that it does not read
   * the file again; without one the writer reads `data`. Opaque to callers.
   */
  readonly _draw?: unknown;
}

/**
 * The characters that are never drawn: soft hyphen (U+00AD) and the zero-width characters U+200B, U+200C,
 * U+200D and U+2060. They take no space, are never reported as missing and are removed before drawing. The
 * one list of them: the font book and the cut for fallback fonts (`src/text/faces.ts`) both read it.
 */
export const NEVER_DRAWN: ReadonlySet<number> = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060]);
/**
 * The direction characters a paragraph with right-to-left text may hold: the marks LRM, RLM and ALM, the
 * embeddings LRE and RLE with PDF, and the isolates LRI, RLI, FSI and PDI. They only change the order of
 * the text (UAX #9) and are not drawn. The one list of them: the font book and the character rules
 * (`src/text/faces.ts`) both read it.
 */
export const DIRECTION_CHARACTER: RegExp = /[\u200e\u200f\u061c\u202a-\u202c\u2066-\u2069]/u;
/** Any of `NEVER_DRAWN`: text without one is visible as it stands. */
const NEVER_DRAWN_CHAR = new RegExp(`[${[...NEVER_DRAWN].map((codePoint) => `\\u{${codePoint.toString(16)}}`).join('')}]`, 'u');
/**
 * The private-use characters, as the Unicode standard names them: U+E000 to U+F8FF and planes 15 and 16 but
 * for their last two code points, which are noncharacters. Exactly these three ranges.
 */
const PRIVATE_USE: readonly (readonly [number, number])[] = [
  [0xe000, 0xf8ff],
  [0xf0000, 0xffffd],
  [0x100000, 0x10fffd],
];
/**
 * Whether the code point is a private-use character. It has no meaning but what a font gives it, and a PDF/A
 * file that draws one without a replacement text fails validation, so one in text that is drawn is refused,
 * whatever glyphs the fonts have for it.
 */
const isPrivateUse = (codePoint: number): boolean =>
  // Most text is below the first range: one comparison for it.
  codePoint >= 0xe000 && PRIVATE_USE.some(([from, to]) => codePoint >= from && codePoint <= to);
/**
 * The characters besides a newline that end a line: those after which the Unicode line breaking algorithm
 * (UAX #14) always breaks. They are vertical tab, form feed, carriage return (with a newline directly after it,
 * the two are one line end), next line, and the line and paragraph separators. Exactly these six; `cleanText`
 * makes a newline of each, so that nothing after it has to know them.
 */
const isLineEnd = (unit: number): boolean => (unit >= 0x0b && unit <= 0x0d) || unit === 0x85 || unit === 0x2028 || unit === 0x2029;
/**
 * What `cleanText` removes: the control characters below U+0020 but tab and the line ends, and the variation
 * selectors U+FE0E and U+FE0F (text and emoji presentation), which pasted text often has after a symbol, so text
 * with them is laid out, drawn and read back exactly as without them. Only these two; the other variation
 * selectors are characters like any other.
 */
const isRemoved = (unit: number): boolean => unit <= 0x08 || (unit >= 0x0e && unit <= 0x1f) || unit === 0xfe0e || unit === 0xfe0f;
/** Any character that `cleanText` changes: text without one is clean as it stands. */
// oxlint-disable-next-line no-control-regex, no-misleading-character-class -- single code points, control characters and variation selectors among them
const NOT_CLEAN = /[\u0000-\u0009\u000b-\u001f\u0085\u2028\u2029\ufe0e\ufe0f]/;

/** `text` as `FontBook.cleanText` gives it; a carriage return at its end goes where `newlineFollows`. */
function cleanUnits(text: string, newlineFollows: boolean): string {
  const pieces: string[] = [];
  const piece = new Uint16Array(Math.min(text.length, 8192));
  let length = 0;
  // Whether the last unit kept was a carriage return: it is written with what follows it.
  let afterReturn = false;
  const put = (unit: number): void => {
    if (length === piece.length) {
      pieces.push(String.fromCharCode(...piece));
      length = 0;
    }
    piece[length] = unit;
    length += 1;
  };
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (isRemoved(unit)) continue;
    if (afterReturn && unit !== 0x0a) put(0x0a);
    afterReturn = unit === 0x0d;
    if (!afterReturn) put(unit === 0x09 ? 0x20 : isLineEnd(unit) ? 0x0a : unit);
  }
  if (afterReturn && !newlineFollows) put(0x0a);
  pieces.push(String.fromCharCode(...piece.subarray(0, length)));
  return pieces.join('');
}

/**
 * The most characters (UTF-16 code units of visible text) handed to the shaper in one call. Shaping takes
 * about 8 microseconds and, while it runs, about 1 KB of memory per character, so one call stays under
 * about 35 ms and a few MB; a line of text is far shorter (line breaking keeps every line under half of
 * this). More is an internal error: every caller measures longer text in bounded pieces or not at all.
 */
export const MAX_SHAPED = 4096;

/**
 * Code units of keys (face, size, features and text) kept in the widths a font book remembers, in two
 * generations of half as much each; past it the book forgets the widths used least recently. About a
 * million: a few MB, whatever the size of the input, and enough that a 200-page document rarely shapes a
 * word twice.
 */
const MAX_REMEMBERED = 1 << 20;

/**
 * The most glyphs a font book keeps, in all, of the texts the layout shaped and the writer draws (see
 * `FontBook.keepForDrawing`): about 37 bytes a glyph in runs of about 20 characters (21 in the heap, 16 for the
 * positions outside it) and up to about 60 in runs of a few characters or with positions that are not whole
 * numbers, so about 15 MB at most. A form of 112 pages draws about 220,000. Past it nothing more is kept, and the
 * writer shapes the rest itself.
 * @internal
 */
export const MAX_KEPT_GLYPHS = 262_144;
/**
 * The most glyphs of runs just shaped that a font book holds until it is known whether their text is drawn: what
 * line breaking shapes to find where a line ends, for a line of up to `MAX_LINE` code units. Held this briefly, the
 * runs not drawn are mostly collected while still young.
 */
const MAX_HELD_GLYPHS = 4096;

/**
 * Whether each glyph has code points and, joined in order, they are exactly the code points of `text`: the test a
 * run passes to be kept for the writer (`FontBook.keepForDrawing`). pdfkit writes the text a PDF gives when it is
 * copied (its ToUnicode map) from the code points of the glyphs drawn, and the writer draws the layout's glyphs,
 * from another parse of the same font file than pdfkit's own. fontkit gives a glyph made for characters exactly
 * those, in any parse; a glyph made for none (any but the first of a multiple substitution, an inserted one) gets
 * those of the glyph of its id that its parse made first, which another parse may have made otherwise. A run that
 * passes has only glyphs made for its characters, in their order, so it writes the same map from either parse.
 * Every other run fails: a multiple substitution, glyphs in another order (marks sorted, a right-to-left run),
 * characters composed or decomposed, a default-ignorable character drawn as a space. One pass, over the glyphs.
 */
const spellsText = (glyphs: readonly Glyph[], text: string): boolean => {
  let at = 0;
  for (const glyph of glyphs) {
    const codePoints = glyph.codePoints;
    if (codePoints.length === 0) return false;
    for (const codePoint of codePoints) {
      if (text.codePointAt(at) !== codePoint) return false;
      at += codePoint > 0xffff ? 2 : 1;
    }
  }
  return at === text.length;
};

/** Whether an `Int32Array` holds `value` and reads it back as itself: a whole number within its range, and not -0. */
const isInt32 = (value: number): boolean => Object.is(value | 0, value);

/**
 * The positions of a run as a kept run holds them (`KeptRun`), four numbers a glyph: in an `Int32Array` (16 bytes a
 * glyph) when every value is one it reads back as itself (`isInt32`), else in a `Float64Array` (32 bytes a glyph),
 * which reads back every number as itself; decided for each run. The array is made over an `ArrayBuffer` of its
 * own, which V8 always allocates outside its heap (a typed array made from a length alone is allocated in the heap
 * when it is small), so that kept positions do not grow the heap. `undefined` when a value is not a number at all
 * (fontkit gives none such): such a run is neither held nor kept.
 */
const packPositions = (positions: GlyphRun['positions']): Int32Array | Float64Array | undefined => {
  let whole = true;
  for (const { xAdvance, yAdvance, xOffset, yOffset } of positions) {
    if (typeof xAdvance !== 'number' || typeof yAdvance !== 'number' || typeof xOffset !== 'number' || typeof yOffset !== 'number') return undefined;
    whole &&= isInt32(xAdvance) && isInt32(yAdvance) && isInt32(xOffset) && isInt32(yOffset);
  }
  const packed = whole ? new Int32Array(new ArrayBuffer(positions.length * 16)) : new Float64Array(new ArrayBuffer(positions.length * 32));
  let at = 0;
  for (const position of positions) {
    packed[at] = position.xAdvance;
    packed[at + 1] = position.yAdvance;
    packed[at + 2] = position.xOffset;
    packed[at + 3] = position.yOffset;
    at += 4;
  }
  return packed;
};

const keyOf = (family: string, weight: number, italic: boolean): string =>
  `${family}-${weight}-${italic ? 'italic' : 'normal'}`;

const invalid = (family: string, reason: string): RenderError =>
  new RenderError('DOCUMENT_INVALID', `Font "${family}" cannot be used: ${reason}.`, {
    family,
    reason,
  });

/** The cap height in font units: OS/2, else the top of `H`, else the ascent. */
const capHeightOf = (font: Font): number => {
  const os2 = font['OS/2']?.capHeight;
  if (typeof os2 === 'number' && Number.isFinite(os2) && os2 > 0) return os2;
  try {
    if (font.hasGlyphForCodePoint(0x48)) {
      const top = font.glyphForCodePoint(0x48).bbox.maxY;
      if (Number.isFinite(top) && top > 0) return top;
    }
  } catch {
    // A glyph that cannot be read gives no height: the ascent stands in for it.
  }
  return font.ascent;
};

/** What bounds the reading of a font file: the bytes it may have once unpacked, the error past them, and the clock. */
interface Room {
  bytes: number;
  tooLarge: () => Error;
  checkpoint: () => void;
}
const NO_BOUND: Room = { bytes: Infinity, tooLarge: () => new Error('internal error: no bound is set'), checkpoint: () => {} };

/** The file in the form a render reads (`readContainer`): what the font library is given, and the tables it reads. */
const contained = (input: FontInput, room: Room): Contained => {
  try {
    return readContainer(input.data, room.bytes, room.tooLarge, room.checkpoint);
  } catch (error) {
    throw error instanceof FontRefusal ? invalid(input.family, error.message) : error;
  }
};

const parse = (input: FontInput, data: Uint8Array = input.data): Font => {
  let parsed: ReturnType<typeof fontkit.create>;
  try {
    parsed = fontkit.create(data);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw invalid(input.family, `the file could not be read (${detail})`);
  }
  if ('fonts' in parsed) throw invalid(input.family, 'font collection');
  if ('fvar' in parsed.directory.tables) throw invalid(input.family, 'variable font');
  return parsed;
};

/** The most font files a font memory keeps: as many as one render takes. */
export const MAX_KEPT_FONTS = 64;
/**
 * The most bytes of font files a font memory keeps, in all: the fonts of two renders at the default
 * `maxInputBytes`. The tables parsed from them come on top: up to about three times the files for fonts with
 * large layout tables.
 */
export const MAX_KEPT_FONT_BYTES = 16_000_000;
/** The most memory the tables read from the fonts a font memory keeps are counted for, in all (`FontOwner.charge`). */
export const MAX_KEPT_CHARGE = 256_000_000;

/** A font file parsed once: the font that holds its tables, and the properties every copy of it starts with. */
interface Kept {
  readonly font: Font;
  readonly properties: PropertyDescriptorMap;
  readonly bytes: number;
  /** The file's number (`FontMemory.open`), once a memory keeps it. */
  readonly file?: number;
  /** What is counted of the font's tables and glyphs. */
  readonly owner: FontOwner;
}

/**
 * The number the next font file a font memory keeps gets, for every font memory of the process: so that no number is
 * ever given to two files, also after a memory forgot a file and read it again, or was emptied.
 */
let nextFile = 0;

/** What fontkit keeps on a font object for the glyphs it has made: never shared between two copies. */
const GLYPH_CACHES = ['_glyphs', '_glyphsByCharacters'];

/**
 * The own fields of a font fontkit 3.0.0 has just read from a TrueType or OpenType file, besides one getter
 * for each table of the file. A font with any other own property (a cache a later fontkit adds, say) is not
 * kept: a copy would share it.
 * @internal
 */
export const KNOWN_FONT_FIELDS: readonly string[] = [
  'type',
  'defaultLanguage',
  'stream',
  'variationCoords',
  '_directoryPos',
  '_tables',
  '_glyphs',
  '_glyphsByCharacters',
  'directory',
];

/**
 * Whether a font from `parse` can be kept and copied: a plain TrueType or OpenType file (not WOFF or WOFF2,
 * which read their tables in their own way) whose own properties are exactly `KNOWN_FONT_FIELDS`, holding no
 * tables and no glyphs yet, plus a getter for some of its tables. Anything else is read again each time.
 * @internal
 */
export const isKeepable = (font: Font): boolean => {
  if ((font as unknown as { type?: unknown }).type !== 'TTF') return false;
  if (Object.getOwnPropertySymbols(font).length > 0) return false;
  const properties = Object.getOwnPropertyDescriptors(font) as PropertyDescriptorMap;
  for (const name of KNOWN_FONT_FIELDS) if (!(name in properties) || !('value' in properties[name]!)) return false;
  const tables = font.directory.tables;
  for (const [name, property] of Object.entries(properties)) {
    if (KNOWN_FONT_FIELDS.includes(name)) continue;
    if (!Object.hasOwn(tables, name) || property.get === undefined || property.set !== undefined) return false;
  }
  for (const name of [...GLYPH_CACHES, '_tables']) {
    const value: unknown = properties[name]!.value;
    if (typeof value !== 'object' || value === null || Object.keys(value).length > 0) return false;
  }
  return true;
};

/**
 * What `parse` gave of a file in the form (`readContainer`), guarded and ready to be copied: its directory holds only
 * the tables read (`kept`), and it reads them through the guard (`guardFont`). Every such font is plain, so one that
 * cannot be kept (`isKeepable`) means a font library this is not written for: it is never used unguarded.
 */
const keep = (font: Font, bytes: number, kept: ReadonlySet<string>): Kept => {
  if (!isKeepable(font)) throw new Error('internal error: the font library is not the one this is written for');
  const directory = font.directory as unknown as { tables: Record<string, unknown> };
  if (Object.keys(directory.tables).some((tag) => !kept.has(tag))) {
    const tables = Object.fromEntries(Object.entries(directory.tables).filter(([tag]) => kept.has(tag)));
    (font as unknown as { directory: unknown }).directory = { ...directory, tables };
  }
  const owner = new FontOwner(bytes);
  guardFont(font, owner, meterLayout);
  return { font, properties: Object.getOwnPropertyDescriptors(font) as PropertyDescriptorMap, bytes, owner };
};

/** A font opened for one render: to lay out with, to draw with, the file's number in a memory, its bytes and its owner. */
interface Opened {
  font: Font;
  draw: Font;
  file: number | undefined;
  bytes: number;
  owner: FontOwner;
}
const opened = (kept: Kept): Opened => ({ font: copyOf(kept), draw: copyOf(kept), file: kept.file, bytes: kept.bytes, owner: kept.owner });

/** Opens a font for one render alone: drawn with the same parse it is laid out with, so that no other reads its bytes. */
const openAlone = (input: FontInput, room: Room): Opened => {
  const { data, kept } = contained(input, room);
  return opened(keep(parse(input, data), data.length, kept));
};

/**
 * A new font object for one use, as fontkit itself makes one for a variation of a font: it shares the
 * tables read so far, and reads the others through the kept font, so that they are shared too and hold no
 * reference to a copy; everything else fontkit remembers (the glyphs made, the layout engine and its last
 * run, the character map) starts empty, exactly as in a font read from the file for this use alone.
 */
const copyOf = (kept: Kept): Font => {
  const copy = Object.create(Object.getPrototypeOf(kept.font) as object, kept.properties) as Font;
  for (const name of GLYPH_CACHES) (copy as unknown as Record<string, unknown>)[name] = {};
  return copy;
};

/**
 * The fingerprint (`fingerprint`) of the source text of each fontkit 3.0.0 function that the faster lookups
 * (`src/vendor/fontkit-lookups`) replace or whose behaviour their results rest on. fontkit has no version it can be
 * asked for at run time, so its code is what is checked: the copied code is used only where the installed fontkit's
 * code is the code it was copied from. Another release, a build that changed it (minified, bundled), or a function
 * replaced in the process does not match, and fontkit then runs as it is. Each function is read once per process.
 * @internal
 */
export const FONTKIT_LOOKUP_CODE: Readonly<Record<string, string>> = Object.freeze({
  'TTFFont._layoutEngine': '0ad09859db8db1:116',
  'TTFFont._cmapProcessor': '0ad09859db8db1:116',
  'OTProcessor.applyLookups': '1039ac6be051a1:729',
  'OTProcessor.lookupsForFeatures': '1c1f022d4b9d84:486',
  'OTProcessor.getClassID': '0eb0a5afedc7d6:356',
  'OTProcessor.applyFeatures': '1fbc41661bc708:201',
  'OTProcessor.applyContext': '1acadc55498788:878',
  'OTProcessor.applyChainingContext': '06ad2466bc118e:1448',
  'OTProcessor.coverageIndex': '05830bed423764:343',
  'OTProcessor.match': '10856a0dd8f436:442',
  'OTProcessor.coverageSequenceMatches': '1d732db7996ca7:165',
  'OTProcessor.getMarkFilteringSet': '03200c3eb7141c:613',
  'OTProcessor.selectScript': '12ec4cad27e919:1316',
  'OTProcessor.substituteFeatureForVariations': '083bd66cc3c06a:382',
  'OTProcessor.applyLookupList': '0afc7fac2af1c6:907',
  'OTProcessor.sequenceMatches': '1f906b02edd417:137',
  'OTProcessor.sequenceMatchIndices': '0152767ec45249:226',
  'OTProcessor.classSequenceMatches': '1822e69bb5a71a:175',
  'GSUB.applyLookup': '077710467ebf6e:4592',
  'GSUB.isReverseLookup': '1a641783085f61:62',
  'GPOS.applyLookup': '0dae0d175ded53:5333',
  'GPOS.isReverseLookup': '1c06f8a18ac82f:44',
  'GPOS.applyPositionValue': '0f70ce0eaf41cb:1103',
  'GPOS.applyAnchor': '009c50d761c065:462',
  'GPOS.getAnchor': '0e9a86191da2e0:541',
  'GlyphIterator': '0865c64895fa60:1515',
  'GlyphInfo': '159a04a5635fc6:1373',
  'CmapProcessor.lookup': '087bdd7cc1f8d1:342',
  'CmapProcessor._lookupCode': '1687cba321a7d8:1504',
});

/** The names of the functions checked, as `FONTKIT_LOOKUP_CODE` keys them by: the font's, a processor's, the map's. */
const FONT_CODE = ['_layoutEngine', '_cmapProcessor'] as const;
const PROCESSOR_CODE = [
  'applyLookups',
  'lookupsForFeatures',
  'getClassID',
  'applyFeatures',
  'applyContext',
  'applyChainingContext',
  'coverageIndex',
  'match',
  'coverageSequenceMatches',
  'getMarkFilteringSet',
  'selectScript',
  'substituteFeatureForVariations',
  'applyLookupList',
  'sequenceMatches',
  'sequenceMatchIndices',
  'classSequenceMatches',
] as const;
const OWN_PROCESSOR_CODE = ['applyLookup', 'isReverseLookup'] as const;
/** The further functions of the GPOS processor the copied `applyLookup` calls. */
const GPOS_CODE = ['applyPositionValue', 'applyAnchor', 'getAnchor'] as const;
const CMAP_CODE = ['lookup', '_lookupCode'] as const;

/**
 * What the faster lookups take fontkit's code to be (`FONTKIT_LOOKUP_CODE`), and how often they were put on the
 * processors or the character map of a font object, or not because fontkit's code was not as expected. For tests.
 * @internal
 */
export const fasterLookups: { expected: Readonly<Record<string, string>>; installed: number; declined: number } = {
  expected: FONTKIT_LOOKUP_CODE,
  installed: 0,
  declined: 0,
};

/** A short fingerprint of a text, and its length: enough to tell one release's code from another's. */
export const fingerprint = (text: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ unit, 2654435761);
    h2 = Math.imul(h2 ^ unit, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')}:${text.length}`;
};

/** The fingerprint of each function's source text, once per function and process. */
const codes = new WeakMap<object, string>();
const codeOf = (fn: object): string => {
  let code = codes.get(fn);
  if (code === undefined) {
    code = fingerprint(Function.prototype.toString.call(fn));
    codes.set(fn, code);
  }
  return code;
};

/**
 * The function `owner` has under `name` through its prototypes (a getter's `get`), or `undefined` when it has none, or
 * has one of its own: fontkit puts its methods and getters on its classes, never on an object.
 */
const inherited = (owner: object, name: string): ((...args: never[]) => unknown) | undefined => {
  if (Object.hasOwn(owner, name)) return undefined;
  for (let at = Object.getPrototypeOf(owner) as object | null; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const property = Object.getOwnPropertyDescriptor(at, name);
    if (property === undefined) continue;
    const fn: unknown = property.get ?? property.value;
    return typeof fn === 'function' ? (fn as (...args: never[]) => unknown) : undefined;
  }
  return undefined;
};

/**
 * Why the faster lookups stand aside for a part of fontkit (`fontLookups`): `'version'`, a function they check has
 * other code than fontkit 3.0.0's; `'shape'`, one is not where fontkit 3.0.0 has it.
 */
type Aside = 'version' | 'shape';

/** The reason among `asides` that `fontLookups` gives: `'version'` before `'shape'`; `undefined` when there is none. */
const reasonAmong = (asides: readonly (Aside | undefined)[]): Aside | undefined =>
  asides.includes('version') ? 'version' : asides.includes('shape') ? 'shape' : undefined;

/**
 * `undefined` when each of `names` on `owner` is the fontkit 3.0.0 function `expected` (`FONTKIT_LOOKUP_CODE` unless
 * given) has under `prefix.name`, found through `owner`'s prototypes (`inherited`); else why not (`reasonAmong`).
 */
const asideOf = (owner: object, prefix: string, names: readonly string[], expected: Readonly<Record<string, string>> = fasterLookups.expected): Aside | undefined =>
  reasonAmong(
    names.map((name) => {
      const fn = inherited(owner, name);
      if (fn === undefined) return 'shape';
      return codeOf(fn) === expected[`${prefix}.${name}`] ? undefined : 'version';
    }),
  );

type IteratorClass = new (glyphs: unknown[]) => GlyphIterator;

/**
 * fontkit's glyph iterator, as the checked `applyLookups` makes one: run on a stand-in, it reads nothing of a font.
 * Else why not: `'shape'` when it makes none, `'version'` when its code is not fontkit 3.0.0's.
 */
const iterators = new WeakMap<object, IteratorClass>();
const iteratorOf = (applyLookups: (...args: never[]) => unknown): IteratorClass | Aside => {
  let Iterator = iterators.get(applyLookups);
  if (Iterator === undefined) {
    const stand: { glyphIterator?: { constructor?: unknown } } = {};
    (applyLookups as unknown as (this: unknown, ...args: unknown[]) => void).call(stand, [], [], []);
    const made = stand.glyphIterator?.constructor;
    if (typeof made !== 'function') return 'shape';
    if (codeOf(made) !== fasterLookups.expected.GlyphIterator) return 'version';
    Iterator = made as IteratorClass;
    iterators.set(applyLookups, Iterator);
  }
  return Iterator;
};

type GlyphInfoClass = NonNullable<ReturnType<typeof glyphInfoOf>>;
/**
 * fontkit's glyph info class, as the checked GSUB `applyLookup` makes one (`glyphInfoOf`), run on a stand-in that reads
 * nothing of a font. Else why not: `'shape'` when it makes none, `'version'` when its code is not fontkit 3.0.0's.
 */
const glyphInfos = new WeakMap<object, GlyphInfoClass>();
const glyphInfoClassOf = (applyLookup: (...args: never[]) => unknown): GlyphInfoClass | Aside => {
  let GlyphInfo = glyphInfos.get(applyLookup);
  if (GlyphInfo === undefined) {
    const made = glyphInfoOf(applyLookup as unknown as (this: unknown, lookupType: number, table: unknown) => unknown);
    if (made === undefined) return 'shape';
    if (codeOf(made) !== fasterLookups.expected.GlyphInfo) return 'version';
    GlyphInfo = made;
    glyphInfos.set(applyLookup, GlyphInfo);
  }
  return GlyphInfo;
};

const putMethod = (owner: object, name: string, value: unknown): void => {
  Object.defineProperty(owner, name, { value, writable: true, enumerable: false, configurable: true });
};

/**
 * The GSUB and GPOS processors of a layout engine fontkit has made for `font`, each with fontkit's glyph iterator, if
 * each is fontkit 3.0.0's OpenType processor of that font with the code expected; else none, and why (`reasonAmong`).
 * An engine without them (a font with neither table, or with Apple's `morx`) gives none and no reason.
 */
function processorsOf(font: object, layoutEngine: unknown): { processors: [object, boolean, IteratorClass, GlyphInfoClass | undefined][]; aside?: Aside } {
  const engine = (layoutEngine as { engine?: unknown } | null | undefined)?.engine;
  if (typeof engine !== 'object' || engine === null) return { processors: [] };
  const { GSUBProcessor: gsub, GPOSProcessor: gpos } = engine as { GSUBProcessor?: unknown; GPOSProcessor?: unknown };
  const processors: [object, boolean, IteratorClass, GlyphInfoClass | undefined][] = [];
  const asides: (Aside | undefined)[] = [];
  for (const [processor, isGpos] of [[gsub, false], [gpos, true]] as const) {
    if (processor === null || processor === undefined) continue;
    if (typeof processor !== 'object') {
      asides.push('shape');
      continue;
    }
    const aside = reasonAmong([
      (processor as { font?: unknown }).font === font ? undefined : 'shape',
      asideOf(processor, 'OTProcessor', PROCESSOR_CODE),
      asideOf(processor, isGpos ? 'GPOS' : 'GSUB', OWN_PROCESSOR_CODE),
      isGpos ? asideOf(processor, 'GPOS', GPOS_CODE) : undefined,
    ]);
    const Iterator = aside ?? iteratorOf(inherited(processor, 'applyLookups')!);
    // The GSUB copy makes glyphs of fontkit's class.
    const GlyphInfo = typeof Iterator === 'string' || isGpos ? undefined : glyphInfoClassOf(inherited(processor, 'applyLookup')!);
    if (typeof Iterator === 'string') asides.push(Iterator);
    else if (typeof GlyphInfo === 'string') asides.push(GlyphInfo);
    else processors.push([processor, isGpos, Iterator, GlyphInfo]);
  }
  const aside = reasonAmong(asides);
  return aside === undefined ? { processors } : { processors: [], aside };
}

/** The layout engines whose work is counted (`meterLayout`), or the error a layout with them ends with. */
const meteredEngines = new WeakMap<object, true | Error>();

/**
 * Puts the faster methods, which count their work into `meter`, on the GSUB and GPOS processors of a layout engine
 * fontkit has just made for `font`, if each is fontkit 3.0.0's OpenType processor of that font with the code
 * expected; else on neither (`processorsOf`), and the meter of `shaping-meter.ts` on fontkit's own processors
 * instead, which counts by method name. Apple's tables are counted on their processor either way. Throws
 * `unmeteredLayout()` when the work cannot be counted. `faster`: whether the tables of `account` are used and the
 * counts of `fasterLookups` kept (a render's font book); otherwise the copied code runs without tables.
 */
function installOnEngine(font: object, layoutEngine: unknown, account: FileAccount, faster: boolean): void {
  // The counts go to the run being laid out, of whichever render: an engine of a kept font serves many.
  const meter = liveMeter;
  const engine = layoutEngine as object;
  try {
    const { processors, aside } = processorsOf(font, layoutEngine);
    if (aside !== undefined) {
      if (faster) fasterLookups.declined += 1;
      tally('layoutsFallback');
      meterEngine(layoutEngine, font as Font, meter, true, codeOf);
    } else {
      for (const [processor, isGpos, Iterator, GlyphInfo] of processors) {
        const methods = processorMethods(
          account,
          isGpos,
          Iterator,
          {
            lookupsForFeatures: inherited(processor, 'lookupsForFeatures') as unknown as (this: unknown, userFeatures?: unknown[], exclude?: unknown[]) => unknown,
            getClassID: inherited(processor, 'getClassID') as unknown as (this: unknown, glyph: number, classDef: unknown) => number,
          },
          meter,
          GlyphInfo!,
        );
        for (const name of ['applyLookups', 'lookupsForFeatures', 'getClassID', 'applyLookup', 'applyLookupList', 'applyChainingContext', 'coverageIndex', 'match'] as const) {
          putMethod(processor, name, methods[name]);
        }
        if (faster) fasterLookups.installed += 1;
      }
      if (processors.length > 0) tally('layoutsCopied');
      meterEngine(layoutEngine, font as Font, meter, false, codeOf);
    }
  } catch (error) {
    meteredEngines.set(engine, error instanceof RenderError ? error : unmeteredLayout());
    throw meteredEngines.get(engine);
  }
  meteredEngines.set(engine, true);
}

/** The account of no file: no table is made with it, so the copied code runs at fontkit's speed. */
const NO_TABLES: FileAccount = { glyphs: -1, bytes: 0, steps: 0, lists: 0, listsClosed: true, made: { filter: 0, classes: 0, list: 0, cmap: 0 }, refused: { filter: 0, classes: 0, list: 0, cmap: 0 }, holders: 0, kept: false, closed: true };

/**
 * Makes sure the layout engine of a guarded font object counts its work into `meter` before the object lays anything
 * out: through `installFasterLookups` on a render's font book, else here, with the copied code without tables. Throws
 * the error a layout with an engine whose work cannot be counted ends with.
 */
function meterLayout(font: Font): void {
  const engine = (font as unknown as { _layoutEngine?: unknown })._layoutEngine;
  if (typeof engine !== 'object' || engine === null) return;
  const known = meteredEngines.get(engine);
  if (known === true) return;
  if (known !== undefined) throw known;
  installOnEngine(font, engine, NO_TABLES, false);
}

/** Puts the faster `lookup` on a character map processor fontkit has just made, if its code is as expected. */
function installOnCmap(processor: unknown, account: FileAccount): void {
  if (typeof processor !== 'object' || processor === null) return;
  if (asideOf(processor, 'CmapProcessor', CMAP_CODE) !== undefined) return void (fasterLookups.declined += 1);
  const original = inherited(processor, 'lookup') as unknown as (this: unknown, codePoint: number, variationSelector?: number) => unknown;
  putMethod(processor, 'lookup', cmapLookup(account, original));
  fasterLookups.installed += 1;
}

/**
 * Makes fontkit's OpenType lookups and character map lookups of one font object the book made faster, with the same
 * results (`src/vendor/fontkit-lookups/README.md`): installed on the object alone, never on fontkit's classes, so that
 * every other font object, and every other user of fontkit in the process, is as it was. Nothing is read or made
 * ahead: fontkit makes the object's layout engine and its character map processor once, when they are first used, and
 * the faster methods are put on them then, as own properties, after the code they replace and the code they rely on
 * was checked to be fontkit 3.0.0's (`FONTKIT_LOOKUP_CODE`); otherwise fontkit runs as it is. Until then the object
 * has a getter of its own for each, which gives way to fontkit's own property as soon as fontkit has made it.
 * `account` counts the tables of the object's parse.
 */
function installFasterLookups(font: Font, account: FileAccount): void {
  const target = font as unknown as object;
  if (asideOf(target, 'TTFFont', FONT_CODE) !== undefined) return void (fasterLookups.declined += 1);
  const on = (name: (typeof FONT_CODE)[number], install: (made: unknown) => void): void => {
    const make = inherited(target, name) as unknown as (this: unknown) => unknown;
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: false,
      get(this: unknown): unknown {
        // fontkit's getter makes the value and keeps it as the object's own property (configurable while this
        // getter was there); it is then made exactly the property fontkit makes, and the methods go on the value.
        const made = make.call(this);
        if (this === target) {
          Object.defineProperty(target, name, { value: made, writable: false, enumerable: false, configurable: false });
          install(made);
        }
        return made;
      },
    });
  };
  // An engine whose work cannot be counted is known as such (`meteredEngines`): every layout with it ends there.
  on('_layoutEngine', (engine) => installOnEngine(target, engine, account, true));
  on('_cmapProcessor', (processor) => installOnCmap(processor, account));
}

/**
 * The account of the tables of the parse `font` is a copy of (or is), held by the caller until it calls `releaseFile`,
 * with the faster lookups installed on `font` and on `draw`, a second copy of the same parse. For a font book, and for
 * tests that compare a font object with them and one without. `undefined` for an object that is not a parse fontkit
 * made (no `directory`).
 * @internal
 */
export function withFasterLookups(font: Font, draw?: Font): FileAccount | undefined {
  const file = (font as unknown as { directory?: unknown }).directory;
  if (typeof file !== 'object' || file === null) return undefined;
  const account = accountOf(file);
  holdFile(account);
  installFasterLookups(font, account);
  if (draw !== undefined && (draw as unknown as { directory?: unknown }).directory === file) installFasterLookups(draw, account);
  return account;
}

/**
 * A TrueType file with a character map and GSUB and GPOS tables, and nothing else: the font `fontLookups` makes a font
 * object of, so that fontkit makes it a character map processor and both OpenType processors, as for the fonts a
 * render lays text out with. Big-endian; fontkit does not read the checksums.
 */
const PROBE_FONT = [
  '00010000 0003 0020 0001 0010', // TrueType, 3 tables
  '47504f53 00000000 0000003c 00000010', // GPOS at 60, 16 bytes
  '47535542 00000000 0000004c 00000010', // GSUB at 76, 16 bytes
  '636d6170 00000000 0000005c 0000001c', // cmap at 92, 28 bytes
  '00010000 000a 000c 000e 0000 0000 0000', // GPOS 1.0: empty lists of scripts, features and lookups
  '00010000 000a 000c 000e 0000 0000 0000', // GSUB 1.0: the same
  '0000 0001 0003 000a 0000000c', // cmap: one subtable, Windows full Unicode, at 12
  '000c 0000 00000010 00000000 00000000', // format 12, 16 bytes, no groups: no character mapped
].join('');

/**
 * Whether `render` lays text out with the tables that make it faster, in this thread: `{ fast: true }` when the font
 * library (fontkit) is the version this package depends on, exactly as it is published, so that renders use them;
 * otherwise `{ fast: false, reason }`, and renders lay text out with fontkit as it is, more slowly, with the same
 * output. `reason` is `'version'` when fontkit's code is not that version's (another version, a copy rewritten by a
 * bundler or a minifier, a function of it replaced in the process), and `'shape'` when its code is that version's but
 * a function is not where that version has it (missing from fontkit's classes, or set on its objects themselves);
 * when both hold, `'version'`. Each call makes the checks a render makes before it uses the tables, on a small font
 * of its own, and changes nothing a render does, so that the answer is the same before any render as after renders.
 * It does not tell how a given font file is laid out: a font file past the bounds of the tables is laid out as
 * before, for the tables it does not get, while `fast` is `true`.
 */
export function fontLookups(): { fast: boolean; reason?: 'version' | 'shape' } {
  const asides: (Aside | undefined)[] = [];
  try {
    const font = fontkit.create(Buffer.from(PROBE_FONT.replaceAll(' ', ''), 'hex')) as unknown as { _layoutEngine?: unknown; _cmapProcessor?: unknown };
    // Checked before they are read: fontkit keeps what they make as the object's own properties.
    asides.push(asideOf(font, 'TTFFont', FONT_CODE));
    const { processors, aside } = processorsOf(font, font._layoutEngine);
    asides.push(aside ?? (processors.length === 2 ? undefined : 'shape'));
    const cmap = font._cmapProcessor;
    asides.push(typeof cmap === 'object' && cmap !== null ? asideOf(cmap, 'CmapProcessor', CMAP_CODE) : 'shape');
  } catch {
    // fontkit 3.0.0 reads that font and makes its processors without an error: its code is not that version's.
    asides.push('version');
  }
  const reason = reasonAmong(asides);
  return reason === undefined ? { fast: true } : { fast: false, reason };
}

/**
 * The fingerprint (`fingerprint`) of the source text of each further fontkit 3.0.0 function the text memory
 * (`rememberText`) rests on. A text found in the memory is not laid out: the calls of `getGlyph` its layout made are
 * made again instead (`FontBook.#measureKept`). That this leaves the font objects as the layout would, so that every
 * later layout gives what it gives without the memory, was read from fontkit 3.0.0's code, field by field: each field
 * a layout writes on an object that outlives it is written again before any read in each layout, or is the glyph
 * cache, which only `getGlyph` writes during a layout, or is the script selection (`selectsScriptAlike`), or holds a
 * value of the font file alone. That reading holds for that code only, so texts are kept and found only when these
 * functions, and those the faster lookups check (`FONTKIT_LOOKUP_CODE`, through `fontLookups`), are that version's
 * and sit where it has them (`textMemoryOpen`); otherwise renders with `rememberText: true` go on as without it.
 *
 * A name without a dot is a class: its source text holds its constructor and its methods as they were written, those
 * behind fontkit's cache of getters too, whose getter on the class is the same short wrapper for each. `Class.name`
 * is the method or getter the class has under that name, with `FONTKIT_LOOKUP_CODE`'s prefixes for the processors. A
 * class is checked on an object fontkit makes of it, with every class between it and `Object.prototype`, and a method
 * where an object of that class finds it, as the faster lookups check theirs. A shaper is a class fontkit uses by its
 * static methods and never makes objects of: `Shaper.name` is a static method, and its own static methods are exactly
 * those listed; `Shaper:name` is a function its `planFeatures` adds to a plan as a stage. The shapers are read from
 * the OpenType engine's `setup` on stand-in runs, one for each script fontkit can choose a shaper for
 * (`FONTKIT_SCRIPTS`), and each must be the one fontkit 3.0.0 chooses for that script (`SHAPER_SCRIPTS`), so that a
 * shaper registered in the process (fontkit's `registerShaper`) shuts the memory too. Two things the reading rests on
 * are data and functions of fontkit's modules that no checked text holds, so they are checked by what they do, on
 * objects of the probes: the scripts the script selection falls back to (its `DEFAULT_SCRIPTS`), which must be those
 * `selectsScriptAlike` takes (`scriptSelectionIsPublished`), and how `getGlyph` compares the code points of a call with
 * those of a cached glyph (its `needsCodePoints` and `hasCodePoints`, `glyphCacheIsPublished`). Not reached, and so not
 * checked: the other functions fontkit keeps in its modules and calls by name, such as `composeGlyphs` and the helpers
 * of the shapers and their stages, and the choice of the shaper itself, whose every answer is checked; the data
 * fields of the shapers, `scripts`, read only when a shaper is registered, and `zeroMarkWidths`, a setting of the
 * positions of one run; and restructure, the package that decodes the tables, which fontkit takes at any 3.x version.
 * Why each one is listed is said beside it.
 * @internal
 */
export const FONTKIT_LAYOUT_CODE: Readonly<Record<string, string>> = Object.freeze({
  // Starts each font object's glyph caches empty; behind the cache of `_layoutEngine`, makes the font's LayoutEngine.
  TTFFont: '0d1d552b061fc3:12633',
  // The layout entry: hands the text, features and script to the font object's layout engine.
  'TTFFont.layout': '16ce17e092cfba:149',
  // The first glyphs of every layout, one `getGlyph` call per character, with its code points, in text order.
  'TTFFont.glyphsForString': '0cc6bac7533dce:843',
  // `getGlyph` with the one code point, as the shapers and the end of every layout (the space) call it.
  'TTFFont.glyphForCodePoint': '1e01b1a138244a:109',
  // The call the memory records and makes again: a glyph with exactly the call's code points, whatever was made before.
  'TTFFont.getGlyph': '0215dc6586c061:625',
  // Writes the glyph cache for `getGlyph`.
  'TTFFont._getBaseGlyph': '1e489039e78b9e:344',
  // Writes the second glyph cache, by id and code points, for `getGlyph`.
  'TTFFont._getGlyphForCharacters': '0986216d30d313:254',
  // Sets the position of the stream the copies of a file share before a table is read.
  'TTFFont._getTableStream': '0478e8340e94b4:159',
  // Reads a table from that position and sets the position back.
  'TTFFont._decodeTable': '08884c7392e872:212',
  // Gives a font with GSUB or GPOS, and no `morx`, the OpenType engine; besides it keeps only fallback and `kern` ones.
  LayoutEngine: '11e99c83652340:3999',
  // Sets the OpenType engine up for every text with glyphs before it substitutes and positions, and cleans it up after.
  'LayoutEngine.layout': '1240886f3ddd6b:962',
  // Hands the run to the OpenType engine to substitute.
  'LayoutEngine.substitute': '10adccbd0c926c:104',
  // Positions the run from the glyphs' advances, by the OpenType engine, or by fontkit's fallback and `kern`.
  'LayoutEngine.position': '0a22a2e6088a76:928',
  // Calls `getGlyph` for the space after every text, and for each character that may be hidden.
  'LayoutEngine.hideDefaultIgnorables': '1ef2eaef04efbd:399',
  // Tells which characters those are.
  'LayoutEngine.isDefaultIgnorable': '15160377a287b7:696',
  // Makes the GSUB and GPOS processors, with no glyphs and no plan yet.
  OTLayoutEngine: '0cee318e327eac:2554',
  // Writes the glyphs, the shaper and the plan of each text first, after the script selection in GPOS, then GSUB.
  'OTLayoutEngine.setup': '156ab536c5f9b4:766',
  // Substitutes with GSUB, then calls `getGlyph` for each glyph of the run, with its code points.
  'OTLayoutEngine.substitute': '1ebecadecd8f71:219',
  // Positions with GPOS, then fixes the attachments.
  'OTLayoutEngine.position': '0e7f24aa4b68b6:577',
  // Lets go of the glyphs, the plan and the shaper of the text after each layout.
  'OTLayoutEngine.cleanup': '092b9c78efd6c8:82',
  // Selects the default script, language and features first, the state the script selection starts from.
  OTProcessor: '1e3428b89d3bbb:10444',
  // Finds the script in the table's list; `selectsScriptAlike` asks the same of the default scripts.
  'OTProcessor.findScript': '004b44fe31cb2e:237',
  // GSUB's processor: OTProcessor's constructor, and no field of its own.
  GSUBProcessor: '15c565b73ea0a1:4687',
  // GPOS's processor: OTProcessor's constructor, and no field of its own.
  GPOSProcessor: '1bd227f1100299:8617',
  // Writes the processor's glyphs and positions again before it reads them.
  'GPOS.fixAttachments': '1c227e3ec50848:192',
  // Fixes a glyph's id, code points, and whether it is a mark or a ligature, from the call's code points alone.
  Glyph: '1f83d36f9eb6bc:3886',
  // The glyph `getGlyph` makes for a TrueType font: Glyph's constructor, and its type.
  TTFGlyph: '13d198e1a33716:8150',
  // The glyph `getGlyph` makes for a CFF font: Glyph's constructor, and its type.
  CFFGlyph: '1e923af0180f6f:12171',
  // The glyph `getGlyph` makes for a font with `sbix`: TrueType's, and its type.
  SBIXGlyph: '03097b570f4fe9:1032',
  // The glyph `getGlyph` makes for a font with COLR and CPAL: Glyph's constructor, its type, its own box and layers.
  COLRGlyph: '192bb371ebb32e:1478',
  // Sets the position of the shared stream before a TrueType glyph's box is read.
  'TTFGlyph._getCBox': '1cf3c445696de1:465',
  // Sets the position of the shared stream before a TrueType glyph is read.
  'TTFGlyph._decode': '118a200ff19891:451',
  // Sets the position of the CFF table's stream before a CFF glyph is read.
  'CFFGlyph._getPath': '1c5b8c94591639:11903',
  // A COLR glyph's box, which a layout reads: from `_getCBox`, not from the layers, which skip `getGlyph`.
  'Glyph.cbox': '0ad09859db8db1:116',
  // A COLR glyph's path, behind its box: from `_getPath`.
  'Glyph.path': '0ad09859db8db1:116',
  // A COLR glyph's advance, which a layout reads: from `_getMetrics`.
  'Glyph.advanceWidth': '0ad09859db8db1:116',
  // A glyph's advance from `hmtx`, and its height from the box when the font has no `vmtx`.
  'Glyph._getMetrics': '18d8c60f7fc748:734',
  // A COLR glyph's box: that of its path.
  'Glyph._getCBox': '05b3d0dd7c588c:40',
  // A COLR glyph's path: an empty one.
  'Glyph._getPath': '0f39f694ef0828:36',
  // The plan of a text's features and stages, which `setup` makes for every text.
  ShapingPlan: '062525a0a923d7:2312',
  // Applies the plan's stages, the only caller of the processors' `applyFeatures` besides the Indic shaper.
  'ShapingPlan.process': '04c896156fc8f3:262',
  // A glyph of the run being shaped: `setup` gives it a copy of the glyph's code points, which `substitute` hands on.
  GlyphInfo: '159a04a5635fc6:1373',
  // The shaper of Latin and of every script no other is chosen for; the class every other shaper extends.
  DefaultShaper: '12682e25adaa41:1332',
  // Plans the features and stages of a text, then assigns the features to its glyphs.
  'DefaultShaper.plan': '05b9d4644395b5:209',
  // Adds the features every text starts with.
  'DefaultShaper.planPreprocessing': '0f7f40b44497a1:154',
  // Adds the default shaper's own features: none.
  'DefaultShaper.planFeatures': '0611d623025f4e:21',
  // Adds the features every text ends with, and the caller's.
  'DefaultShaper.planPostprocessing': '0f8760a74e4da0:143',
  // Reorders marks as the default shaper does: not at all.
  'DefaultShaper.reorderMarks': '1c53c1fb9e150b:39',
  // Composes characters through `glyphForCodePoint`, and marks fractions.
  'DefaultShaper.assignFeatures': '01569bd496dd4e:628',
  // The Universal Shaping Engine, for the scripts fontkit gives it.
  UniversalShaper: '15f4f26411bbe1:1435',
  // Adds its stages and features.
  'UniversalShaper.planFeatures': '15a0011e931a36:550',
  // Decomposes characters through `glyphForCodePoint`.
  'UniversalShaper.assignFeatures': '1b4adc01cbe2f1:393',
  // Its stages: syllables, flags, reph and pre-base forms, and the reordering, which looks up the dotted circle.
  'UniversalShaper:setupSyllables': '0a41e7c3895ecd:785',
  'UniversalShaper:clearSubstitutionFlags': '0484169cd34c55:103',
  'UniversalShaper:recordRphf': '1c67a10dfc6b6a:143',
  'UniversalShaper:recordPref': '0af52ebc20e4ff:123',
  'UniversalShaper:reorder': '12853a6a2324a6:1452',
  // The Arabic shaper, for the scripts fontkit gives it.
  ArabicShaper: '003f3f7cee729e:1690',
  // Adds the joining features in their stages.
  'ArabicShaper.planFeatures': '122813d3862f0c:192',
  // Reorders marks as Arabic needs.
  'ArabicShaper.reorderMarks': '19dd17c7e7bd21:624',
  // Assigns the joining forms.
  'ArabicShaper.assignFeatures': '11f859b781daf0:713',
  // The Indic shaper, for the scripts fontkit gives it.
  IndicShaper: '02016839751bf8:1640',
  // Adds its stages and features.
  'IndicShaper.planFeatures': '18924116911487:917',
  // Decomposes characters through `glyphForCodePoint`.
  'IndicShaper.assignFeatures': '12be23556abef3:418',
  // Its stages: syllables, and the reorderings, the first of which looks up the dotted circle and the virama.
  'IndicShaper:setupSyllables': '00a1fb5ab3d2b1:708',
  'IndicShaper:initialReordering': '0709e15aec44a2:6657',
  'IndicShaper:finalReordering': '0b47405278ee24:5638',
  // The Hangul shaper.
  HangulShaper: '16f025a1544c81:779',
  // Adds the jamo features.
  'HangulShaper.planFeatures': '100725b35ceb6b:81',
  // Composes and decomposes syllables through `glyphForCodePoint`.
  'HangulShaper.assignFeatures': '02597cdd88f0b9:588',
  // The Hebrew shaper.
  HebrewShaper: '1022b260115da8:234',
  // Composes presentation forms through `glyphForCodePoint`, and reorders marks.
  'HebrewShaper.assignFeatures': '171303a512b7ea:166',
  // The Myanmar shaper.
  MyanmarShaper: '108ab8870101d0:395',
  // Adds its stages and features.
  'MyanmarShaper.planFeatures': '0ef6907258f9d0:287',
  // Its stages: syllables, and the reordering, which looks up the dotted circle.
  'MyanmarShaper:setupSyllables': '0043b79b10fe9c:667',
  'MyanmarShaper:reorderMyanmar': '1b4f171e0dc8b5:461',
  // The Thai and Lao shaper.
  ThaiShaper: '1a1b297a7f7209:281',
  // Decomposes and moves marks through `glyphForCodePoint`.
  'ThaiShaper.assignFeatures': '1b1c9db2a31468:205',
});

/**
 * The script fontkit 3.0.0 lays a text out with when it is not given one: the value of its map of Unicode scripts
 * (`layout/Script.js`) for the first character of the text with a script of its own, in the order of that map, one
 * OpenType tag or two (the newer first). With the default scripts (`DFLT`, `dflt`, and `latn` among these), the tags
 * of these are what a layout table's script selection can give, and these, those tags and `undefined` (for a script
 * the map lacks) what fontkit chooses the shaper of a text for.
 * @internal
 */
export const FONTKIT_SCRIPTS: readonly (string | readonly string[])[] = Object.freeze(
  [
    'aghb', 'arab', 'armi', 'armn', 'avst', 'bali', 'bamu', 'bass', 'batk', ['bng2', 'beng'], 'bopo', 'brah', 'brai', 'bugi', 'buhd',
    'cakm', 'cans', 'cari', 'cham', 'cher', 'copt', 'cprt', 'cyrl', ['dev2', 'deva'], 'dsrt', 'dupl', 'egyp', 'elba', 'ethi', 'geor',
    'glag', 'goth', 'gran', 'grek', ['gjr2', 'gujr'], ['gur2', 'guru'], 'hang', 'hani', 'hano', 'hebr', 'hira', 'hmng', 'hrkt', 'ital',
    'java', 'kali', 'kana', 'khar', 'khmr', 'khoj', ['knd2', 'knda'], 'kthi', 'lana', 'lao ', 'latn', 'lepc', 'limb', 'lina', 'linb',
    'lisu', 'lyci', 'lydi', 'mahj', 'mand', 'mani', 'mend', 'merc', 'mero', ['mlm2', 'mlym'], 'modi', 'mong', 'mroo', 'mtei',
    ['mym2', 'mymr'], 'narb', 'nbat', 'nko ', 'ogam', 'olck', 'orkh', ['ory2', 'orya'], 'osma', 'palm', 'pauc', 'perm', 'phag', 'phli',
    'phlp', 'phnx', 'plrd', 'prti', 'rjng', 'runr', 'samr', 'sarb', 'saur', 'shaw', 'shrd', 'sidd', 'sind', 'sinh', 'sora', 'sund',
    'sylo', 'syrc', 'tagb', 'takr', 'tale', 'talu', ['tml2', 'taml'], 'tavt', ['tel2', 'telu'], 'tfng', 'tglg', 'thaa', 'thai', 'tibt',
    'tirh', 'ugar', 'vai ', 'wara', 'xpeo', 'xsux', 'yi  ', 'zinh', 'zyyy', 'zzzz',
  ].map((value) => (Array.isArray(value) ? Object.freeze(value) : value)),
);

/**
 * The scripts fontkit 3.0.0 registers each of its shapers for, as it registers them; any other script gets
 * `DefaultShaper`. fontkit chooses the shaper of the first tag of a script that has one.
 * @internal
 */
export const SHAPER_SCRIPTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  DefaultShaper: ['latn', 'DFLT'],
  UniversalShaper: [
    'bali', 'batk', 'brah', 'bugi', 'buhd', 'cakm', 'cham', 'dupl', 'egyp', 'gran', 'hano', 'java', 'kthi', 'kali', 'khar', 'khoj', 'sind',
    'lepc', 'limb', 'mahj', 'mtei', 'modi', 'hmng', 'rjng', 'saur', 'shrd', 'sidd', 'sund', 'sylo', 'tglg', 'tagb', 'tale', 'lana', 'tavt',
    'takr', 'tibt', 'tfng', 'tirh',
  ],
  ArabicShaper: ['arab', 'mong', 'syrc', 'nko ', 'phag', 'mand', 'mani', 'phlp'],
  IndicShaper: ['bng2', 'beng', 'dev2', 'deva', 'gjr2', 'gujr', 'guru', 'gur2', 'knda', 'knd2', 'mlm2', 'mlym', 'ory2', 'orya', 'taml', 'tml2', 'telu', 'tel2', 'khmr', 'sinh'],
  HangulShaper: ['hang'],
  HebrewShaper: ['hebr'],
  MyanmarShaper: ['mym2'],
  ThaiShaper: ['thai', 'lao '],
});

/** The scripts the renderer hands fontkit itself (`Shaping`, `NeutralScript`); each is in `FONTKIT_SCRIPTS` too. */
const RENDERER_SCRIPTS = Object.keys({ hebr: true, arab: true, latn: true, grek: true, cyrl: true } satisfies Record<NonNullable<Shaping['script']>, true>);

/** Every value fontkit can choose a shaper for (see `FONTKIT_SCRIPTS`), once each. */
const CHOSEN_FOR: readonly (string | readonly string[] | undefined)[] = [
  ...new Set<string | readonly string[] | undefined>([...FONTKIT_SCRIPTS, ...FONTKIT_SCRIPTS.flat(), 'DFLT', 'dflt', ...RENDERER_SCRIPTS, undefined]),
];

/** The shaper fontkit 3.0.0 chooses for `script` (`SHAPER_SCRIPTS`): that of its first tag with one, else the default. */
const SHAPER_OF_TAG = new Map(Object.entries(SHAPER_SCRIPTS).flatMap(([name, tags]) => tags.map((tag) => [tag, name] as const)));
const shaperFor = (script: string | readonly string[] | undefined): string => {
  for (const tag of typeof script === 'string' || script === undefined ? [script] : script) {
    const name = tag === undefined ? undefined : SHAPER_OF_TAG.get(tag);
    if (name !== undefined) return name;
  }
  return 'DefaultShaper';
};

/** The methods `FONTKIT_LAYOUT_CODE` checks of a font object, its layout engine, its OpenType engine and a COLR glyph. */
const FONT_LAYOUT_METHODS = ['layout', 'glyphsForString', 'glyphForCodePoint', 'getGlyph', '_getBaseGlyph', '_getGlyphForCharacters', '_getTableStream', '_decodeTable'] as const;
const LAYOUT_ENGINE_METHODS = ['layout', 'substitute', 'position', 'hideDefaultIgnorables', 'isDefaultIgnorable'] as const;
const OPENTYPE_ENGINE_METHODS = ['setup', 'substitute', 'position', 'cleanup'] as const;
const GLYPH_MEMBERS = ['cbox', 'path', 'advanceWidth', '_getMetrics', '_getCBox', '_getPath'] as const;

/**
 * Whether the text memory may keep and find texts in this thread (`textMemoryOpen`), once asked; `undefined` before.
 * `expected`: what fontkit's layout code is taken to be (`FONTKIT_LAYOUT_CODE`). For tests, which set `open` back to
 * `undefined` to have it asked again.
 * @internal
 */
export const textMemoryGate: { expected: Readonly<Record<string, string>>; open: boolean | undefined } = {
  expected: FONTKIT_LAYOUT_CODE,
  open: undefined,
};

/**
 * `undefined` when the prototypes of `instance` are, in order, those of the classes `names`, each with the source text
 * `textMemoryGate.expected` has under its name, and then `Object.prototype`: made of exactly those classes. Else why
 * not (`Aside`).
 */
const classesAside = (instance: unknown, names: readonly string[]): Aside | undefined => {
  if (typeof instance !== 'object' || instance === null) return 'shape';
  let at = Object.getPrototypeOf(instance) as object | null;
  for (const name of names) {
    const made: unknown = at === null ? undefined : Object.getOwnPropertyDescriptor(at, 'constructor')?.value;
    if (typeof made !== 'function' || (made as { prototype?: unknown }).prototype !== at) return 'shape';
    if (codeOf(made) !== textMemoryGate.expected[name]) return 'version';
    at = Object.getPrototypeOf(at) as object | null;
  }
  return at === Object.prototype ? undefined : 'shape';
};

/**
 * `undefined` when `shaper` is fontkit 3.0.0's shaper `name`: its source text; as its own functions exactly the static
 * methods `textMemoryGate.expected` lists for it (`name.method`), each with its text; extending `base`, the default
 * shaper, or for the default shaper itself, no class. Else why not (`Aside`).
 */
const shaperAside = (name: string, shaper: unknown, base: unknown): Aside | undefined => {
  const expected = textMemoryGate.expected;
  if (typeof shaper !== 'function') return 'shape';
  if (codeOf(shaper) !== expected[name]) return 'version';
  if (Object.getPrototypeOf(shaper) !== (name === 'DefaultShaper' ? Function.prototype : base)) return 'shape';
  const listed = Object.keys(expected).filter((key) => key.startsWith(`${name}.`));
  const own = Object.entries(Object.getOwnPropertyDescriptors(shaper)).filter(([, property]) => property.get !== undefined || property.set !== undefined || typeof property.value === 'function');
  if (own.length !== listed.length) return 'shape';
  return reasonAmong(
    own.map(([key, property]) => {
      if (!listed.includes(`${name}.${key}`) || typeof property.value !== 'function') return 'shape';
      return codeOf(property.value as object) === expected[`${name}.${key}`] ? undefined : 'version';
    }),
  );
};

/**
 * `undefined` when the functions `planFeatures` of fontkit's shaper `name` adds to `plan` as stages are, in the order
 * first added, those `textMemoryGate.expected` lists for it (`name:function`), each with its text. Else why not.
 */
const stagesAside = (name: string, plan: unknown): Aside | undefined => {
  const expected = textMemoryGate.expected;
  const stages: unknown = ownValue(plan, 'stages');
  if (!Array.isArray(stages)) return 'shape';
  const made = [...new Set(stages.filter((stage) => typeof stage === 'function'))] as ((...args: never[]) => unknown)[];
  const listed = Object.keys(expected).filter((key) => key.startsWith(`${name}:`));
  if (made.length !== listed.length) return 'shape';
  return reasonAmong(made.map((stage, i) => (codeOf(stage) === expected[listed[i]!] ? undefined : 'version')));
};

/** The own data property `name` of `owner`, as fontkit's constructors set them; `undefined` for anything else. */
const ownValue = (owner: unknown, name: string): unknown =>
  typeof owner === 'object' && owner !== null ? Object.getOwnPropertyDescriptor(owner, name)?.value : undefined;

/**
 * Two font files of a table directory and little else, which fontkit makes font objects of without reading a glyph: a
 * TrueType one with the GSUB and GPOS tables of `PROBE_FONT` and empty `glyf` and `sbix` tables, whose `getGlyph`
 * makes `sbix` glyphs and whose base glyphs are TrueType's; and an OpenType one with empty `CFF `, `COLR` and `CPAL`
 * tables, whose `getGlyph` makes COLR glyphs and whose base glyphs are CFF's. Big-endian; fontkit does not read the
 * checksums.
 */
const LAYOUT_PROBES = [
  [
    '00010000 0004 0040 0002 0000', // TrueType, 4 tables
    '47504f53 00000000 0000004c 00000010', // GPOS at 76, 16 bytes
    '47535542 00000000 0000005c 00000010', // GSUB at 92, 16 bytes
    '676c7966 00000000 0000006c 00000000', // glyf at 108, empty
    '73626978 00000000 0000006c 00000000', // sbix at 108, empty
    '00010000 000a 000c 000e 0000 0000 0000', // GPOS 1.0: empty lists of scripts, features and lookups
    '00010000 000a 000c 000e 0000 0000 0000', // GSUB 1.0: the same
  ],
  [
    '4f54544f 0003 0020 0001 0010', // OpenType with CFF, 3 tables
    '43464620 00000000 0000003c 00000000', // CFF at 60, empty
    '434f4c52 00000000 0000003c 00000000', // COLR at 60, empty
    '4350414c 00000000 0000003c 00000000', // CPAL at 60, empty
  ],
].map((parts) => parts.join('').replaceAll(' ', ''));

interface ProbeFont {
  _layoutEngine: unknown;
  getGlyph(id: number, codePoints: number[]): unknown;
  _getBaseGlyph(id: number, codePoints: number[]): unknown;
}

/** A glyph run as fontkit's OpenType engine reads it in `setup`. */
interface StandInRun {
  glyphs: { id: number; codePoints: number[] }[];
  script: string | readonly string[] | undefined;
  language: undefined;
  direction: 'ltr';
  features: Record<string, boolean>;
}
interface OpenTypeEngine {
  setup(run: StandInRun): void;
}

/**
 * Whether the shapers fontkit's OpenType engine chooses, for every script it can choose one for (`CHOSEN_FOR`), are
 * fontkit 3.0.0's for that script (`shaperFor`), with their static methods and the stages they add, and the plan and
 * the glyphs `setup` makes are its `ShapingPlan` and `GlyphInfo`. Read from the probe's `engine`, whose `setup` is
 * checked: its tables list no script, so the shaper is chosen for the stand-in run's own script; a stand-in takes the
 * shaper's place for the rest of `setup`, so that no shaper runs, and keeps the plan and the glyph handed to it.
 */
function shapersArePublished(font: ProbeFont, engine: OpenTypeEngine): boolean {
  let chosen: unknown;
  let made: { plan: unknown; glyph: unknown } | undefined;
  const standIn = { plan: (plan: unknown, glyphs: readonly unknown[]): void => void (made ??= { plan, glyph: glyphs[0] }) };
  const shapers = new Map<string, unknown>();
  Object.defineProperty(engine, 'shaper', {
    configurable: true,
    get: () => standIn,
    set(shaper: unknown) {
      chosen = shaper;
    },
  });
  try {
    const run = (script: StandInRun['script'], glyphs: StandInRun['glyphs'] = []): void =>
      engine.setup({ glyphs, script, language: undefined, direction: 'ltr', features: {} });
    run('latn', [{ id: 0, codePoints: [] }]);
    for (const script of CHOSEN_FOR) {
      chosen = undefined;
      run(script);
      const name = shaperFor(script);
      if (shapers.has(name) && shapers.get(name) !== chosen) return false;
      shapers.set(name, chosen);
    }
  } finally {
    delete (engine as { shaper?: unknown }).shaper;
  }
  const base = shapers.get('DefaultShaper');
  const names = Object.keys(SHAPER_SCRIPTS);
  if (
    shapers.size !== names.length ||
    !names.every((name) => shaperAside(name, shapers.get(name), base) === undefined) ||
    classesAside(made?.plan, ['ShapingPlan']) !== undefined ||
    asideOf(made!.plan as object, 'ShapingPlan', ['process'], textMemoryGate.expected) !== undefined ||
    classesAside(made?.glyph, ['GlyphInfo']) !== undefined
  ) {
    return false;
  }
  // The stages each shaper adds, on a plan of its own, by its checked `planFeatures`.
  const Plan = (made!.plan as { constructor: new (font: unknown, script: string, direction: string) => object }).constructor;
  return names.every((name) => {
    const plan = new Plan(font, SHAPER_SCRIPTS[name]![0]!, 'ltr');
    (shapers.get(name) as { planFeatures(plan: object): void }).planFeatures(plan);
    return stagesAside(name, plan) === undefined;
  });
}

/** An OpenType processor as its script selection leaves it. */
interface ProbeProcessor {
  selectScript(script: string, language?: string, direction?: string): unknown;
  readonly script: unknown;
  readonly language: unknown;
  readonly features: unknown;
  readonly direction: unknown;
}

/**
 * Whether fontkit's script selection falls back as fontkit 3.0.0's does, which `selectsScriptAlike` relies on, on
 * processors of the probe's class `Processor` (checked) with a stand-in table that lists one script: a script the
 * table lacks selects the one listed when it is one of `DEFAULT_SCRIPTS`, and when it is another (`cyrl`), leaves the
 * processor as it was, with the script, language, features and direction selected before; a script listed is
 * selected. The scripts it falls back to are data of fontkit's module, which no checked text holds.
 */
function scriptSelectionIsPublished(font: unknown, Processor: new (font: unknown, table: unknown) => ProbeProcessor): boolean {
  const listing = (tag: string) => ({ scriptList: [{ tag, script: { defaultLangSys: { featureIndexes: [] }, langSysRecords: [] } }], featureList: [] });
  const stateOf = (processor: ProbeProcessor): unknown[] => [processor.script, processor.language, processor.features, processor.direction];
  // A default listed alone: selected for a script the table lacks, and for itself.
  for (const tag of DEFAULT_SCRIPTS as readonly string[]) {
    const table = listing(tag);
    const processor = new Processor(font, table);
    if (processor.selectScript('zzzz', undefined, 'rtl') !== tag || processor.script !== table.scriptList[0]!.script || processor.direction !== 'rtl') return false;
    if (processor.selectScript(tag) !== tag) return false;
  }
  // Another script listed alone: selected for itself; for a script the table lacks, everything stays.
  const table = listing('cyrl');
  const processor = new Processor(font, table);
  if (processor.selectScript('cyrl') !== 'cyrl' || processor.script !== table.scriptList[0]!.script) return false;
  const before = stateOf(processor);
  return processor.selectScript('zzzz', undefined, 'rtl') === 'cyrl' && stateOf(processor).every((value, i) => value === before[i]);
}

/**
 * Whether the glyph caches of the probe's font object behave as fontkit 3.0.0's, as the text memory's replay relies
 * on: `getGlyph` of an id gives a glyph of that id with exactly the code points of the call, none for a call without;
 * the same object again for the same code points in a new array, whatever was asked between; and a call made again
 * writes nothing. How a call's code points are compared with a cached glyph's is decided by functions of fontkit's
 * module, which no checked text holds.
 */
function glyphCacheIsPublished(font: ProbeFont): boolean {
  const id = 7;
  const calls = [[], [0x61], [0x62], [0x61, 0x62], [0x61, 0x63]];
  const glyphs = calls.map((codePoints) => font.getGlyph(id, [...codePoints]) as { id?: unknown; codePoints?: unknown } | null);
  const cachesOf = (): unknown[] => ['_glyphs', '_glyphsByCharacters'].flatMap((name) => Object.entries(ownValue(font, name) as object).flat());
  const caches = cachesOf();
  for (const [i, glyph] of glyphs.entries()) {
    const codePoints = glyph?.codePoints;
    if (glyph?.id !== id || !Array.isArray(codePoints) || codePoints.length !== calls[i]!.length || calls[i]!.some((codePoint, k) => codePoints[k] !== codePoint)) return false;
    if (glyphs.indexOf(glyph) !== i) return false;
  }
  if (!calls.slice(1).every((codePoints, i) => font.getGlyph(id, [...codePoints]) === glyphs[i + 1])) return false;
  const after = cachesOf();
  return after.length === caches.length && after.every((value, i) => value === caches[i]);
}

/**
 * Whether fontkit's layout code is the code of the version this package depends on, as published, as far as the text
 * memory rests on it: the faster lookups' checks (`fontLookups`), then `FONTKIT_LAYOUT_CODE`'s, on objects fontkit
 * makes of `LAYOUT_PROBES`, each method checked before it is called and each class on an object it made. Anything not
 * as expected, an error included, answers `false`.
 */
function layoutCodeIsPublished(): boolean {
  if (!fontLookups().fast) return false;
  const expected = textMemoryGate.expected;
  const none = (...asides: (Aside | undefined)[]): boolean => asides.every((aside) => aside === undefined);
  try {
    const [trueType, other] = LAYOUT_PROBES.map((hex) => fontkit.create(Buffer.from(hex, 'hex')) as unknown as ProbeFont) as [ProbeFont, ProbeFont];
    for (const font of [trueType, other]) {
      if (!none(classesAside(font, ['TTFFont']), asideOf(font, 'TTFFont', FONT_CODE), asideOf(font, 'TTFFont', FONT_LAYOUT_METHODS, expected))) return false;
    }
    const layoutEngine = trueType._layoutEngine;
    if (!none(classesAside(layoutEngine, ['LayoutEngine']), asideOf(layoutEngine as object, 'LayoutEngine', LAYOUT_ENGINE_METHODS, expected))) return false;
    const engine = ownValue(layoutEngine, 'engine');
    if (!none(classesAside(engine, ['OTLayoutEngine']), asideOf(engine as object, 'OTLayoutEngine', OPENTYPE_ENGINE_METHODS, expected))) return false;
    const gsub = ownValue(engine, 'GSUBProcessor');
    const gpos = ownValue(engine, 'GPOSProcessor');
    if (
      !none(
        classesAside(gsub, ['GSUBProcessor', 'OTProcessor']),
        classesAside(gpos, ['GPOSProcessor', 'OTProcessor']),
        asideOf(gsub as object, 'OTProcessor', ['findScript'], expected),
        asideOf(gpos as object, 'OTProcessor', ['findScript'], expected),
        asideOf(gpos as object, 'GPOS', ['fixAttachments'], expected),
      )
    ) {
      return false;
    }
    if (!shapersArePublished(trueType, engine as OpenTypeEngine)) return false;
    const sbix = trueType.getGlyph(0, [0x61]);
    const trueTypeGlyph = trueType._getBaseGlyph(1, [0x62]);
    const colr = other.getGlyph(0, [0x61]);
    const cff = other._getBaseGlyph(1, [0x62]);
    if (
      !none(
        classesAside(sbix, ['SBIXGlyph', 'TTFGlyph', 'Glyph']),
        classesAside(trueTypeGlyph, ['TTFGlyph', 'Glyph']),
        asideOf(trueTypeGlyph as object, 'TTFGlyph', ['_getCBox', '_decode'], expected),
        classesAside(colr, ['COLRGlyph', 'Glyph']),
        asideOf(colr as object, 'Glyph', GLYPH_MEMBERS, expected),
        classesAside(cff, ['CFFGlyph', 'Glyph']),
        asideOf(cff as object, 'CFFGlyph', ['_getPath'], expected),
      )
    ) {
      return false;
    }
    // What no checked text holds, by what it does.
    const Processor = (gsub as { constructor: new (font: unknown, table: unknown) => ProbeProcessor }).constructor;
    return scriptSelectionIsPublished(trueType, Processor) && glyphCacheIsPublished(trueType);
  } catch {
    return false;
  }
}

/**
 * Whether renders with `rememberText: true` keep and find texts in this thread: only when fontkit's layout code is the
 * published code of the version this package depends on (`FONTKIT_LAYOUT_CODE`). Asked on the first render that
 * would use the memory, and kept for the thread; with the answer `false`, such renders keep and find nothing and leave
 * the font objects as fontkit makes them, as with `rememberText: false`.
 * @internal
 */
export function textMemoryOpen(): boolean {
  textMemoryGate.open ??= layoutCodeIsPublished();
  return textMemoryGate.open;
}

/**
 * A kept file the memory forgets: the lookup tables of its parse are given back once no render holds it any longer
 * (`withFasterLookups`).
 */
const dropped = (kept: Kept): void => keepFile(accountOf(kept.font.directory), false);

/**
 * Font files parsed once and kept across renders, keyed by the SHA-256 of their bytes and their length,
 * never by family or by the array they came in: the same bytes in another array are found again, and two
 * different files of the same family, weight and style are never taken for each other. A font is kept once
 * it is accepted for a render: a file refused when it is read (not a font, a collection, a variable font) is
 * read and refused again each time. A file broken deeper, in a table read only when it is first used, is
 * kept, and fails where it fails without the memory: a table that cannot be read is not kept, so it is read
 * again, and fails again, the next time. At most `maxFonts` files and `maxBytes` bytes of files are kept;
 * past either, the one used least recently is forgotten. What is kept is the bytes and fontkit's tables read
 * from them, which do not depend on any document; each use gets its own copy (see `copyOf`), so a result
 * never depends on what was rendered before or at the same time.
 * @internal
 */
export class FontMemory {
  /** Kept fonts by key, least recently used first. */
  readonly #kept = new Map<string, Kept>();
  #bytes = 0;
  /** Files found and files read, for tests. */
  hits = 0;
  misses = 0;

  readonly maxFonts: number;
  readonly maxBytes: number;

  constructor(maxFonts: number = MAX_KEPT_FONTS, maxBytes: number = MAX_KEPT_FONT_BYTES) {
    this.maxFonts = maxFonts;
    this.maxBytes = maxBytes;
  }

  /**
   * Two parsed fonts of the file, one to lay out with and one to draw with, from the memory or read now.
   * The second is `undefined` for a file the memory cannot keep. Throws as `parse` does. `file` is the file's
   * number while this memory keeps it, the key by which the text memory knows the file: given when the file is kept,
   * the same each time it is found again, and never given to another file in the process, so a file forgotten and
   * read again gets a new one. `undefined` for a file the memory does not keep.
   */
  open(input: FontInput, room: Room = NO_BOUND): Opened {
    const key = fontKey(input.data);
    let kept = this.#kept.get(key);
    if (kept) {
      this.hits += 1;
      this.#kept.delete(key);
      this.#kept.set(key, kept);
      return opened(kept);
    }
    this.misses += 1;
    const { data, kept: tables } = contained(input, room);
    kept = keep(parse(input, data), data.length, tables);
    if (kept.bytes <= this.maxBytes && this.maxFonts > 0) {
      const mine: Kept = { ...kept, file: nextFile };
      kept = mine;
      nextFile += 1;
      this.#kept.set(key, mine);
      this.#bytes += mine.bytes;
      keepFile(accountOf(mine.font.directory), true);
      // A font that passed a bound, or was stopped half read, is not kept: the next render reads it anew.
      mine.owner.forget = () => {
        if (this.#kept.get(key) !== mine) return;
        this.#kept.delete(key);
        this.#bytes -= mine.bytes;
        dropped(mine);
      };
      this.trim();
    }
    return opened(kept);
  }

  /**
   * Forgets the fonts used least recently until the rest is within the bounds: files, their bytes, and the memory
   * what was read of them is counted for (`MAX_KEPT_CHARGE`).
   */
  trim(): void {
    let charge = 0;
    for (const { owner } of this.#kept.values()) charge += owner.charge;
    for (const [oldest, gone] of this.#kept) {
      if (this.#kept.size <= this.maxFonts && this.#bytes <= this.maxBytes && charge <= MAX_KEPT_CHARGE) break;
      this.#kept.delete(oldest);
      this.#bytes -= gone.bytes;
      charge -= gone.owner.charge;
      dropped(gone);
    }
  }

  /** Fonts kept. */
  get size(): number {
    return this.#kept.size;
  }

  /** Bytes of the font files kept. */
  get bytes(): number {
    return this.#bytes;
  }

  /** The fonts kept, least recently used first, for tests. */
  kept(): Font[] {
    return [...this.#kept.values()].map((kept) => kept.font);
  }

  /** Forgets every font, and starts counting again. */
  clear(): void {
    for (const kept of this.#kept.values()) dropped(kept);
    this.#kept.clear();
    this.#bytes = 0;
    this.hits = 0;
    this.misses = 0;
  }
}

/** The font memory that renders share, unless a render turns it off with `rememberFonts: false`. @internal */
export const fontMemory: FontMemory = new FontMemory();
registerMemory('fonts', () => fontMemory.clear());

/** The most bytes the shaped texts kept across renders take, in all, counted as `TextMemory` counts them. */
export const MAX_TEXT_MEMORY_BYTES = 4_000_000;
/**
 * What an entry of the text memory is counted for besides its key and its packed run: its place in the map, the
 * objects that hold it and the key's own header. Measured at most 318 bytes on Node 26 (an entry of a text of one
 * character in a map half full, the most an entry takes), so that the count is an upper bound of the memory held.
 */
const ENTRY_BYTES = 320;
/** The multiplier that packs a glyph id or a code unit offset with a count of code points in one number of a `TextEntry`. */
const PACKED = 8192;
/** A recorded call of the shaper made for the space character, U+0020, which it looks up after every text. */
const THE_SPACE = -1;
/** The most numbers of recorded calls kept for one text: two a call, far more than the calls of a text of `MAX_SHAPED` units. */
const MAX_CALL_NUMBERS = 8 * MAX_SHAPED + 64;

/** Whether a number is a glyph id that a `TextEntry` holds: a whole number from 0 to 65,535. */
const isGlyphId = (id: number): boolean => Number.isInteger(id) && id >= 0 && id <= 0xffff;

/**
 * Where the code points `characters` start a run of `text` at the code unit `from`: the code unit after them, or -1
 * when they are not the code points there, one by one (an unpaired surrogate is a code point of its own, as fontkit
 * reads it).
 */
const spellsFrom = (text: string, from: number, characters: readonly number[]): number => {
  let at = from;
  for (const codePoint of characters) {
    if (at >= text.length || text.codePointAt(at) !== codePoint) return -1;
    at += codePoint > 0xffff ? 2 : 1;
  }
  return at;
};

/** `count` code points of `text` from the code unit `from`, in a new array, as fontkit passes them to `getGlyph`. */
const codePointsAt = (text: string, from: number, count: number): number[] => {
  const codePoints: number[] = [];
  let at = from;
  for (let k = 0; k < count; k += 1) {
    const codePoint = text.codePointAt(at)!;
    codePoints.push(codePoint);
    at += codePoint > 0xffff ? 2 : 1;
  }
  return codePoints;
};

/**
 * A text shaped in an earlier render, as the text memory keeps it: the advance in font units, and in `data`, one
 * `Int32Array` over memory outside the heap, for each glyph its id times `PACKED` plus the number of code points it
 * covers, then four positions a glyph (as a kept run holds them), then two numbers for each call of `getGlyph` the
 * shaper made, in order: the glyph id, and where in the text its code points start (in code units) times `PACKED`
 * plus how many there are, or `THE_SPACE`. No code point is stored: on a hit they are read from the text in hand,
 * which is the text of the key.
 */
class TextEntry {
  readonly units: number;
  readonly glyphs: number;
  readonly data: Int32Array;

  constructor(units: number, glyphs: number, data: Int32Array) {
    this.units = units;
    this.glyphs = glyphs;
    this.data = data;
  }
}

/**
 * The entry for a run `measure` has just shaped from `text`, with the calls of `getGlyph` recorded while it was
 * shaped; `undefined` when it cannot be kept: its glyphs do not spell `text` in order (`spellsText`), a glyph id is
 * outside what an entry holds, or a position is not a whole number that an `Int32Array` holds (`isInt32`).
 */
const entryOf = (run: GlyphRun, text: string, units: number, calls: readonly number[]): TextEntry | undefined => {
  const { glyphs, positions } = run;
  const n = glyphs.length;
  if (positions.length !== n || !spellsText(glyphs, text)) return undefined;
  const data = new Int32Array(new ArrayBuffer((5 * n + calls.length) * 4));
  for (let i = 0; i < n; i += 1) {
    const glyph = glyphs[i]!;
    const { xAdvance, yAdvance, xOffset, yOffset } = positions[i]!;
    if (!isGlyphId(glyph.id) || !isInt32(xAdvance) || !isInt32(yAdvance) || !isInt32(xOffset) || !isInt32(yOffset)) return undefined;
    data[i] = glyph.id * PACKED + glyph.codePoints.length;
    data[n + 4 * i] = xAdvance;
    data[n + 4 * i + 1] = yAdvance;
    data[n + 4 * i + 2] = xOffset;
    data[n + 4 * i + 3] = yOffset;
  }
  data.set(calls, 5 * n);
  return new TextEntry(units, n, data);
};

/**
 * Texts shaped by earlier renders that allow it (`rememberText`), kept across renders, so that a later render does
 * not shape them again. Keyed by the number of the font file in the font memory (`FontMemory.open`), the features
 * of the text that the font has, the script of a piece without one of its own, and the text itself as it is handed
 * to the shaper, compared exactly; never by the size, from which the width is computed as for a text shaped. A
 * text is kept only once its shaping has returned, and only when its glyphs spell it in order and its positions are
 * whole numbers (`entryOf`). In two generations: new entries go into the recent one, which becomes the older one
 * when it would pass half of `maxBytes`, the old older one forgotten; an entry found in the older generation moves
 * into the recent one. So an entry not used lives until two generations have been filled after its last use, and
 * the memory never counts more than `maxBytes`: 2 bytes a code unit of its key, its packed run and `ENTRY_BYTES`
 * for each entry. Read only by `FontBook.measure`, for the text of its key; nothing else returns an entry, and
 * nothing of an entry reaches an error.
 * @internal
 */
export class TextMemory {
  #recent = new Map<string, TextEntry>();
  #older = new Map<string, TextEntry>();
  #recentBytes = 0;
  #olderBytes = 0;
  /** Texts found and texts not found, for tests. */
  hits = 0;
  misses = 0;

  readonly maxBytes: number;

  constructor(maxBytes: number = MAX_TEXT_MEMORY_BYTES) {
    this.maxBytes = maxBytes;
  }

  /** The entry of `key`, moved into the recent generation when it was in the older one. For `FontBook.measure` alone. */
  get(key: string): TextEntry | undefined {
    const recent = this.#recent.get(key);
    if (recent !== undefined) {
      this.hits += 1;
      return recent;
    }
    const older = this.#older.get(key);
    if (older === undefined) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    this.#older.delete(key);
    this.#olderBytes -= costOf(key, older);
    this.#put(key, older);
    return older;
  }

  /** Keeps `entry` under `key`; one larger than half of `maxBytes` is not kept. For `FontBook.measure` alone. */
  set(key: string, entry: TextEntry): void {
    if (!this.#recent.has(key) && !this.#older.has(key)) this.#put(key, entry);
  }

  #put(key: string, entry: TextEntry): void {
    const cost = costOf(key, entry);
    if (cost * 2 > this.maxBytes) return;
    if ((this.#recentBytes + cost) * 2 > this.maxBytes) {
      this.#older = this.#recent;
      this.#olderBytes = this.#recentBytes;
      this.#recent = new Map();
      this.#recentBytes = 0;
    }
    this.#recent.set(key, entry);
    this.#recentBytes += cost;
  }

  /** Texts kept. */
  get size(): number {
    return this.#recent.size + this.#older.size;
  }

  /** Bytes of the texts kept, as counted. */
  get bytes(): number {
    return this.#recentBytes + this.#olderBytes;
  }

  /** Forgets every text, and starts counting again. */
  clear(): void {
    this.#recent = new Map();
    this.#older = new Map();
    this.#recentBytes = 0;
    this.#olderBytes = 0;
    this.hits = 0;
    this.misses = 0;
  }
}

/** What an entry is counted for (see `TextMemory`). */
const costOf = (key: string, entry: TextEntry): number => key.length * 2 + entry.data.byteLength + ENTRY_BYTES;

/**
 * The number of the font file of each face whose texts the text memory keeps (`FontBook.#watch`), held by the face:
 * only renders with the text memory add to it, and a face's entry goes with the face.
 */
const fileOfFace = new WeakMap<Face, number>();

/** The scripts fontkit lays a text out with when a layout table does not list the script of the text. */
const DEFAULT_SCRIPTS: readonly unknown[] = ['DFLT', 'dflt', 'latn'];

/**
 * Whether the texts of a font object may be kept in the text memory as far as the script they are laid out with goes,
 * read from its layout engine once it has laid out a text. fontkit lays a text out, in GSUB and in GPOS, with the
 * script the table lists for it, else with a default one (`DEFAULT_SCRIPTS`); a table that lists scripts but none of
 * those keeps the script and features of the text laid out before, so a text found in the memory, which is not laid
 * out, would change how the next text is laid out. `true` for a font with neither table, and for one whose tables
 * each list no script or a default one; `false` for any other, and when the engine is not as fontkit 3.0.0 leaves it.
 * Only what the layout has read is read: no table.
 */
const selectsScriptAlike = (font: Font): boolean => {
  const layoutEngine: unknown = Object.getOwnPropertyDescriptor(font, '_layoutEngine')?.value;
  if (typeof layoutEngine !== 'object' || layoutEngine === null) return false;
  const engine = (layoutEngine as { engine?: unknown }).engine;
  // Without an OpenType engine (neither table, and no `morx`), fontkit selects no script.
  if (engine === undefined) return !['GSUB', 'GPOS', 'morx'].some((tag) => Object.hasOwn(font.directory.tables, tag));
  if (typeof engine !== 'object' || engine === null || !Object.hasOwn(engine, 'GSUBProcessor') || !Object.hasOwn(engine, 'GPOSProcessor')) return false;
  const { GSUBProcessor: gsub, GPOSProcessor: gpos } = engine as { GSUBProcessor: unknown; GPOSProcessor: unknown };
  return [gsub, gpos].every((processor) => {
    if (processor === null) return true;
    const table: unknown = typeof processor === 'object' ? (processor as { table?: unknown }).table : undefined;
    if (typeof table !== 'object' || table === null) return false;
    const list = (table as { scriptList?: unknown }).scriptList;
    if (list === null || list === undefined) return true;
    return Array.isArray(list) && (list.length === 0 || list.some((record: unknown) => DEFAULT_SCRIPTS.includes((record as { tag?: unknown } | null)?.tag)));
  });
};

/**
 * The calls of `getGlyph` the shaper makes while `FontBook.measure` shapes a text for the text memory, two numbers a
 * call (see `TextEntry`). Shaping is synchronous, so one array serves every render of the thread.
 */
const recordedCalls: number[] = [];

/** The text memory that renders with `rememberText: true` share. @internal */
export const textMemory: TextMemory = new TextMemory();
registerMemory('text', () => textMemory.clear());

export interface FontBookOptions {
  /** Parsed fonts kept across renders; without it, every font is read from its bytes. */
  memory?: FontMemory;
  /**
   * Shaped texts kept across renders (`rememberText`), for the faces whose files `memory` keeps, when fontkit's layout
   * code is the published version's (`textMemoryOpen`); without it, or without that, every text is shaped, and the
   * font objects are left as fontkit makes them.
   */
  textMemory?: TextMemory;
  /** Called before each font is read and while the features of a text are looked up (`ownFeatures`); may throw to stop. */
  checkpoint?: () => void;
  /**
   * The bound on remembered text, replaced for tests.
   * @internal
   */
  remember?: number;
  /**
   * Characters the book may hand to the shaper in all; past it, `LIMIT_EXCEEDED` with
   * `{ limit: 'maxShapedCharacters', value }`. Set by `render` from its limits.
   * @internal
   */
  maxShapedCharacters?: number;
  /**
   * The most glyphs kept for the writer (`MAX_KEPT_GLYPHS`), replaced for tests; 0 keeps none.
   * @internal
   */
  maxKeptGlyphs?: number;
  /**
   * Called with the positions of each run `measure` shaped and may keep for the writer (`keepForDrawing`), the
   * shaper's own objects, and the text they were shaped from, once its width is read and before the positions are
   * packed: the run is held, and kept, with the values they have when it returns. For tests, to plant a value the
   * shaper gives with none of their fonts, such as one that is not a whole number; it changes no width. Not called
   * for a run found in the text memory, which keeps the shaper's values.
   * @internal
   */
  beforeKeeping?: (positions: GlyphRun['positions'], text: string) => void;
  /**
   * The families of the fallback fonts, in order, as `readOptions` read them: at most `MAX_FALLBACK_FONTS`
   * strings, none twice.
   */
  fallbackFonts?: readonly string[];
  /**
   * Whether the book makes fontkit's lookups faster on the font objects it makes (`withFasterLookups`), holding the
   * tables of their parses until `release` is called. Set by `render`, which calls `release` when it ends, however it
   * ends; off for every other book, which may live as long as its caller keeps it.
   * @internal
   */
  lookupTables?: boolean;
  /** The bound on the input, which the plain form of a packed font counts against, and by which the memory for tables goes. */
  maxInputBytes?: number;
  /** Where the reading of the fonts and the work of laying out text are counted; without one, the book makes its own. */
  session?: FontSession;
}

/** The most fallback font families a render takes. */
export const MAX_FALLBACK_FONTS = 8;

/**
 * Registered faces, with measuring and glyph checks. Remembers the widths it has measured, so the same
 * text in the same style is shaped once; that memory is bounded and changes no result. Keeps the glyphs it
 * shaped for the texts that are drawn, for the writer (`keepForDrawing`), within a bound of its own. Made once
 * per render, so renders share nothing but the parsed fonts of a `FontMemory`, which hold nothing of a render,
 * and, where a render allows it, the shaped texts of a `TextMemory`, which give exactly what shaping gives.
 */
export class FontBook {
  readonly #faces = new Map<string, Face>();
  /** Family, weight and style of each face. */
  readonly #names = new Map<Face, { family: string; weight: number; italic: boolean }>();
  readonly #fallbacks: readonly string[];
  readonly #chains = new Map<Face, readonly Face[]>();
  /**
   * Widths by face (its number in `#faceIds`), size, features and visible text, in two generations: new
   * widths go into `#recent`; when its keys pass half the bound it becomes `#older` and the old `#older` is
   * forgotten. A width found in `#older` is copied into `#recent`, so widths in use stay and the least
   * recently used go, with constant work per measurement.
   */
  #recent = new Map<string, number>();
  #older = new Map<string, number>();
  readonly #faceIds = new Map<Face, number>();
  /** What the fonts of this render have of the features of its texts, shared with the writer. @internal */
  readonly features: FontFeatures;
  /** Code units of the keys held in `#recent`. */
  #remembered = 0;
  readonly #maxRemembered: number;
  /** Characters handed to the shaper so far, and the most this render may hand to it. */
  #shaped = 0;
  readonly #maxShaped: number;
  /**
   * The runs of drawn texts as `measure` shaped them, by the key of their width, for the writer (`keptRun`), and
   * their glyphs in all. Held as long as the book, which is made for one render.
   */
  readonly #kept = new Map<string, KeptRun>();
  #keptGlyphs = 0;
  readonly #maxKept: number;
  readonly #beforeKeeping: FontBookOptions['beforeKeeping'];
  /**
   * Runs `measure` shaped lately, oldest first, until it is known whether their text is drawn, each with the text
   * it was shaped from: exactly the string handed to fontkit, the text of its key. Their positions are packed as a
   * kept run holds them (`packPositions`) as soon as they are held: a run is often held across two collections of
   * the young generation, and the shaper's objects for its positions, about 60 bytes a glyph, would then be moved
   * to the old one, which grows by that much for every run held, kept or not, until the next full collection.
   */
  readonly #held = new Map<string, KeptRun & { text: string }>();
  #heldGlyphs = 0;
  /** Set once a run did not fit under `#maxKept` (or it is 0): from then on nothing is kept or held. */
  #full: boolean;
  /** The shaped texts kept across renders, when the render allows it. */
  readonly #textMemory: TextMemory | undefined;
  /** The faces whose script selection was read for the text memory (`selectsScriptAlike`), after their first layout. */
  readonly #scriptsRead = new Set<Face>();
  /**
   * Bytes of the texts this book kept in the text memory since it last found one there, as the memory counts them; and
   * whether it has stopped using the memory (`#measureKept`).
   */
  #keptUnfound = 0;
  #pastMemory = false;
  /**
   * While `measure` shapes a text for the text memory, that text; where in the text the last recorded call's code
   * points ended; and whether every call so far could be recorded (`#record`, into `recordedCalls`).
   */
  #recording: string | undefined;
  #cursor = 0;
  #recordable = false;
  /** The accounts of the lookup tables of the parses this book holds (`lookupTables`), until `release`. */
  readonly #files = new Set<FileAccount>();
  /** Where every call of a font of this book is made (`FontSession.enter`). @internal */
  readonly session: FontSession;

  constructor(fonts: FontInput[], options: FontBookOptions = {}) {
    this.session = options.session ?? new FontSession(options.maxInputBytes ?? Infinity, options.checkpoint);
    this.features = new FontFeatures(options.checkpoint);
    // Asked only of a book that would use the memory: with fontkit's layout code not as published, it goes without.
    this.#textMemory = options.memory && options.textMemory !== undefined && textMemoryOpen() ? options.textMemory : undefined;
    this.#maxRemembered = options.remember ?? MAX_REMEMBERED;
    this.#maxShaped = options.maxShapedCharacters ?? Infinity;
    this.#maxKept = options.maxKeptGlyphs ?? MAX_KEPT_GLYPHS;
    this.#full = !(this.#maxKept > 0);
    this.#beforeKeeping = options.beforeKeeping;
    try {
      this.#fallbacks = this.#register(fonts, options);
    } catch (error) {
      // A book that is not made holds nothing.
      this.release();
      throw error;
    }
  }

  /**
   * Gives back the lookup tables this book holds (`lookupTables`): those of a parse made for it go, those of a file
   * the font memory keeps stay with the memory. Called once the render ends; the book makes no more of them after.
   * @internal
   */
  release(): void {
    for (const account of this.#files) releaseFile(account);
    this.#files.clear();
  }

  /** Reads the fonts and the fallback families into the book (see the constructor); returns the families. */
  #register(fonts: FontInput[], options: FontBookOptions): string[] {
    // The files count against `maxInputBytes` as they are passed (see `options.ts`). What the WOFF files among them unpack
    // to has a bound of its own, `WOFF_UNPACKED` times `maxInputBytes` for all of them together: checked on the sizes their
    // tables declare before anything is unpacked, and held while they are unpacked (`readContainer`). Past it the fonts
    // would take more than they may be counted for: refused as their tables are (`maxFontTables`), with this bound as the value.
    const maxUnpacked = WOFF_UNPACKED * (options.maxInputBytes ?? Infinity);
    const tooLarge = (): RenderError =>
      new RenderError('LIMIT_EXCEEDED', `the WOFF fonts unpack to more than ${maxUnpacked} bytes`, { limit: 'maxFontTables', value: maxUnpacked });
    let unpacked = 0;
    for (const input of fonts) {
      options.checkpoint?.();
      const key = keyOf(input.family, input.weight, input.style === 'italic');
      if (this.#faces.has(key)) {
        throw new RenderError('DOCUMENT_INVALID', `Font face ${key} is registered twice.`, {
          family: input.family,
          reason: 'duplicate face',
        });
      }
      const woff = isWoff(input.data);
      const room: Room = { bytes: woff ? maxUnpacked - unpacked : Infinity, tooLarge, checkpoint: options.checkpoint ?? (() => {}) };
      const { font, draw, file, bytes, owner } = options.memory ? options.memory.open(input, room) : openAlone(input, room);
      // A WOFF font found in the memory is held to the bound here.
      if (woff) {
        unpacked += bytes;
        if (unpacked > maxUnpacked) throw tooLarge();
      }
      this.session.adopt(owner, input.family);
      // Held at once, before the next file is opened, so that a file the memory drops meanwhile is still counted.
      if (options.lookupTables) {
        const account = withFasterLookups(font, draw);
        if (account !== undefined && this.#files.has(account)) releaseFile(account);
        else if (account !== undefined) this.#files.add(account);
      }
      // Every glyph a layout sets up or changes is looked up among these, one range after another: bounded once a font,
      // before any text is laid out or checked with it.
      if (this.#enter(() => classRanges(font)) > CAPS.classRanges && ENFORCE_LAYOUT && enforced()) this.session.refuse(owner, 'its glyph classes have too many ranges');
      const upem = this.#enter(() => font.unitsPerEm);
      // Read when first asked for: only the line-distance model between lines needs it.
      let cap: number | undefined;
      const face: Face = {
        key,
        data: input.data,
        ascent: (size) => (this.#enter(() => font.ascent) / upem) * size,
        descent: (size) => (Math.abs(this.#enter(() => font.descent)) / upem) * size,
        capHeight: (size) => {
          cap ??= this.#enter(() => capHeightOf(font));
          return (cap / upem) * size;
        },
        _font: font,
        _draw: draw,
      };
      this.#faces.set(key, face);
      this.#names.set(face, { family: input.family, weight: input.weight, italic: input.style === 'italic' });
      if (this.#textMemory !== undefined && file !== undefined && this.#watch(font)) fileOfFace.set(face, file);
    }
    const fallbacks = [...(options.fallbackFonts ?? [])];
    fallbacks.forEach((family, index) => {
      options.checkpoint?.();
      const path = `options.fallbackFonts[${index}]`;
      const refuse = (reason: string): RenderError =>
        new RenderError('DOCUMENT_INVALID', `${path}: fallback font "${family}" ${reason}`, { path, family, reason });
      const faces = [...this.#names].filter(([, name]) => name.family === family).map(([face]) => face);
      if (faces.length === 0) throw refuse('is not a registered font family');
      if (!this.#faces.has(keyOf(family, 400, false))) throw refuse('has no face of weight 400 and style normal');
      // A line broken at a space ends with a space drawn in the face of its last run.
      for (const face of faces) if (!this.has(face, 0x20)) throw refuse(`has no space character in ${face.key}`);
    });
    return fallbacks;
  }

  /**
   * The faces a character of a run in `face` may be drawn in, in order: `face`, then for each fallback
   * family its face of the same weight and style or, without one, its face of weight 400 and style normal.
   * No face is in it twice; without fallback fonts it is `face` alone.
   */
  chain(face: Face): readonly Face[] {
    const known = this.#chains.get(face);
    if (known) return known;
    const chain = [face];
    const name = this.#names.get(face);
    if (name) {
      for (const family of this.#fallbacks) {
        const next = this.#faces.get(keyOf(family, name.weight, name.italic)) ?? this.#faces.get(keyOf(family, 400, false));
        if (next && !chain.includes(next)) chain.push(next);
      }
    }
    this.#chains.set(face, chain);
    return chain;
  }

  /** Whether the face has a glyph for the code point. */
  has(face: Face, codePoint: number): boolean {
    return this.#enter(() => (face._font as Font).glyphForCodePoint(codePoint).id !== 0);
  }

  /** Runs `work`, which calls a font of this book, where its reading is counted (see `FontSession.enter`). */
  #enter<T>(work: () => T): T {
    return this.session.enter(work);
  }

  face(family: string, weight: number, italic: boolean): Face {
    const found = this.#faces.get(keyOf(family, weight, italic));
    if (!found) {
      throw new RenderError(
        'DOCUMENT_INVALID',
        `No font face registered for ${keyOf(family, weight, italic)}.`,
        { family, weight, italic },
      );
    }
    return found;
  }

  /**
   * The entries of `features` that the font of `face` has (see `FontFeatures`): what a text in the face is shaped with
   * and remembered by. `length`: the characters of a text about to be shaped. In a font no features were looked up in
   * so far they are held against `maxShapedCharacters` here; in any other `measure` does it, since the width may be
   * remembered.
   */
  ownFeatures(face: Face, features: readonly string[], length = 0): string[] {
    const font = face._font as Font;
    if (features.length > 0 && !this.features.knows(font) && this.#shaped + length > this.#maxShaped) throw this.#tooMuchShaped();
    return this.#enter(() => this.features.of(font, features));
  }

  #tooMuchShaped(): RenderError {
    return new RenderError('LIMIT_EXCEEDED', `the render needs to shape more than ${this.#maxShaped} characters`, {
      limit: 'maxShapedCharacters',
      value: this.#maxShaped,
    });
  }

  /**
   * The glyphs of a piece of a paragraph with right-to-left text, shaped with its explicit script and
   * direction, in the order they are drawn.
   */
  shape(face: Face, text: string, features: string[], shaping: Shaping): ShapedRun {
    return this.#enter(() => shapeRun(face._font as Font, this.drawnText(text, shaping), this.ownFeatures(face, features), shaping));
  }

  /**
   * Advance width in points, with kerning and standard ligatures; `features` are extra OpenType tags, of which only
   * those the font has count (`ownFeatures`). With `shaping`, the piece is shaped with that script and direction (see
   * `shape`). Without it, `script` shapes a piece that has no script of its own with the script of the text around it
   * (`Run.script`).
   */
  measure(face: Face, text: string, size: number, features: string[] = [], shaping?: Shaping, script?: NeutralScript): number {
    return this.#enter(() => this.#measure(face, text, size, features, shaping, script));
  }

  #measure(face: Face, text: string, size: number, features: string[], shaping: Shaping | undefined, script: NeutralScript | undefined): number {
    const visible = shaping ? this.drawnText(text, shaping) : this.visibleText(text);
    if (visible === '') return 0;
    if (visible.length > MAX_SHAPED) {
      throw new Error(`internal error: ${visible.length} characters handed to the shaper at once, more than ${MAX_SHAPED}`);
    }
    const own = this.ownFeatures(face, features, visible.length);
    const key = this.#keyOf(face, size, own, shaping, script, visible, true)!;
    const recent = this.#recent.get(key);
    if (recent !== undefined) return recent;
    const older = this.#older.get(key);
    if (older !== undefined) {
      this.#remember(key, older);
      return older;
    }
    this.#shaped += visible.length;
    if (this.#shaped > this.#maxShaped) throw this.#tooMuchShaped();
    const font = face._font as Font;
    if (shaping === undefined && this.#textMemory !== undefined && !this.#pastMemory) {
      const file = fileOfFace.get(face);
      if (file !== undefined) return this.#measureKept(this.#textMemory, file, face, key, visible, own, size, script);
    }
    let run: ShapedRun;
    let laid: GlyphRun | undefined;
    if (shaping) run = shapeRun(font, visible, own, shaping);
    else {
      laid = script
        ? font.layout(visible, own.length > 0 ? own : undefined, script)
        : font.layout(visible, own.length > 0 ? own : undefined);
      run = laid;
    }
    let units = 0;
    for (const position of run.positions) units += position.xAdvance;
    const width = (units / font.unitsPerEm) * size;
    // Held once its width is read, so that the width is the shaper's whatever `beforeKeeping` does.
    if (laid !== undefined && !this.#full) this.#hold(key, visible, laid);
    this.#remember(key, width);
    return width;
  }

  /**
   * `measure` for a text without a shaping in a face whose texts the text memory keeps, once the text is charged to
   * `maxShapedCharacters` as if it were shaped. Found there (by the file, the features the font has, the script and
   * the text), the shaper's calls of `getGlyph` recorded with it are made again in order, so that the font object
   * holds exactly the glyphs, with the same code points, that shaping would have left in it, and its width and run
   * are the shaper's. Otherwise the text is shaped as `measure` shapes it, with the calls recorded (`#record`), and
   * kept once the shaper has returned, if it can be (`entryOf`). After the first text shaped in the face, a face
   * whose layout depends on the script of the text laid out before (`selectsScriptAlike`) keeps and finds no text.
   * A book that has kept half the memory's bound of texts since it last found one keeps and looks up no more texts
   * (`#pastMemory`): its texts are more than the memory holds, and keeping more would only push out those it kept
   * first, which a later render of the same document looks for first. Its later texts are shaped as without the
   * memory, so this changes no result.
   */
  #measureKept(memory: TextMemory, file: number, face: Face, key: string, text: string, own: string[], size: number, script: NeutralScript | undefined): number {
    const font = face._font as Font;
    const memoryKey = `${file}\0${JSON.stringify(own)}\0${script ?? ''}\0${text}`;
    const known = memory.get(memoryKey);
    if (known !== undefined) {
      this.#keptUnfound = 0;
      const data = known.data;
      for (let i = 5 * known.glyphs; i < data.length; i += 2) {
        const where = data[i + 1]!;
        font.getGlyph(data[i]!, where === THE_SPACE ? [0x20] : codePointsAt(text, Math.floor(where / PACKED), where % PACKED));
      }
      const width = (known.units / font.unitsPerEm) * size;
      if (!this.#full) this.#holdKnown(key, text, known, font);
      this.#remember(key, width);
      return width;
    }
    recordedCalls.length = 0;
    this.#cursor = 0;
    this.#recordable = true;
    this.#recording = text;
    let laid: GlyphRun;
    try {
      laid = script ? font.layout(text, own.length > 0 ? own : undefined, script) : font.layout(text, own.length > 0 ? own : undefined);
    } finally {
      this.#recording = undefined;
    }
    let units = 0;
    for (const position of laid.positions) units += position.xAdvance;
    const width = (units / font.unitsPerEm) * size;
    // Read once, from what this layout made: fontkit keeps the script of the text before for a table that lists none
    // of the default scripts, so such a face goes on as without the memory.
    if (!this.#scriptsRead.has(face)) {
      this.#scriptsRead.add(face);
      if (!selectsScriptAlike(font)) fileOfFace.delete(face);
    }
    // Packed before the run is held, from the positions as the shaper gave them.
    const entry = this.#recordable && fileOfFace.has(face) ? entryOf(laid, text, units, recordedCalls) : undefined;
    if (entry !== undefined) {
      const cost = costOf(memoryKey, entry);
      // A text larger than half the bound is not kept and does not end the book's use of the memory (the last branch).
      // No test reaches that at the published bound. An entry is at most about 222 KB (`MAX_SHAPED` code points, as many
      // glyphs and `MAX_CALL_NUMBERS` numbers of recorded calls) plus the feature tags in its key, against half the bound,
      // 2,000,000 bytes: only a font and a document with tens of thousands of feature tags in common pass that.
      if ((this.#keptUnfound + cost) * 2 <= memory.maxBytes) {
        memory.set(memoryKey, entry);
        this.#keptUnfound += cost;
      } else if (cost * 2 <= memory.maxBytes) this.#pastMemory = true;
    }
    if (!this.#full) this.#hold(key, text, laid);
    this.#remember(key, width);
    return width;
  }

  /**
   * Has the font object of a face record, for the text memory, the calls of `getGlyph` the shaper makes while
   * `measure` shapes a text (`#recording`), by an own `getGlyph` that records each call and then makes it as
   * fontkit does. Fontkit makes, and finds again, every glyph through `getGlyph`, and a call with code points gives a
   * glyph with exactly those code points whatever the font object made before; so a text whose calls all have code
   * points shapes alike whatever was shaped before, and making the same calls again leaves the font object as shaping
   * leaves it. `false`, and nothing installed, for a font with Apple's layout table (`morx`), which fontkit shapes in
   * another way, and for a font object that has an own `getGlyph` already.
   */
  #watch(font: Font): boolean {
    const getGlyph = font.getGlyph;
    if (typeof getGlyph !== 'function' || Object.hasOwn(font, 'getGlyph') || Object.hasOwn(font.directory.tables, 'morx')) return false;
    const record = (glyph: number, characters: readonly number[] | undefined): void => {
      if (this.#recording !== undefined) this.#record(this.#recording, glyph, characters);
    };
    Object.defineProperty(font, 'getGlyph', {
      configurable: true,
      writable: true,
      value: function (this: Font, glyph: number, characters?: number[]): Glyph {
        record(glyph, characters);
        return getGlyph.call(this, glyph, characters);
      },
    });
    return true;
  }

  /**
   * Records a call of `getGlyph` the shaper makes while shaping `text` for the text memory: the glyph id, and where
   * its code points start in `text`, looked for where the last call's ended and else at the start of the text (the
   * shaper makes its glyphs in the order of the text, in one pass for the characters and one for the glyphs it
   * gives), or the space character, which it looks up after every text. A call without code points, whose glyph
   * depends on what the font object made before, or with code points found neither way, and the text is not kept.
   */
  #record(text: string, glyph: number, characters: readonly number[] | undefined): void {
    if (!this.#recordable) return;
    if (characters === undefined || characters.length === 0 || !isGlyphId(glyph) || recordedCalls.length >= MAX_CALL_NUMBERS) {
      this.#recordable = false;
      return;
    }
    let from = this.#cursor;
    let end = spellsFrom(text, from, characters);
    if (end < 0 && from !== 0) {
      from = 0;
      end = spellsFrom(text, 0, characters);
    }
    if (end >= 0) {
      recordedCalls.push(glyph, from * PACKED + characters.length);
      this.#cursor = end;
    } else if (characters.length === 1 && characters[0] === 0x20) recordedCalls.push(glyph, THE_SPACE);
    else this.#recordable = false;
  }

  /**
   * The key of a measurement: the face (by its number in `#faceIds`), the size, its own features, the shaping or the
   * script, and the text exactly as it is handed to the shaper. For a face that was never measured, `undefined`,
   * unless `assign` gives it its number.
   */
  #keyOf(face: Face, size: number, features: readonly string[], shaping: Shaping | undefined, script: NeutralScript | undefined, text: string, assign: boolean): string | undefined {
    let faceId = this.#faceIds.get(face);
    if (faceId === undefined) {
      if (!assign) return undefined;
      faceId = this.#faceIds.size;
      this.#faceIds.set(face, faceId);
    }
    // No part before the text holds a NUL (JSON escapes it), so the key names one measurement.
    // A shaped piece has its shaping in the key, a piece with a script that script after a `=` (which begins no
    // shaping); other text keeps the key it always had.
    const shaped = shaping ? `\0${shaping.script ?? ''}\0${shaping.direction}` : script ? `\0=${script}` : '';
    return `${faceId}\0${Object.is(size, -0) ? '-0' : size}\0${JSON.stringify(features)}${shaped}\0${text}`;
  }

  /**
   * Holds a run `measure` has just shaped until it is known whether its text is drawn (`keepForDrawing`): at most
   * `MAX_HELD_GLYPHS` glyphs, the oldest let go first. Only its glyphs, which nothing changes, its positions, packed
   * (`packPositions`) after `beforeKeeping` has seen them, and `text`, the string fontkit shaped them from.
   */
  #hold(key: string, text: string, run: GlyphRun): void {
    const glyphs = run.glyphs.length;
    if (glyphs > MAX_HELD_GLYPHS || this.#kept.has(key)) return;
    const known = this.#held.get(key);
    if (known !== undefined) {
      this.#held.delete(key);
      this.#heldGlyphs -= known.glyphs.length;
    }
    this.#beforeKeeping?.(run.positions, text);
    const positions = packPositions(run.positions);
    if (positions === undefined) return;
    this.#held.set(key, { glyphs: run.glyphs, positions, text });
    this.#heldGlyphs += glyphs;
    this.#letGo();
  }

  /**
   * `#hold` for a text found in the text memory, once the shaper's calls are made again: the glyphs of its run, the
   * ones those calls made, each found again with the code points it covers in `text`, and its positions in an array
   * of the run's own, as `#hold` packs them.
   */
  #holdKnown(key: string, text: string, known: TextEntry, font: Font): void {
    const n = known.glyphs;
    if (n > MAX_HELD_GLYPHS || this.#kept.has(key)) return;
    const held = this.#held.get(key);
    if (held !== undefined) {
      this.#held.delete(key);
      this.#heldGlyphs -= held.glyphs.length;
    }
    const data = known.data;
    const glyphs: Glyph[] = [];
    let at = 0;
    for (let i = 0; i < n; i += 1) {
      const codePoints = codePointsAt(text, at, data[i]! % PACKED);
      for (const codePoint of codePoints) at += codePoint > 0xffff ? 2 : 1;
      glyphs.push(font.getGlyph(Math.floor(data[i]! / PACKED), codePoints));
    }
    const positions = new Int32Array(new ArrayBuffer(n * 16));
    positions.set(data.subarray(n, 5 * n));
    this.#held.set(key, { glyphs, positions, text });
    this.#heldGlyphs += n;
    this.#letGo();
  }

  /** Lets go of the runs held longest until at most `MAX_HELD_GLYPHS` glyphs are held. */
  #letGo(): void {
    for (const [oldest, gone] of this.#held) {
      if (this.#heldGlyphs <= MAX_HELD_GLYPHS) break;
      this.#held.delete(oldest);
      this.#heldGlyphs -= gone.glyphs.length;
    }
  }

  /**
   * Keeps, for the writer (`keptRun`), the glyphs `measure` shaped for a text that is drawn: `text` exactly as it is
   * drawn and was measured, in `face` at `size` with `features`, and `script` for a piece without a script of its
   * own. Called for the runs of each line as it is made, right after line breaking measured them. Only a run held
   * since it was shaped can be kept, never one with a shaping (a piece of a paragraph with right-to-left text is
   * shaped again when it is drawn), and only one whose glyphs' code points spell the string it was shaped from
   * (`spellsText`): any other run is let go, and the writer shapes its text itself. That string is held with the
   * run; it is the text of the run's key, and so the same as `text`. A text drawn often is kept once. At most
   * `maxKeptGlyphs` glyphs in all: once a run would pass it, nothing more is kept or held, and the writer shapes the
   * rest itself.
   * @internal
   */
  keepForDrawing(face: Face, text: string, size: number, features: readonly string[], script?: NeutralScript): void {
    if (this.#full) return;
    const key = this.#keyOf(face, size, this.ownFeatures(face, features), undefined, script, text, false);
    if (key === undefined || this.#kept.has(key)) return;
    const run = this.#held.get(key);
    if (run === undefined) return;
    this.#held.delete(key);
    this.#heldGlyphs -= run.glyphs.length;
    if (!spellsText(run.glyphs, run.text)) return;
    if (this.#keptGlyphs + run.glyphs.length > this.#maxKept) {
      this.#full = true;
      this.#held.clear();
      this.#heldGlyphs = 0;
      return;
    }
    this.#kept.set(key, { glyphs: run.glyphs, positions: run.positions });
    this.#keptGlyphs += run.glyphs.length;
  }

  /**
   * The glyphs kept for `text` (`keepForDrawing`) in `face` at `size` with `features` and with `shaping` or `script`:
   * `undefined` unless each of these is what it was kept with, the face the same object, `features` those the font has
   * (`ownFeatures`, as the writer takes them) and `text` the same to the code unit. The one check that a kept run is
   * the run of the text drawn.
   * @internal
   */
  keptRun(face: Face, text: string, size: number, features: readonly string[], shaping?: Shaping, script?: NeutralScript): KeptRun | undefined {
    const key = this.#keyOf(face, size, features, shaping, script, text, false);
    return key === undefined ? undefined : this.#kept.get(key);
  }

  /** Glyphs kept for the writer so far (`keepForDrawing`), for tests. @internal */
  get keptGlyphs(): number {
    return this.#keptGlyphs;
  }

  /** Puts a width into the recent generation, and starts a new one when it holds half the bound. */
  #remember(key: string, width: number): void {
    this.#recent.set(key, width);
    this.#remembered += key.length;
    if (this.#remembered * 2 > this.#maxRemembered) {
      this.#older = this.#recent;
      this.#recent = new Map();
      this.#remembered = 0;
    }
  }

  /**
   * Whether `measure` gives a number (never NaN) for every text at every finite size in this face.
   * @internal
   */
  measuresFinite(face: Face): boolean {
    return this.#enter(() => (face._font as Font).unitsPerEm) > 0;
  }

  /**
   * The text as it is drawn: the characters of `NEVER_DRAWN` (soft hyphen and the zero-width characters
   * U+200B, U+200C, U+200D and U+2060) are removed. `measure` measures exactly this string.
   */
  visibleText(text: string): string {
    if (!NEVER_DRAWN_CHAR.test(text)) return text;
    let out = '';
    for (const ch of text) {
      if (!NEVER_DRAWN.has(ch.codePointAt(0) as number)) out += ch;
    }
    return out;
  }

  /**
   * The text of a piece of a paragraph with right-to-left text as it is handed to `shapeRun`. A Hebrew or Arabic
   * piece keeps every character as typed (but the embedding characters), and `shapeRun` puts what the shaper sees
   * for those that are not drawn. Any other piece is
   * without the direction characters (`DIRECTION_CHARACTER`) and the characters that are never drawn.
   */
  drawnText(text: string, shaping: Shaping): string {
    if (shaping.script !== 'arab' && shaping.script !== 'hebr') return this.checkedText(text, shaping);
    let out = '';
    for (const ch of text) {
      const codePoint = ch.codePointAt(0) as number;
      if (codePoint >= 0x202a && codePoint <= 0x202c) continue;
      out += ch;
    }
    return out;
  }

  /**
   * The characters of a piece of a paragraph with right-to-left text whose glyphs are looked for: without the
   * direction characters and the characters that are never drawn, except that an Arabic piece keeps the
   * zero-width joiner and non-joiner.
   */
  checkedText(text: string, shaping: Shaping): string {
    let out = '';
    for (const ch of text) {
      const codePoint = ch.codePointAt(0) as number;
      if (DIRECTION_CHARACTER.test(ch)) continue;
      if (NEVER_DRAWN.has(codePoint) && !(shaping.script === 'arab' && (codePoint === 0x200c || codePoint === 0x200d))) continue;
      out += ch;
    }
    return out;
  }


  /**
   * Every line end (`isLineEnd`) becomes a newline, tab becomes a space, and other control characters and the
   * variation selectors U+FE0E and U+FE0F are removed. Every text is cleaned before it is laid out; cleaning it
   * again changes nothing.
   */
  cleanText(text: string): string {
    return this.cleanTexts([text])[0]!;
  }

  /**
   * The texts of one paragraph, each cleaned as `cleanText` cleans it; null stands for a page token and gives an
   * empty text. A carriage return that ends one text and a newline that starts the next are one line end, as they
   * are inside one text, also with empty texts or removed characters between them, but not with a page token
   * between them. The newline stays in its own text and the carriage return goes, so each text is cut into runs as
   * if the carriage return had not been written. Read from the last text to the first, to know what follows each.
   */
  cleanTexts(texts: readonly (string | null)[]): string[] {
    const cleaned = new Array<string>(texts.length).fill('');
    let newlineFollows = false;
    for (let i = texts.length - 1; i >= 0; i -= 1) {
      const text = texts[i] as string | null;
      if (text === null) {
        newlineFollows = false;
        continue;
      }
      cleaned[i] = NOT_CLEAN.test(text) ? cleanUnits(text, newlineFollows) : text;
      // Its first character that is kept; a text without one is as if it were not there.
      let first = 0;
      while (first < text.length && isRemoved(text.charCodeAt(first))) first += 1;
      if (first < text.length) newlineFollows = text.charCodeAt(first) === 0x0a;
    }
    return cleaned;
  }

  /**
   * Throws MISSING_GLYPH for the first character that is a private-use character (with `reason: 'private
   * use'`, whether or not the face has a glyph for it) or that the face has no glyph for.
   */
  assertGlyphs(face: Face, text: string): void {
    this.#enter(() => this.#assertGlyphs(face, text));
  }

  #assertGlyphs(face: Face, text: string): void {
    for (const ch of text) {
      const codePoint = ch.codePointAt(0) as number;
      if (NEVER_DRAWN.has(codePoint)) continue;
      if (isPrivateUse(codePoint)) throw refuseCharacter({ font: face.key }, codePoint, 'private use');
      if ((face._font as Font).glyphForCodePoint(codePoint).id === 0) {
        const hex = codePoint.toString(16).toUpperCase().padStart(4, '0');
        throw new RenderError(
          'MISSING_GLYPH',
          `Font ${face.key} has no glyph for U+${hex}.`,
          { char: `U+${hex}`, font: face.key },
        );
      }
    }
  }
}
