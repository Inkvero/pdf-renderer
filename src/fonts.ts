// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import * as fontkit from 'fontkit';
import type { Font, Glyph, GlyphRun } from 'fontkit';
import { refuseCharacter, RenderError } from './errors.ts';
import { fontKey } from './font-key.ts';
import { sha256 } from './hash.ts';
import { FontFeatures } from './text/features.ts';
import type { NeutralScript } from './text/neutral-script.ts';
import { shapeRun } from './text/shape.ts';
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

const parse = (input: FontInput): Font => {
  let parsed: ReturnType<typeof fontkit.create>;
  try {
    parsed = fontkit.create(input.data);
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

/** A font file parsed once: the font that holds its tables, and the properties every copy of it starts with. */
interface Kept {
  readonly font: Font;
  readonly properties: PropertyDescriptorMap;
  readonly bytes: number;
}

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

/** What `parse` gave, ready to be copied; `undefined` when it cannot be kept (see `isKeepable`). */
const keep = (font: Font, bytes: number): Kept | undefined =>
  isKeepable(font) ? { font, properties: Object.getOwnPropertyDescriptors(font) as PropertyDescriptorMap, bytes } : undefined;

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
 * The SHA-256 of the source text of each fontkit 3.0.0 function that the faster lookups (`src/vendor/fontkit-lookups`)
 * replace or whose behaviour their results rest on. fontkit has no version it can be asked for at run time, so its
 * code is what is checked: another release, a build that changed it (minified, bundled), or a function replaced in the
 * process does not match, and fontkit then runs as it is. Each function is read and hashed once per process.
 * @internal
 */
export const FONTKIT_LOOKUP_CODE: Readonly<Record<string, string>> = Object.freeze({
  'TTFFont._layoutEngine': '2f4447cdb055a1a4c6f6879dfddd99b14f56e951ebfd3d03af869ce9dcc91daf',
  'TTFFont._cmapProcessor': '2f4447cdb055a1a4c6f6879dfddd99b14f56e951ebfd3d03af869ce9dcc91daf',
  'OTProcessor.applyLookups': '3d462e60e6afa73c259e82964c5db184603043f10ad90b1271521b34a1b9cd2c',
  'OTProcessor.lookupsForFeatures': '734f868e40be5f5b6254ca65201925cc8a4c36f601fdce875f7f00efa882261f',
  'OTProcessor.getClassID': '96c57e741d367df6440d55c364f67861f0ecd6f5a2d492e700818019b2e84b16',
  'OTProcessor.applyFeatures': '08f24a87101ca6cd472a23493640123cff5431ca35bb4eb87b82ac952f07b952',
  'OTProcessor.applyContext': 'e4e44002de04db0b21d8a5b9cdf69eacf36ead70880b1cfa1fc8bb69d281af93',
  'OTProcessor.applyChainingContext': '5bb5fddd148724b09a0bc8f39b20f60505a1074151bdc47b15b2cfe4a425a71a',
  'OTProcessor.coverageIndex': '68d53fc1f1b275cc912671a66732bb3a1975228dfc489e2b4fb8c703b426ec93',
  'OTProcessor.match': '4b954621e30d10c2197eab2d2057977201a85b1b14c092ac7b9ced7a7367f80b',
  'OTProcessor.coverageSequenceMatches': '7202bed7b6c3e6d2a323a818535a95ee66e801c20f58d787fb4558f1c12ba580',
  'OTProcessor.getMarkFilteringSet': '02269cdbcd99a24373c9dce107d035611abe192196a94558f84efa62297550c5',
  'OTProcessor.selectScript': '25246ce3561fb3ee5752cf038c6c175aa9b4c026fdea26d66a2b291817d554e3',
  'OTProcessor.substituteFeatureForVariations': 'fa8615b8c5c77bd8a1667d7ccd0438587f50142abe61a52bf6b02d721d6e25d2',
  'GSUB.applyLookup': '4c2d62aea332ca5d22fc4f9e73b37fe04c80b1031ac1f43b66b45856542f9cd4',
  'GSUB.isReverseLookup': '8ce51c6c1cc609eaf88ac7f945684cfe3020b5cbe198618742ad8c7ef67a0a50',
  'GPOS.applyLookup': '424a116b51c12f0a93fe4fca400c0f88c762f91c4991382c4358b1768c1a8ce8',
  'GPOS.isReverseLookup': 'd479391d282d273d0547de751b946afb742c41659ddc22431d972bcb1450bd2b',
  'GlyphIterator': '8059a00ee8394897e32cb054506da7b105e7a9192dbffbf647eee3242cc7af2b',
  'CmapProcessor.lookup': 'd24aafede728475c7f81882a66f3710fe25b98f828e1298a5673969da6116453',
  'CmapProcessor._lookupCode': '53aaa721ea60f5c18d5c16546c7f1e4870196ab314498e4ec9e8e382943c426d',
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
] as const;
const OWN_PROCESSOR_CODE = ['applyLookup', 'isReverseLookup'] as const;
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

/** The SHA-256 of each function's source text, once per function. */
const codeHashes = new WeakMap<object, string>();
const codeHash = (fn: object): string => {
  let hash = codeHashes.get(fn);
  if (hash === undefined) {
    hash = sha256(new TextEncoder().encode(Function.prototype.toString.call(fn)));
    codeHashes.set(fn, hash);
  }
  return hash;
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

/** Whether each of `names` on `owner` is the fontkit 3.0.0 function `FONTKIT_LOOKUP_CODE` has under `prefix.name`. */
const isFontkitCode = (owner: object, prefix: string, names: readonly string[]): boolean =>
  names.every((name) => {
    const fn = inherited(owner, name);
    return fn !== undefined && codeHash(fn) === fasterLookups.expected[`${prefix}.${name}`];
  });

/** fontkit's glyph iterator, as the checked `applyLookups` makes one: run on a stand-in, it reads nothing of a font. */
const iterators = new WeakMap<object, new (glyphs: unknown[]) => GlyphIterator>();
const iteratorOf = (applyLookups: (...args: never[]) => unknown): (new (glyphs: unknown[]) => GlyphIterator) | undefined => {
  let Iterator = iterators.get(applyLookups);
  if (Iterator === undefined) {
    const stand: { glyphIterator?: { constructor?: unknown } } = {};
    (applyLookups as unknown as (this: unknown, ...args: unknown[]) => void).call(stand, [], [], []);
    const made = stand.glyphIterator?.constructor;
    if (typeof made !== 'function' || codeHash(made) !== fasterLookups.expected.GlyphIterator) return undefined;
    Iterator = made as new (glyphs: unknown[]) => GlyphIterator;
    iterators.set(applyLookups, Iterator);
  }
  return Iterator;
};

const putMethod = (owner: object, name: string, value: unknown): void => {
  Object.defineProperty(owner, name, { value, writable: true, enumerable: false, configurable: true });
};

/**
 * Puts the faster methods on the GSUB and GPOS processors of a layout engine fontkit has just made for `font`, if each
 * is fontkit 3.0.0's OpenType processor of that font with the code expected; else on neither.
 */
function installOnEngine(font: object, layoutEngine: unknown, account: FileAccount): void {
  const engine = (layoutEngine as { engine?: unknown } | null | undefined)?.engine;
  if (typeof engine !== 'object' || engine === null) return;
  const { GSUBProcessor: gsub, GPOSProcessor: gpos } = engine as { GSUBProcessor?: unknown; GPOSProcessor?: unknown };
  const processors: [object, boolean, new (glyphs: unknown[]) => GlyphIterator][] = [];
  for (const [processor, isGpos] of [[gsub, false], [gpos, true]] as const) {
    if (processor === null || processor === undefined) continue;
    if (typeof processor !== 'object' || (processor as { font?: unknown }).font !== font) return void (fasterLookups.declined += 1);
    if (!isFontkitCode(processor, 'OTProcessor', PROCESSOR_CODE) || !isFontkitCode(processor, isGpos ? 'GPOS' : 'GSUB', OWN_PROCESSOR_CODE)) {
      return void (fasterLookups.declined += 1);
    }
    const Iterator = iteratorOf(inherited(processor, 'applyLookups')!);
    if (Iterator === undefined) return void (fasterLookups.declined += 1);
    processors.push([processor, isGpos, Iterator]);
  }
  for (const [processor, isGpos, Iterator] of processors) {
    const methods = processorMethods(account, isGpos, Iterator, {
      lookupsForFeatures: inherited(processor, 'lookupsForFeatures') as unknown as (this: unknown, userFeatures?: unknown[], exclude?: unknown[]) => unknown,
      getClassID: inherited(processor, 'getClassID') as unknown as (this: unknown, glyph: number, classDef: unknown) => number,
    });
    putMethod(processor, 'applyLookups', methods.applyLookups);
    putMethod(processor, 'lookupsForFeatures', methods.lookupsForFeatures);
    putMethod(processor, 'getClassID', methods.getClassID);
    fasterLookups.installed += 1;
  }
}

/** Puts the faster `lookup` on a character map processor fontkit has just made, if its code is as expected. */
function installOnCmap(processor: unknown, account: FileAccount): void {
  if (typeof processor !== 'object' || processor === null) return;
  if (!isFontkitCode(processor, 'CmapProcessor', CMAP_CODE)) return void (fasterLookups.declined += 1);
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
  if (!isFontkitCode(target, 'TTFFont', FONT_CODE)) return void (fasterLookups.declined += 1);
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
  on('_layoutEngine', (engine) => installOnEngine(target, engine, account));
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
   * The second is `undefined` for a file the memory cannot keep. Throws as `parse` does.
   */
  open(input: FontInput): { font: Font; draw: Font | undefined } {
    const key = fontKey(input.data);
    let kept = this.#kept.get(key);
    if (kept) {
      this.hits += 1;
      this.#kept.delete(key);
      this.#kept.set(key, kept);
      return { font: copyOf(kept), draw: copyOf(kept) };
    }
    this.misses += 1;
    const font = parse(input);
    kept = keep(font, input.data.length);
    if (!kept) return { font, draw: undefined };
    if (kept.bytes <= this.maxBytes && this.maxFonts > 0) {
      this.#kept.set(key, kept);
      this.#bytes += kept.bytes;
      keepFile(accountOf(kept.font.directory), true);
      for (const [oldest, gone] of this.#kept) {
        if (this.#kept.size <= this.maxFonts && this.#bytes <= this.maxBytes) break;
        this.#kept.delete(oldest);
        this.#bytes -= gone.bytes;
        dropped(gone);
      }
    }
    return { font: copyOf(kept), draw: copyOf(kept) };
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

export interface FontBookOptions {
  /** Parsed fonts kept across renders; without it, every font is read from its bytes. */
  memory?: FontMemory;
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
   * shaper gives with none of their fonts, such as one that is not a whole number; it changes no width.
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
}

/** The most fallback font families a render takes. */
export const MAX_FALLBACK_FONTS = 8;

/**
 * Registered faces, with measuring and glyph checks. Remembers the widths it has measured, so the same
 * text in the same style is shaped once; that memory is bounded and changes no result. Keeps the glyphs it
 * shaped for the texts that are drawn, for the writer (`keepForDrawing`), within a bound of its own. Made once
 * per render, so renders share nothing but the parsed fonts of a `FontMemory`, which hold nothing of a render.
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
  /** The accounts of the lookup tables of the parses this book holds (`lookupTables`), until `release`. */
  readonly #files = new Set<FileAccount>();

  constructor(fonts: FontInput[], options: FontBookOptions = {}) {
    this.features = new FontFeatures(options.checkpoint);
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
    for (const input of fonts) {
      options.checkpoint?.();
      const key = keyOf(input.family, input.weight, input.style === 'italic');
      if (this.#faces.has(key)) {
        throw new RenderError('DOCUMENT_INVALID', `Font face ${key} is registered twice.`, {
          family: input.family,
          reason: 'duplicate face',
        });
      }
      const { font, draw } = options.memory ? options.memory.open(input) : { font: parse(input), draw: undefined };
      // Held at once, before the next file is opened, so that a file the memory drops meanwhile is still counted.
      if (options.lookupTables) {
        const account = withFasterLookups(font, draw);
        if (account !== undefined && this.#files.has(account)) releaseFile(account);
        else if (account !== undefined) this.#files.add(account);
      }
      const upem = font.unitsPerEm;
      // Read when first asked for: only the line-distance model between lines needs it.
      let cap: number | undefined;
      const face: Face = {
        key,
        data: input.data,
        ascent: (size) => (font.ascent / upem) * size,
        descent: (size) => (Math.abs(font.descent) / upem) * size,
        capHeight: (size) => {
          cap ??= capHeightOf(font);
          return (cap / upem) * size;
        },
        _font: font,
        ...(draw ? { _draw: draw } : {}),
      };
      this.#faces.set(key, face);
      this.#names.set(face, { family: input.family, weight: input.weight, italic: input.style === 'italic' });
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
    return (face._font as Font).glyphForCodePoint(codePoint).id !== 0;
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
    return this.features.of(font, features);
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
    return shapeRun(face._font as Font, this.drawnText(text, shaping), this.ownFeatures(face, features), shaping);
  }

  /**
   * Advance width in points, with kerning and standard ligatures; `features` are extra OpenType tags, of which only
   * those the font has count (`ownFeatures`). With `shaping`, the piece is shaped with that script and direction (see
   * `shape`). Without it, `script` shapes a piece that has no script of its own with the script of the text around it
   * (`Run.script`).
   */
  measure(face: Face, text: string, size: number, features: string[] = [], shaping?: Shaping, script?: NeutralScript): number {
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
    return (face._font as Font).unitsPerEm > 0;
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
