// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Seeded paragraphs and headings, each placed in one of ten contexts of a document, with one of five font sets,
// for tests that compare what a render refuses with what a check of the paragraph alone says.
//
// Item `i` of a seed is a pure function of `(seed, i)`. Its context is `i % 10` and its font set is
// `floor(i / 10) % 5`, so any run of 50 consecutive items covers every pair once, and the first `50 * n` items
// hold `n` of each.
//
// The text is built from words of a business letter, a registration form and a shop's order form, with
// characters of the classes a text may hold: the ones that are drawn, the ones no font has, private use,
// direction controls, right-to-left scripts, never-drawn characters, page tokens, newlines, soft hyphens and
// long words. Each item carries marks that follow from how it was built, not from running anything:
//   `fallback`  the text is accepted only because a fallback font supplies a character, so a render without
//               the fallback fonts must refuse it;
//   `rtlRule`   the text holds a right-to-left rule violation, and holds right-to-left text, so it is refused
//               by the rules of the right-to-left path before any glyph is looked at;
//   `k`         the item is built to meet one of the known differences between a check and a render:
//               `K1` a hyphen added at a break in a face without one, `K2` the space at the end of a line in a
//               face without one, `K3` two problems on one right-to-left line that only the glyph pass finds.
//
// This module reads fonts only from `test/fonts`, through `scaledFont`. It imports nothing from `src/` at run
// time, so it can drive any build of the renderer.

import { readFileSync } from 'node:fs';
import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { scaledFont } from './scaled-fonts.ts';
import type { Block, DocumentNode, Inline, ParagraphStyle } from '../../src/tree.ts';
import type { FontInput } from '../../src/fonts.ts';

// ---------------------------------------------------------------------------------------------------------
// Public shapes

export const CONTEXTS = [
  'body',
  'heading1',
  'heading2',
  'fixedCell',
  'autoCell',
  'gridCell',
  'checkboxLabel',
  'choicesLabel',
  'headerBand',
  'footerBand',
] as const;
export type ContextName = (typeof CONTEXTS)[number];

export const FONT_SETS = ['F1', 'F2', 'F3', 'F4', 'F5'] as const;
export type FontSetName = (typeof FONT_SETS)[number];

/** The known differences a check has with a render, for items built to meet one. */
export type KnownDifference = 'K1' | 'K2' | 'K3';

export interface Marks {
  /** Accepted only through a fallback font: a render without the fallback fonts refuses it. */
  fallback: boolean;
  /** Refused by a rule of the right-to-left path (an override, a script or a form that is not accepted). */
  rtlRule: boolean;
  /** Built to meet this known difference. */
  k?: KnownDifference;
  /** The character classes the text holds by construction. */
  classes: string[];
  /** The kind of two-problem pair, for an item built as one. */
  pair?: string;
  /** How the item was composed. */
  mode: string;
  /** Over a cap of the check (16,384 code units in all with a page token as 3, or 4,096 inlines): the check refuses it. */
  overCap?: 'length' | 'token' | 'inlines' | 'shared';
}

export interface RenderInputs {
  fonts: FontInput[];
  fallbackFonts: string[];
  limits?: { maxItems: number };
}

type Paragraph = Block & { type: 'paragraph' | 'heading' };

export interface TextCheckItem {
  index: number;
  context: ContextName;
  fontSet: FontSetName;
  /** `F4` or `F4b` for the fourth font set, else the name of the font set. */
  variant: string;
  /** 0 to 7, see `STYLES`. */
  style: number;
  /** The language the paragraph inherits: the section's, else that of the document style, else `meta.lang`. */
  lang: string;
  metaLang: string;
  sectionLang: string | null;
  /** The paragraph or heading as built, with its inlines composed as in the document. */
  paragraph: Paragraph;
  /** The document style the paragraph inherits from. */
  documentStyle: DocumentNode['style'];
  document: DocumentNode;
  renderOptions: RenderInputs;
  marks: Marks;
}

/** The inputs of a check of the paragraph alone: what it takes beside the paragraph. */
export interface CheckerInputs {
  paragraph: Block & { type: 'paragraph' | 'heading' };
  inputs: { style: DocumentNode['style']; lang: string };
  options: RenderInputs;
}

export const STYLES = [
  'weight 400',
  'weight 600',
  'weight 700 in the document style',
  'italic',
  'inline styles',
  'hyphenate on',
  'italic in the document style, hyphenate off',
  'language of its own',
] as const;

/** The checker's inputs for an item: the paragraph, `{ style, lang }` and the options without assets. */
export const checkerInputs = (item: TextCheckItem): CheckerInputs => ({
  paragraph: item.paragraph,
  // `lang` is the language of the document. A language in the style wins over it, as in a render, so the language of
  // a section the paragraph stands in is passed in the style.
  inputs: { style: item.sectionLang ? { ...item.documentStyle, lang: item.sectionLang } : item.documentStyle, lang: item.metaLang },
  options: item.renderOptions,
});

// ---------------------------------------------------------------------------------------------------------
// Random numbers

type Rng = () => number;

/** mulberry32. */
const mulberry = (seed: number): Rng => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** A generator for item `index` of `seed`: the two numbers mixed so that neighbouring items do not correlate. */
const rngFor = (seed: number, index: number): Rng => {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  const r = mulberry((h ^ (h >>> 16)) >>> 0);
  for (let i = 0; i < 4; i += 1) r();
  return r;
};

const pick = <T>(r: Rng, list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;
const chance = (r: Rng, p: number): boolean => r() < p;
const between = (r: Rng, low: number, high: number): number => low + Math.floor(r() * (high - low + 1));
const weighted = <T extends string>(r: Rng, table: [T, number][]): T => {
  const total = table.reduce((sum, [, w]) => sum + w, 0);
  let x = r() * total;
  for (const [name, w] of table) {
    x -= w;
    if (x < 0) return name;
  }
  return table[table.length - 1]![0];
};
const sample = <T>(r: Rng, list: readonly T[], count: number): T[] => {
  const rest = [...list];
  const out: T[] = [];
  while (out.length < count && rest.length > 0) out.push(rest.splice(Math.floor(r() * rest.length), 1)[0] as T);
  return out;
};

// ---------------------------------------------------------------------------------------------------------
// Font sets

const FONT_DIR = new URL('../fonts/', import.meta.url);
const files = new Map<string, Uint8Array>();
const fileBytes = (name: string): Uint8Array => {
  let bytes = files.get(name);
  if (!bytes) {
    bytes = new Uint8Array(readFileSync(new URL(name, FONT_DIR)));
    files.set(name, bytes);
  }
  return bytes;
};
const characterSets = new Map<string, Set<number>>();
const charactersOf = (name: string): Set<number> => {
  let set = characterSets.get(name);
  if (!set) {
    const parsed = fontkit.create(Buffer.from(fileBytes(name))) as Font;
    set = new Set((parsed as unknown as { characterSet: number[] }).characterSet);
    characterSets.set(name, set);
  }
  return set;
};

const INTER = {
  regular: 'Inter-Regular.ttf',
  semibold: 'Inter-SemiBold.ttf',
  bold: 'Inter-Bold.ttf',
  italic: 'Inter-Italic.ttf',
} as const;
const MONO = 'DejaVuSansMono.ttf';
const HEBREW = 'NotoSansHebrew-Regular.ttf';
const ARABIC = 'NotoSansArabic-Regular.ttf';

type FaceKind = { weight: 400 | 600 | 700; style: 'normal' | 'italic'; file: string };
const INTER_FACES: FaceKind[] = [
  { weight: 400, style: 'normal', file: INTER.regular },
  { weight: 600, style: 'normal', file: INTER.semibold },
  { weight: 700, style: 'normal', file: INTER.bold },
  { weight: 400, style: 'italic', file: INTER.italic },
];

const plainFace = (family: string, kind: FaceKind): FontInput => ({
  family,
  weight: kind.weight,
  style: kind.style,
  data: fileBytes(kind.file),
});
const faceWithout = (family: string, kind: FaceKind, drop: string[]): FontInput => {
  const present = charactersOf(kind.file);
  const dropped = drop.filter((ch) => present.has(ch.codePointAt(0) as number));
  return { family, weight: kind.weight, style: kind.style, data: scaledFont(fileBytes(kind.file), { drop: dropped }) };
};
const interFamily = (family: string, drop: string[] = []): FontInput[] =>
  INTER_FACES.map((kind) => (drop.length > 0 ? faceWithout(family, kind, drop) : plainFace(family, kind)));

interface FontSet {
  name: FontSetName;
  variant: string;
  fonts: FontInput[];
  fallbackFonts: string[];
  /** The families a document style may name, and the script their text is written in. */
  families: { family: string; script: 'latin' | 'hebrew' | 'arabic' }[];
  /** Characters a text face of the set lacks and a fallback supplies, for a text that must need one. */
  supplied: string[];
}

const SYMBOLS = ['☐', '☑', '♠', '♪', '✔'];
const DIGITS = [...'0123456789'];

const f1 = (): FontSet => ({
  name: 'F1',
  variant: 'F1',
  fonts: interFamily('Inter'),
  fallbackFonts: [],
  families: [{ family: 'Inter', script: 'latin' }],
  supplied: [],
});

const dejaVu = (): FontInput => ({ family: 'DejaVu Sans Mono', weight: 400, style: 'normal', data: fileBytes(MONO) });
const noto = (family: string, file: string): FontInput => ({ family, weight: 400, style: 'normal', data: fileBytes(file) });

const f2 = (): FontSet => ({
  name: 'F2',
  variant: 'F2',
  fonts: [...interFamily('Inter'), dejaVu(), noto('Noto Sans Hebrew', HEBREW), noto('Noto Sans Arabic', ARABIC)],
  fallbackFonts: ['DejaVu Sans Mono', 'Noto Sans Hebrew', 'Noto Sans Arabic'],
  families: [{ family: 'Inter', script: 'latin' }],
  supplied: SYMBOLS,
});

/** Text faces with gaps: a bold face without a glyph the regular one has, and families without a digit, a hyphen or a space. */
const f3 = (): FontSet => ({
  name: 'F3',
  variant: 'F3',
  fonts: [
    ...INTER_FACES.map((kind) => (kind.weight === 700 ? faceWithout('Inter', kind, ['ö']) : plainFace('Inter', kind))),
    ...interFamily('NoDigit', DIGITS),
    ...interFamily('NoHyphen', ['-']),
    ...interFamily('NoSpace', [' ']),
    // Characters whose mirror image, drawn in right-to-left text, the face lacks: « is drawn as » there.
    ...interFamily('NoMirror', ['\u00bb', ')', ']', '>']),
    faceWithout('Symbols', { weight: 400, style: 'normal', file: MONO }, ['-']),
    noto('Noto Sans Hebrew', HEBREW),
    noto('Noto Sans Arabic', ARABIC),
  ],
  fallbackFonts: ['Symbols', 'Noto Sans Hebrew', 'Noto Sans Arabic'],
  families: [
    { family: 'Inter', script: 'latin' },
    { family: 'NoDigit', script: 'latin' },
    { family: 'NoHyphen', script: 'latin' },
    { family: 'NoSpace', script: 'latin' },
    { family: 'NoMirror', script: 'latin' },
  ],
  supplied: SYMBOLS,
});

// The characters only the last fallback of F4 has: those of Noto Sans Arabic that a fallback may supply.
const LAST = ['!', '.', ':', '-', ...DIGITS, '«', '»', '‐', '⁏', '√', '◌', '⹁'];
const COMMA = ',';
const THIN = ['\u2009', '\u202f'];
const NEAR_MISS = '\u064a';

/** Whether a fallback may supply the character: a script of its own is not supplied (an independent reading of the rule). */
const SUPPLIABLE = /^[\p{Script=Common}\p{Script=Inherited}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]$/u;
const IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;
const suppliable = (ch: string): boolean => SUPPLIABLE.test(ch) && !IGNORABLE.test(ch) && !RTL_CHARACTERS.test(ch);

const unusedCounters = new Map<string, number>();
/** A character of the file that no text uses, one per face, so that every face of a set is a file of its own. */
const nextUnused = (file: string): string => {
  const set = [...charactersOf(file)];
  const list =
    file === HEBREW
      ? set.filter((c) => (c >= 0xfb1d && c <= 0xfb4f) || (c >= 0x0591 && c <= 0x05af))
      : file === ARABIC
        ? set.filter((c) => (c >= 0x0660 && c <= 0x0669) || (c >= 0x06f0 && c <= 0x06f9) || (c >= 0x0750 && c <= 0x077f))
        : set.filter((c) => c > 0x20 && !suppliable(String.fromCodePoint(c)));
  list.sort((a, b) => a - b);
  const i = unusedCounters.get(file) ?? 0;
  unusedCounters.set(file, i + 1);
  if (i >= list.length) throw new Error(`no unused character left in ${file}`);
  return String.fromCodePoint(list[i] as number);
};
const distinctFace = (family: string, file: string, kind: { weight: 400 | 600 | 700; style: 'normal' | 'italic' }, drop: string[]): FontInput =>
  faceWithout(family, { ...kind, file }, [...drop, nextUnused(file)]);

const STYLE_KINDS = [
  { weight: 400, style: 'normal' },
  { weight: 600, style: 'normal' },
  { weight: 700, style: 'normal' },
  { weight: 400, style: 'italic' },
] as const;

/**
 * 64 faces, each with a drop of its own: 52 text faces from the small Hebrew face in 13 families of four, one family
 * of four from the Arabic face, and 8 fallback families of one Arabic face each, with the face that holds the digits
 * and punctuation last.
 */
const f4 = (): FontSet => {
  unusedCounters.clear();
  const fonts: FontInput[] = [];
  const families: FontSet['families'] = [];
  const textDrop = [...LAST, COMMA];
  for (let t = 0; t < 13; t += 1) {
    const family = `T${String(t).padStart(2, '0')}`;
    families.push({ family, script: 'hebrew' });
    for (const kind of STYLE_KINDS) fonts.push(distinctFace(family, HEBREW, kind, textDrop));
  }
  const arabicDrop = [...LAST, COMMA, NEAR_MISS, ...THIN];
  families.push({ family: 'TA', script: 'arabic' });
  for (const kind of STYLE_KINDS) fonts.push(distinctFace('TA', ARABIC, kind, arabicDrop));
  const fallbackFonts: string[] = [];
  for (let k = 0; k < 8; k += 1) {
    const family = `FB${k}`;
    fallbackFonts.push(family);
    const drop = k < 6 ? arabicDrop : k === 6 ? [...LAST, NEAR_MISS, ...THIN] : [];
    fonts.push(distinctFace(family, ARABIC, { weight: 400, style: 'normal' }, drop));
  }
  return { name: 'F4', variant: 'F4', fonts, fallbackFonts, families, supplied: [...LAST, ...THIN] };
};

/** The characters only the last fallback of the second variant of F4 has. */
let manyLast: string[] | null = null;
const f4bLast = (): string[] => {
  if (!manyLast) {
    const hebrew = charactersOf(HEBREW);
    manyLast = [...charactersOf(MONO)]
      .filter((c) => c > 0x20 && c !== 0xa0 && !hebrew.has(c) && suppliable(String.fromCodePoint(c)) && !/\p{M}/u.test(String.fromCodePoint(c)))
      .sort((a, b) => a - b)
      .map((c) => String.fromCodePoint(c));
  }
  return manyLast;
};

/** The second variant: Hebrew text faces, seven Hebrew fallbacks and a monospace face as the eighth, with thousands of characters only it has. */
const f4b = (): FontSet => {
  unusedCounters.clear();
  const fonts: FontInput[] = [];
  const families: FontSet['families'] = [];
  const textDrop = ['-', '‐', '◌', '₪'];
  for (let t = 0; t < 14; t += 1) {
    const family = `T${String(t).padStart(2, '0')}`;
    families.push({ family, script: 'hebrew' });
    for (const kind of STYLE_KINDS) fonts.push(distinctFace(family, HEBREW, kind, textDrop));
  }
  const fallbackFonts: string[] = [];
  for (let k = 0; k < 8; k += 1) {
    const family = `FB${k}`;
    fallbackFonts.push(family);
    fonts.push(
      k < 7
        ? distinctFace(family, HEBREW, { weight: 400, style: 'normal' }, textDrop)
        : distinctFace(family, MONO, { weight: 400, style: 'normal' }, []),
    );
  }
  return { name: 'F4', variant: 'F4b', fonts, fallbackFonts, families, supplied: f4bLast() };
};

/** Four faces of one family, a monospace face, and three fallbacks: symbols, Arabic, Hebrew. */
const f5 = (): FontSet => ({
  name: 'F5',
  variant: 'F5',
  fonts: [
    ...interFamily('Inter'),
    dejaVu(),
    // The same outlines as the monospace face, but another file: one character is taken out of its map.
    faceWithout('Symbols', { weight: 400, style: 'normal', file: MONO }, ['☃']),
    noto('Noto Sans Arabic', ARABIC),
    noto('Noto Sans Hebrew', HEBREW),
  ],
  fallbackFonts: ['Symbols', 'Noto Sans Arabic', 'Noto Sans Hebrew'],
  families: [{ family: 'Inter', script: 'latin' }],
  supplied: SYMBOLS,
});

const builders: Record<string, () => FontSet> = { F1: f1, F2: f2, F3: f3, F4: f4, F4b: f4b, F5: f5 };
const built = new Map<string, FontSet>();
/** A font set by its variant name (`F1` to `F5`, and `F4b`). The files are read and made once per process. */
export const fontSet = (variant: string): FontSet => {
  let set = built.get(variant);
  if (!set) {
    const make = builders[variant];
    if (!make) throw new Error(`unknown font set ${variant}`);
    set = make();
    built.set(variant, set);
  }
  return set;
};

// ---------------------------------------------------------------------------------------------------------
// Words

const EN = [
  'Dear', 'Ms', 'Rivera', 'thank', 'you', 'for', 'your', 'order', 'of', 'three', 'notebooks', 'and', 'two', 'pens',
  'Delivery', 'will', 'take', 'place', 'within', 'five', 'working', 'days', 'Please', 'find', 'the', 'invoice',
  'attached', 'Name', 'Address', 'Quantity', 'Total', 'Signature', 'Yours', 'sincerely', 'registration', 'form',
  'Ada', 'Lovelace', 'Blue', 'Notebook', 'A5', 'shop', 'Payment', 'is', 'due', 'on', 'receipt', 'a', 'well-known',
  'representative', 'acknowledgement', 'to', 'at', 'in',
];
const DE = [
  'Bestellung', 'Rechnung', 'Lieferung', 'vielen', 'Dank', 'für', 'Ihre', 'Anmeldung', 'Adresse', 'Unterschrift',
  'Größe', 'Straße', 'Müller', 'schön', 'übermorgen', 'Maßnahmen', 'und', 'bitte', 'sind', 'zu',
];
const HE = ['\u05e9\u05dc\u05d5\u05dd', '\u05e2\u05d5\u05dc\u05dd', '\u05ea\u05d5\u05d3\u05d4', '\u05d1\u05d1\u05e7\u05e9\u05d4', '\u05d4\u05d6\u05de\u05e0\u05d4', '\u05d7\u05e9\u05d1\u05d5\u05e0\u05d9\u05ea', '\u05dc\u05e7\u05d5\u05d7', '\u05db\u05ea\u05d5\u05d1\u05ea', '\u05de\u05e1\u05e4\u05e8', '\u05e9\u05dd', '\u05e9\u05dc', '\u05e2\u05dc'];
const AR = ['\u0645\u0631\u062d\u0628\u0627', '\u0634\u0643\u0631\u0627', '\u0627\u0644\u0637\u0644\u0628', '\u0641\u0627\u062a\u0648\u0631\u0629', '\u0627\u0644\u0639\u0645\u064a\u0644', '\u0627\u0644\u0639\u0646\u0648\u0627\u0646', '\u0627\u0644\u0633\u0644\u0627\u0645', '\u0639\u0644\u064a\u0643\u0645', '\u0631\u0642\u0645', '\u0627\u0644\u0627\u0633\u0645', '\u0645\u0646', '\u0641\u064a'];
const LONG_WORDS = [
  'Pneumonoultramicroscopicsilicovolcanoconiosis',
  'Supercalifragilisticexpialidocious',
  'Donaudampfschifffahrtsgesellschaftskapitaen',
  'Rindfleischetikettierungsueberwachungsaufgabenuebertragungsgesetz',
  'Kraftfahrzeughaftpflichtversicherung',
  'internationalization',
  'responsibilities',
];
const SOFT_WORDS = ['in\u00adter\u00adna\u00adtion\u00adal', 're\u00adgis\u00adtra\u00adtion', 'Rech\u00adnungs\u00adbe\u00adtrag', 'ac\u00adknowl\u00adedge\u00adment'];

const LANGS = ['en', 'de', 'he', 'ar'] as const;

// ---------------------------------------------------------------------------------------------------------
// Text, in atoms

type Token = { pageNumber: true } | { pageCount: true };
type Atom = string | Token;
const isToken = (atom: Atom): atom is Token => typeof atom !== 'string';
const NUMBER: Token = { pageNumber: true };
const COUNT: Token = { pageCount: true };

interface Ctx {
  r: Rng;
  set: FontSet;
  family: { family: string; script: 'latin' | 'hebrew' | 'arabic' };
  /** The inherited language, for words. */
  lang: string;
}

interface ClassDef {
  name: string;
  /** What it adds: separate atoms (words, tokens), or characters that may stand inside a word. */
  make(c: Ctx): { atoms?: Atom[]; attach?: string };
  /** Whether a text face and fallbacks of the set draw it, so that it may stand in a text that must be accepted. */
  good(c: Ctx): boolean;
  /** Which classes may stand beside it in a text that must be accepted, none by default. */
  rtl?: boolean;
}

const latin = (c: Ctx): boolean => c.family.script === 'latin';
const withFallbacks = (c: Ctx): boolean => c.set.fallbackFonts.length > 0;

const CLASSES: ClassDef[] = [
  { name: 'ascii', make: (c) => ({ atoms: [pick(c.r, ['#4071,', '(3', '3 x 12.50', 'ok!', '"quoted"', '50%', 'a/b;', '[x]', 'A&B'] )] }), good: latin },
  { name: 'latinMarks', make: (c) => ({ attach: pick(c.r, ['é', 'ñ', 'ç', 'ü', 'e\u0301', 'a\u0308', 'ǻ', 'Å', 'ß']) }), good: latin },
  { name: 'greek', make: (c) => ({ atoms: [pick(c.r, ['Ελληνικά', 'αβγ', 'Ωμέγα'])] }), good: latin },
  { name: 'cyrillic', make: (c) => ({ atoms: [pick(c.r, ['Привет', 'мир', 'Заказ'])] }), good: latin },
  { name: 'hebrew', make: (c) => ({ atoms: [pick(c.r, HE), ...(chance(c.r, 0.3) ? [pick(c.r, ['\u05e9\u05b8\u05c1\u05dc\u05d5\u05b9\u05dd', '\u05d1\u05b0\u05bc\u05e8\u05b5\u05d0\u05e9\u05b4\u05c1\u05d9\u05ea', '\u05d0\u05f3'])] : [])] }), good: (c) => c.family.script === 'hebrew' || (c.set.name !== 'F4' && withFallbacks(c)), rtl: true },
  { name: 'arabic', make: (c) => ({ atoms: [pick(c.r, AR), ...(chance(c.r, 0.3) ? ['\u0661\u0662\u0663'] : [])] }), good: withFallbacks, rtl: true },
  { name: 'controlsRemoved', make: (c) => ({ attach: pick(c.r, ['\u0001', '\u0008', '\u000e', '\u001f', '\u001c', '\t', '\ufe0e', '\ufe0f', '\u0000']) }), good: () => true },
  { name: 'neverDrawn', make: (c) => ({ attach: pick(c.r, ['\u00ad', '\u200b', '\u200c', '\u200d', '\u2060']) }), good: () => true },
  { name: 'digitsTokens', make: (c) => ({ atoms: pick(c.r, [['Page ', NUMBER, ' of ', COUNT], ['No.12', NUMBER], [NUMBER, '3'], ['p.', NUMBER, '/', COUNT]] as Atom[][]) }), good: latin },
  { name: 'newlines', make: (c) => ({ attach: pick(c.r, ['\n', '\n\n', ' \n', '\n ', '\r', '\r\n', '\u000b', '\u000c', '\u0085', '\u2028', '\u2029']) }), good: () => true },
  { name: 'softHyphens', make: (c) => ({ atoms: [pick(c.r, SOFT_WORDS)] }), good: latin },
  { name: 'longWords', make: (c) => ({ atoms: [pick(c.r, LONG_WORDS)] }), good: latin },
  { name: 'mirrored', make: (c) => ({ atoms: [pick(c.r, ['(\u05d0)', '[\u05d1] <\u05d2>', '«\u05e9\u05dc\u05d5\u05dd»', '(a) [b]', '{x}'])] }), good: (c) => latin(c) && withFallbacks(c) },
  { name: 'tokensRtl', make: (c) => ({ atoms: [pick(c.r, HE), ' ', NUMBER, ' ', pick(c.r, AR), ' ', COUNT] }), good: (c) => latin(c) && withFallbacks(c), rtl: true },
  // The classes below are refused or may be: they stand only in texts built to meet them.
  { name: 'cjk', make: (c) => ({ atoms: [pick(c.r, ['中文', '日本語', '한', '漢', 'ไทย', 'ก\u0e47'])] }), good: () => false },
  {
    name: 'emoji',
    make: (c) => ({ atoms: [pick(c.r, ['😀', '😀\ufe0f', '👍🏽', '👨\u200d👩\u200d👧', '☑\ufe0f', '❤\ufe0f', '🎉', 'Name: Ada 😀'])] }),
    good: () => false,
  },
  { name: 'flags', make: (c) => ({ atoms: [pick(c.r, ['🇬🇧', '🇩🇪', '🏳\ufe0f\u200d🌈'])] }), good: () => false },
  { name: 'keycaps', make: (c) => ({ atoms: [pick(c.r, ['1\ufe0f\u20e3', '#\ufe0f\u20e3', '*\u20e3'])] }), good: () => false },
  { name: 'puaBmp', make: (c) => ({ attach: pick(c.r, ['\ue000', '\uf8ff', '\ue123', '\uf000']) }), good: () => false },
  { name: 'puaA', make: (c) => ({ attach: pick(c.r, ['\u{f0000}', '\u{ffffd}', '\u{f1234}']) }), good: () => false },
  { name: 'puaB', make: (c) => ({ attach: pick(c.r, ['\u{100000}', '\u{10fffd}', '\u{101234}']) }), good: () => false },
  { name: 'dirOverride', make: (c) => ({ atoms: [pick(c.r, ['\u202e', '\u202d']) + pick(c.r, ['Ada', 'Lovelace', 'abc'])] }), good: () => false },
  {
    name: 'dirControls',
    make: (c) => ({ attach: pick(c.r, ['\u202a', '\u202b', '\u202c', '\u2066', '\u2067', '\u2068', '\u2069', '\u200e', '\u200f', '\u061c']) }),
    good: () => false,
  },
  { name: 'rtlRefused', make: (c) => ({ atoms: [pick(c.r, ['\u0710\u0712\u0713', '\u0780\u0781\u0782', '\u07ca\u07cb\u07cc', '\u{10900}\u{10901}', '\u{1e900}\u{1e901}', '\u05c8', '\u05eb', '\u08b5', '\u0870'])] }), good: () => false, rtl: true },
  { name: 'rtlBoundary', make: (c) => ({ atoms: [pick(c.r, ['\u08be', '\u08c7', '\u08c8', '\u0600', '\u061d', '\u05c7', '\u05c8'])] }), good: () => false, rtl: true },
  { name: 'presentationForms', make: (c) => ({ atoms: [pick(c.r, ['\ufb4f', '\ufefb', '\ufdf2', '\ufdd0', '\ufb1d'])] }), good: () => false, rtl: true },
  { name: 'unassigned', make: (c) => ({ attach: pick(c.r, ['\u0378', '\u0fff', '\u{e0080}', '\u2fe0', '\u{323af}']) }), good: () => false },
  { name: 'noncharacters', make: (c) => ({ attach: pick(c.r, ['\ufffe', '\uffff', '\u{1fffe}', '\u{10ffff}', '\ufdef']) }), good: () => false },
  { name: 'loneSurrogates', make: (c) => ({ attach: pick(c.r, ['\ud800', '\udc00', '\udbff', '\ud83d']) }), good: () => false },
  { name: 'controlsKept', make: (c) => ({ attach: pick(c.r, ['\u007f', '\u0080', '\u009f', '\u0084']) }), good: () => false },
  { name: 'feff', make: () => ({ attach: '\ufeff' }), good: () => false },
  // The fixed bounds of the right-to-left path: isolates nested too deep, and too many opened.
  {
    name: 'bidiNesting',
    make: (c) => ({ atoms: [`${pick(c.r, HE)} ${'\u2066'.repeat(between(c.r, 17, 24))}x${'\u2069'.repeat(17)}`] }),
    good: () => false,
    rtl: true,
  },
  { name: 'bidiInitiators', make: (c) => ({ atoms: [`${pick(c.r, HE)} ${'\u2067\u2069'.repeat(between(c.r, 1025, 1100))}`] }), good: () => false, rtl: true },
];
const CLASS_BY_NAME = new Map(CLASSES.map((c) => [c.name, c]));
const GOOD = CLASSES.filter((c) => c.good !== undefined && !['cjk'].includes(c.name));
/** The classes that stand in the "heavy" items: the ones refused or likely to be. */
const HEAVY_NAMES = [
  'cjk', 'emoji', 'flags', 'keycaps', 'puaBmp', 'puaA', 'puaB', 'dirOverride', 'dirControls', 'rtlRefused', 'rtlBoundary',
  'presentationForms', 'unassigned', 'noncharacters', 'loneSurrogates', 'controlsKept', 'feff', 'bidiNesting', 'bidiInitiators',
] as const;
/** Every class a mark may name. */
export const CLASS_NAMES: string[] = [
  ...CLASSES.map((c) => c.name),
  'gapFace',
  'boldGap',
  'blank',
  'fallbackSymbols',
  'fallbackSupplied',
  'pairRuleAndMissing',
  'pairMissingThenUnsupplied',
  'pairFaceAndMissing',
  'pairWordStyleAndMissing',
  'pairPieceBoundAndMissing',
];

const PAIR_KINDS = [
  'pairRuleAndMissing',
  'pairMissingThenUnsupplied',
  'pairFaceAndMissing',
  'pairWordStyleAndMissing',
  'pairPieceBoundAndMissing',
] as const;

const vocabOf = (c: Ctx): string[] => {
  if (c.family.script === 'hebrew') return HE;
  if (c.family.script === 'arabic') return AR;
  return c.lang === 'de' && chance(c.r, 0.5) ? DE : EN;
};

const baseWords = (c: Ctx, count: number): Atom[] => Array.from({ length: count }, () => pick(c.r, vocabOf(c)));

/** Inserts `snippet` into the words: as a word of its own, or glued to a word at its start, its end or inside it. */
const insert = (c: Ctx, words: Atom[], def: ClassDef): void => {
  const made = def.make(c);
  if (made.atoms) {
    words.splice(Math.floor(c.r() * (words.length + 1)), 0, ...made.atoms);
    return;
  }
  const strings = words.map((w, i) => (typeof w === 'string' ? i : -1)).filter((i) => i >= 0);
  if (strings.length === 0) {
    words.push(made.attach as string);
    return;
  }
  const at = pick(c.r, strings);
  const word = [...(words[at] as string)];
  const where = c.r();
  const cut = where < 0.3 ? 0 : where < 0.6 ? word.length : between(c.r, 0, word.length);
  words[at] = [...word.slice(0, cut), made.attach as string, ...word.slice(cut)].join('');
};

/** Joins the words into atoms with spaces between them, a token on its own. */
const join = (words: Atom[], r: Rng, newlines = 0): Atom[] => {
  const out: Atom[] = [];
  for (const word of words) {
    const last = out[out.length - 1];
    if (typeof word === 'string' && typeof last === 'string') out[out.length - 1] = last + (chance(r, newlines) ? pick(r, ['\n', '\n\n', ' \n']) : ' ') + word;
    else if (typeof word === 'string' && last !== undefined && chance(r, 0.5)) out.push(' ' + word);
    else out.push(word);
  }
  return out;
};

// ---------------------------------------------------------------------------------------------------------
// Inlines

interface InlineStyle {
  font?: string;
  weight?: 400 | 600 | 700;
  italic?: boolean;
  lang?: string;
}

const toInline = (value: string, style: InlineStyle | undefined): Inline =>
  style && Object.keys(style).length > 0 ? { text: value, ...style } : value;

/**
 * Cuts a string at code point boundaries into `count` parts at most. With `atSpaces` a cut falls only next to a
 * space, so that a word of Hebrew or Arabic is never cut by a change of style.
 */
const cutString = (r: Rng, value: string, count: number, atSpaces: boolean): string[] => {
  const points = [...value];
  const candidates = Array.from({ length: Math.max(0, points.length - 1) }, (_, i) => i + 1).filter(
    (i) => !atSpaces || points[i - 1] === ' ' || points[i] === ' ' || points[i - 1] === '\n' || points[i] === '\n',
  );
  if (candidates.length === 0 || count < 2) return [value];
  const cuts = sample(r, candidates, Math.min(count - 1, candidates.length)).sort((a, b) => a - b);
  const parts: string[] = [];
  let from = 0;
  for (const cut of [...cuts, points.length]) {
    parts.push(points.slice(from, cut).join(''));
    from = cut;
  }
  return parts;
};

// ---------------------------------------------------------------------------------------------------------
// Items

const SIZES = { body: 4000, heading1: 200, heading2: 200, fixedCell: 220, autoCell: 220, gridCell: 220, checkboxLabel: 500, choicesLabel: 500, headerBand: 140, footerBand: 140 } as const;

interface Recipe {
  atoms: Atom[];
  classes: Set<string>;
  fallback: boolean;
  rtlRule: boolean;
  k?: KnownDifference;
  pair?: string;
  mode: string;
  /** Per-atom inline style, set by the mode that needs one, else chosen by the style number. */
  inlines?: Inline[];
  maxItems?: number;
  /** A document font family and weight/italic to put in the document style by the mode. */
  family?: string;
  paragraphStyle?: ParagraphStyle;
  /** The item is rendered and checked with no fallback fonts. */
  noFallback?: boolean;
}

/** The modes whose text is meant to be accepted: nothing in it asks for a face that does not exist. */
const SAFE_MODES = new Set(['clean', 'fallback', 'blank', 'k1', 'k2', 'k2wrap', 'k3']);

const MODES_COMMON: [string, number][] = [['clean', 0.12], ['fallback', 0.25], ['heavy', 0.27], ['pair', 0.35], ['blank', 0.065]];

/** Chooses how an item is composed. */
const modeFor = (r: Rng, set: FontSet): string => {
  if (set.name === 'F1') return weighted(r, [['clean', 0.35], ['heavy', 0.3], ['pair', 0.3], ['blank', 0.05]]);
  if (set.name === 'F3') {
    return weighted(r, [['clean', 0.1], ['fallback', 0.23], ['heavy', 0.25], ['pair', 0.28], ['blank', 0.05], ['k1', 0.04], ['k2', 0.03], ['k2wrap', 0.03], ['k3', 0.05]]);
  }
  return weighted(r, MODES_COMMON as [string, number][]);
};

const wordCount = (r: Rng, context: ContextName, set: FontSet): number => {
  const cap = SIZES[context];
  if (context === 'body' && set.name === 'F5' && chance(r, 0.15)) return between(r, 60, Math.floor(cap / 7));
  if (chance(r, 0.08)) return between(r, 0, 1);
  const max = Math.min(14, Math.floor(cap / 12));
  return between(r, 1, chance(r, 0.15) ? Math.min(40, Math.floor(cap / 8)) : max);
};

/** A body-length text for a mode, capped for the context. */
const composeText = (c: Ctx, context: ContextName, set: FontSet, recipe: Recipe, defs: ClassDef[]): Atom[] => {
  const words = baseWords(c, wordCount(c.r, context, set));
  for (const def of defs) {
    insert(c, words, def);
    recipe.classes.add(def.name);
  }
  return join(words, c.r, words.length > 60 ? 0.04 : 0);
};

const goodFor = (c: Ctx): ClassDef[] => {
  const chosen: ClassDef[] = [];
  for (const def of GOOD) {
    if (!def.good(c)) continue;
    // Right-to-left words are drawn from fallbacks only in a text that is not itself right to left.
    const p = def.name === 'ascii' ? 0.5 : 0.16;
    if (chance(c.r, p)) chosen.push(def);
  }
  return chosen;
};

/** The characters a fallback supplies, as atoms to put in a text that must need one. */
const suppliedAtoms = (c: Ctx, recipe: Recipe): Atom[] => {
  const set = c.set;
  if (set.name === 'F4') {
    recipe.classes.add('fallbackSupplied');
    const pool = set.variant === 'F4b' ? set.supplied : [...LAST.filter((ch) => ch !== '-' && ch !== '‐'), COMMA, ...THIN];
    const n = set.variant === 'F4b' ? between(c.r, 3, 30) : between(c.r, 1, 4);
    return [sample(c.r, pool, n).join('')];
  }
  const kind = pick(c.r, ['symbols', 'symbols', 'hebrew', 'arabic']);
  if (kind === 'symbols') {
    recipe.classes.add('fallbackSymbols');
    return [sample(c.r, SYMBOLS, between(c.r, 1, 3)).join('')];
  }
  recipe.classes.add(kind);
  return [pick(c.r, kind === 'hebrew' ? HE : AR)];
};

const missingGlyphAtoms = (c: Ctx): Atom[] => [pick(c.r, ['中', '日本', '😀', '漢字', 'ก', '\u{1f1e9}\u{1f1ea}'])];

const recipeFor = (r: Rng, context: ContextName, set: FontSet, family: FontSet['families'][number], lang: string): Recipe => {
  const c: Ctx = { r, set, family, lang };
  const mode = modeFor(r, set);
  const recipe: Recipe = { atoms: [], classes: new Set(), fallback: false, rtlRule: false, mode };
  // The text face of the document: the one that makes the text a good one, or a face with a gap.
  switch (mode) {
    case 'clean': {
      recipe.atoms = composeText(c, context, set, recipe, goodFor(c));
      break;
    }
    case 'fallback': {
      if (set.fallbackFonts.length === 0) return recipeFor(r, context, set, family, lang);
      const words = baseWords(c, Math.max(1, wordCount(r, context, set)));
      const defs = goodFor(c);
      for (const def of defs) {
        insert(c, words, def);
        recipe.classes.add(def.name);
      }
      const supplied = suppliedAtoms(c, recipe);
      const attach = supplied.length === 1 && chance(r, 0.4);
      if (attach) {
        const at = Math.floor(r() * words.length);
        const w = words[at];
        words[at] = typeof w === 'string' ? (chance(r, 0.5) ? w + supplied[0] : (supplied[0] as string) + w) : supplied[0] as string;
        // A fallback character next to a word of right-to-left text is still accepted, so it stays marked.
      } else words.splice(Math.floor(r() * (words.length + 1)), 0, ...supplied);
      recipe.atoms = join(words, r);
      recipe.fallback = true;
      break;
    }
    case 'heavy': {
      // Beside the refused classes, one or two of the classes this set does not draw (Greek in a Hebrew face).
      const defs = [
        ...goodFor(c),
        ...sample(r, GOOD.filter((d) => !d.good(c)), between(r, 1, 3)),
        ...sample(r, HEAVY_NAMES, between(r, 3, 5)).map((n) => CLASS_BY_NAME.get(n) as ClassDef),
      ];
      if (set.name === 'F3') {
        if (chance(r, 0.6)) {
          recipe.family = pick(r, ['NoDigit', 'NoHyphen', 'NoSpace']);
          recipe.classes.add('gapFace');
          const extra = recipe.family === 'NoDigit' ? ['order 4071'] : recipe.family === 'NoHyphen' ? ['well-known'] : [' ', 'a b'];
          defs.push({ name: 'gapFace', make: () => ({ atoms: [pick(r, extra)] }), good: () => false });
        }
        if (chance(r, 0.35)) {
          recipe.paragraphStyle = { weight: 700 };
          recipe.classes.add('boldGap');
          defs.push({ name: 'boldGap', make: () => ({ atoms: [pick(r, ['Löwe', 'schön', 'öffentlich', 'Größe'])] }), good: () => false });
        }
      }
      const atoms = composeText(c, context, set, recipe, defs);
      recipe.atoms = atoms;
      break;
    }
    case 'blank': {
      recipe.atoms = [pick(r, ['\u3000', '\u2028', '\u00a0', ' ', '\u3000\u00a0 ', '   ', '\u2028\u2028'])];
      recipe.classes.add('blank');
      break;
    }
    case 'k1': {
      // A text face without a hyphen, with long words and soft hyphens that a narrow cell breaks.
      recipe.family = 'NoHyphen';
      recipe.k = 'K1';
      const words = baseWords(c, between(r, 1, 6));
      insert(c, words, CLASS_BY_NAME.get('longWords') as ClassDef);
      insert(c, words, CLASS_BY_NAME.get('softHyphens') as ClassDef);
      if (chance(r, 0.5)) insert(c, words, CLASS_BY_NAME.get('longWords') as ClassDef);
      recipe.classes.add('longWords');
      recipe.classes.add('softHyphens');
      recipe.atoms = join(words.map((w) => (typeof w === 'string' ? w.replaceAll('-', '') : w)), r);
      recipe.paragraphStyle = { hyphenate: true };
      break;
    }
    case 'k2': {
      // A text face without a space and no fallback fonts: spaces only before a newline or at the end, where a render
      // never draws them, and none inside the text.
      recipe.family = 'NoSpace';
      recipe.k = 'K2';
      recipe.noFallback = true;
      const parts = baseWords(c, between(r, 1, 4)).map((w) => String(w));
      const pieces: string[] = [];
      parts.forEach((w, i) => {
        pieces.push(w);
        if (i < parts.length - 1) pieces.push(pick(r, [' \n', '\n', '  \n', '\n ']));
      });
      if (chance(r, 0.6)) pieces.push(pick(r, [' ', '  ', ' \n']));
      recipe.atoms = [pieces.join('')];
      recipe.classes.add('newlines');
      break;
    }
    case 'k2wrap': {
      // A text face without a space, with fallback fonts that draw the spaces, in a text long enough to wrap: at a soft
      // wrap a render looks for the space in the face of the last run of the line.
      recipe.family = 'NoSpace';
      recipe.k = 'K2';
      const words = baseWords(c, Math.min(between(r, 14, 24), Math.floor(SIZES[context] / 7)));
      recipe.atoms = join(words, r);
      break;
    }
    case 'k3': {
      // Two characters on one right-to-left line, each found only when the glyph of the drawn text is looked up: a
      // bracket whose mirror image, drawn in right-to-left text, the face lacks. The pieces of the line are cut by
      // the face (the Hebrew comes from a fallback), so a render meets them in visual order and a check in logical.
      recipe.family = 'NoMirror';
      recipe.k = 'K3';
      const word = (): string => pick(r, HE);
      const marks = sample(r, ['\u00ab', '(', '[', '<'], between(r, 2, 3));
      recipe.atoms = [marks.reduce((text, mark) => `${text} ${mark} ${word()}`, word())];
      recipe.classes.add('hebrew');
      recipe.classes.add('mirrored');
      break;
    }
    case 'pair': {
      return pairRecipe(c, set, recipe);
    }
    default:
      throw new Error(`unknown mode ${mode}`);
  }
  // A right-to-left rule violation in a text that holds right-to-left text is refused before any glyph is looked at.
  if (recipe.mode === 'heavy') {
    const rtlViolation = ['dirOverride', 'rtlRefused', 'presentationForms'].filter((n) => recipe.classes.has(n));
    const rtlPresent = RTL_CHARACTERS.test(recipe.atoms.filter((a): a is string => typeof a === 'string').join(''));
    // The bounds are checked in the order of the text, so a bound beside a rule violation may come first.
    const bounded = recipe.classes.has('bidiNesting') || recipe.classes.has('bidiInitiators');
    if (rtlViolation.length > 0 && rtlPresent && !bounded) recipe.rtlRule = true;
  }
  return recipe;
};

const RTL_CHARACTERS = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const RTL_RULE_SNIPPETS: [string, string][] = [
  ['dirOverride', '\u202e'],
  ['dirOverride', '\u202d'],
  ['rtlRefused', '\u0710\u0712'],
  ['rtlRefused', '\u0780\u0781'],
  ['rtlRefused', '\u07ca\u07cb'],
  ['rtlRefused', '\u{10900}'],
  ['presentationForms', '\ufb4f'],
  ['presentationForms', '\ufdd0'],
  ['rtlRefused', '\u08b5'],
  ['rtlRefused', '\u0870'],
];

/** The five kinds of two problems in one paragraph. */
const pairRecipe = (c: Ctx, set: FontSet, recipe: Recipe): Recipe => {
  const r = c.r;
  const kind = pick(r, PAIR_KINDS);
  recipe.pair = kind;
  recipe.classes.add(kind);
  const own = c.family.script === 'arabic' ? AR : HE;
  const rtlWord = (): string => pick(r, own);
  const lead = baseWords(c, between(r, 1, 3)).join(' ');
  const missing = String(pick(r, missingGlyphAtoms(c)));
  const style = (): InlineStyle | undefined => (chance(r, 0.4) ? { weight: pick(r, [600, 700] as const) } : undefined);
  const inlines: Inline[] = [];
  const flip = chance(r, 0.5);
  const order = (a: Inline, b: Inline): Inline[] => (flip ? [b, a] : [a, b]);
  switch (kind) {
    case 'pairRuleAndMissing': {
      const [className, snippet] = pick(r, RTL_RULE_SNIPPETS);
      recipe.classes.add(className);
      recipe.classes.add('cjk');
      recipe.rtlRule = true;
      const together = chance(r, 0.4);
      const rule = `${rtlWord()} ${snippet}${chance(r, 0.5) ? 'x' : ''} ${rtlWord()}`;
      if (together) inlines.push(flip ? `${lead} ${missing} ${rule}` : `${lead} ${rule} ${missing}`);
      else inlines.push(...order(toInline(`${lead} ${missing}`, style()), toInline(rule, style())));
      break;
    }
    case 'pairMissingThenUnsupplied': {
      // A missing glyph in an earlier inline, and in a later one a character a fallback may not supply, with
      // text a fallback could have drawn beside it.
      const [className, snippet] = pick(r, RTL_RULE_SNIPPETS);
      recipe.classes.add(className);
      recipe.rtlRule = true;
      const supplied = set.supplied.length > 0 ? String(pick(r, set.supplied)) : '';
      inlines.push(toInline(`${lead} ${missing}`, style()));
      inlines.push(toInline(`${rtlWord()} ${supplied} ${snippet}`, style()));
      break;
    }
    case 'pairFaceAndMissing': {
      // A face that does not exist (600 italic) in one inline, a missing glyph in another.
      const noFace = toInline(`${lead} ${rtlWord()}`, { weight: 600, italic: true });
      inlines.push(...order(noFace, toInline(`${lead} ${missing}`, style())));
      break;
    }
    case 'pairWordStyleAndMissing': {
      // A word of Hebrew or Arabic cut by a change of style, and a missing glyph.
      const word = [...rtlWord() + rtlWord()];
      const cut = Math.max(1, Math.floor(word.length / 2));
      const split = [toInline(word.slice(0, cut).join(''), undefined), toInline(word.slice(cut).join(''), { weight: pick(r, [600, 700] as const) })];
      // One in three has no missing glyph, so that the refusal for the style change is seen on its own.
      if (chance(r, 0.33)) inlines.push(...split);
      else inlines.push(...(flip ? [toInline(`${missing} `, undefined), ...split] : [...split, toInline(` ${missing}`, undefined)]));
      break;
    }
    case 'pairPieceBoundAndMissing': {
      // A text cut into more pieces than `maxItems` 40 allows, and a missing glyph. With fallback fonts the pieces
      // are the changes of face inside one text; without, only the inlines can add up.
      recipe.maxItems = 40;
      const repeats = between(r, 22, 36);
      const letter = c.family.script === 'latin' ? 'a' : c.family.script === 'hebrew' ? HE[0]![0]! : AR[0]![0]!;
      const other = set.fallbackFonts.length === 0 ? '' : set.name === 'F4' ? pick(r, ['.', ':', '!', '4']) : pick(r, SYMBOLS);
      const parts: Inline[] = set.fallbackFonts.length > 0 ? [toInline(`${letter}${other}`.repeat(repeats), undefined)] : [];
      if (set.fallbackFonts.length === 0) {
        const alternate: InlineStyle[] = [{ weight: 700 }, { weight: 600 }, {}];
        for (let i = 0; i < repeats + 20; i += 1) parts.push(toInline(`${letter} `, alternate[i % alternate.length]));
      }
      parts.splice(flip ? 0 : parts.length, 0, toInline(missing, undefined));
      inlines.push(...parts);
      break;
    }
  }
  recipe.inlines = inlines;
  if (kind === 'pairPieceBoundAndMissing') recipe.rtlRule = false;
  return recipe;
};

// ---------------------------------------------------------------------------------------------------------
// Building the paragraph, then the document around it

const META = { title: 'Order form', author: 'Example Shop', creationDate: '2026-12-01' };

/** Style of an item: where each of the eight shows. */
const styleParts = (style: number, r: Rng): { document: ParagraphStyle & { font?: string }; paragraph: ParagraphStyle; inline: boolean } => {
  switch (style) {
    case 0:
      return { document: {}, paragraph: { weight: 400 }, inline: false };
    case 1:
      return { document: {}, paragraph: { weight: 600 }, inline: false };
    case 2:
      return { document: { weight: 700 }, paragraph: {}, inline: false };
    case 3:
      return { document: {}, paragraph: { italic: true }, inline: false };
    case 4:
      return { document: {}, paragraph: {}, inline: true };
    case 5:
      return { document: {}, paragraph: { hyphenate: true }, inline: false };
    case 6:
      return { document: { italic: true }, paragraph: { hyphenate: false }, inline: false };
    default:
      return { document: {}, paragraph: { lang: pick(r, LANGS) }, inline: false };
  }
};

const LABEL_CONTEXTS: ContextName[] = ['checkboxLabel', 'choicesLabel'];

/** Page with room for a band: the top and bottom margins hold the header and footer. */
const page = (header?: Block[], footer?: Block[]): DocumentNode['page'] => ({
  width: 595.28,
  height: 841.89,
  margins: { top: 150, right: 50, bottom: 150, left: 50 },
  ...(header ? { header: { content: header } } : {}),
  ...(footer ? { footer: { content: footer } } : {}),
});

const wrap = (context: ContextName, block: Block, r: Rng): { content: Block[]; header?: Block[]; footer?: Block[] } => {
  const filler: Block = { type: 'spacer', height: 12 };
  switch (context) {
    case 'body':
    case 'heading1':
    case 'heading2':
      return { content: [block] };
    case 'fixedCell': {
      const width = between(r, 40, 220);
      const second = chance(r, 0.3);
      return {
        content: [
          {
            type: 'table',
            columns: second ? [{ width }, { fr: 1 }] : [{ width }],
            rows: [second ? [block, filler] : [block]],
            ...(chance(r, 0.5) ? { rules: true } : {}),
          },
        ],
      };
    }
    case 'autoCell': {
      const column = chance(r, 0.6) ? { auto: true as const, maxWidth: between(r, 40, 300) } : { auto: true as const };
      return chance(r, 0.5)
        ? { content: [{ type: 'table', columns: [column], rows: [[block]] }] }
        : { content: [{ type: 'grid', columns: [column], cells: [[block]] }] };
    }
    case 'gridCell': {
      const columns = chance(r, 0.5) ? [{ fr: 1 }, { fr: between(r, 1, 3) }] : [{ width: between(r, 40, 240) }, { fr: 1 }];
      return { content: [{ type: 'grid', columns, cells: [chance(r, 0.5) ? [block, filler] : [filler, block]], gutter: between(r, 0, 12) }] };
    }
    case 'checkboxLabel':
    case 'choicesLabel':
      return { content: [block] };
    case 'headerBand':
      return { content: [filler], header: [block] };
    case 'footerBand':
      return { content: [filler], footer: [block] };
  }
};

/** One item of `seed`. */
export function generateItem(seed: number, index: number): TextCheckItem {
  const r = rngFor(seed, index);
  const context = CONTEXTS[index % CONTEXTS.length] as ContextName;
  const setName = FONT_SETS[Math.floor(index / CONTEXTS.length) % FONT_SETS.length] as FontSetName;
  // One in four of the fourth set is the variant with many characters only the last fallback has.
  const variant = setName === 'F4' && chance(r, 0.25) ? 'F4b' : setName;
  const set = fontSet(variant);

  const metaLang = pick(r, LANGS);
  const sectioned = !['headerBand', 'footerBand'].includes(context) && chance(r, 0.25);
  const sectionLang = sectioned ? pick(r, LANGS.filter((l) => l !== metaLang)) : null;
  // One document style in eight sets a language of its own, which wins over `meta.lang`; a section's wins over both.
  const styleLang = chance(r, 0.125) ? pick(r, LANGS) : undefined;
  const lang = sectionLang ?? styleLang ?? metaLang;
  const defaultFamily = set.families.length > 1 && set.name === 'F4' ? pick(r, set.families) : (set.families[0] as FontSet['families'][number]);
  let recipe = recipeFor(r, context, set, defaultFamily, lang);
  let family = defaultFamily;
  if (recipe.family) family = set.families.find((f) => f.family === recipe.family) ?? family;
  // Arabic text faces take Arabic words, Hebrew ones Hebrew: the recipe was made with the default family; for a
  // family of another script it is made again.
  if (family !== defaultFamily && family.script !== defaultFamily.script) recipe = recipeFor(r, context, set, family, lang);

  const heading = context === 'heading1' ? 1 : context === 'heading2' ? 2 : 0;
  // A text that must be accepted never asks for a face the sets lack (italic with another weight than 400); a
  // heading has weight 700 or 600 of its own, so it takes no italic.
  const safe = SAFE_MODES.has(recipe.mode);
  let style = Math.floor(r() * STYLES.length);
  if (safe && heading && (style === 3 || style === 6)) style = pick(r, [0, 1, 2, 4, 5, 7]);
  const parts = styleParts(style, r);
  const paragraphStyle: ParagraphStyle = { ...parts.paragraph, ...recipe.paragraphStyle };
  const label = LABEL_CONTEXTS.includes(context);

  // The inlines: one, or several cut at random places, or the ones the mode made.
  let inlines: Inline[];
  if (recipe.inlines) inlines = recipe.inlines;
  else {
    inlines = [];
    for (const atom of recipe.atoms) {
      if (isToken(atom)) {
        inlines.push(atom);
        continue;
      }
      const cuts = parts.inline || chance(r, set.name === 'F5' ? 0.03 : 0.2) ? between(r, 2, 5) : 1;
      for (const piece of cutString(r, atom, cuts, safe && RTL_CHARACTERS.test(atom))) {
        const own: InlineStyle = {};
        const italic = parts.document.italic === true || paragraphStyle.italic === true;
        const weight = heading === 1 ? 700 : heading === 2 ? 600 : (paragraphStyle.weight ?? parts.document.weight ?? 400);
        const mono = set.name === 'F5' && chance(r, 0.08) && !recipe.fallback && (!safe || (!italic && weight === 400));
        if (parts.inline && chance(r, 0.7)) {
          const kind = r();
          const w = pick(r, [600, 700] as const);
          if (kind < 0.5) {
            if (!safe || (!italic && !mono)) own.weight = w;
          } else if (kind < 0.75) {
            if (!safe || (weight === 400 && !mono)) own.italic = true;
          }
          if (chance(r, 0.15)) own.lang = pick(r, LANGS);
        }
        if (mono) own.font = 'DejaVu Sans Mono';
        inlines.push(toInline(piece, own));
      }
    }
  }
  // A label has no style of its own: what a paragraph style would set goes onto its inlines.
  if (label) {
    for (const key of ['weight', 'italic', 'lang'] as const) {
      const value = paragraphStyle[key];
      if (value === undefined) continue;
      inlines = inlines.map((inline) => (typeof inline === 'string' ? { text: inline, [key]: value } : 'text' in inline ? { ...inline, [key]: value } : inline));
    }
  }
  const paragraph: Block & { type: 'paragraph' | 'heading' } = label
    ? { type: 'paragraph', content: inlines }
    : heading
      ? { type: 'heading', level: heading, content: inlines, ...paragraphStyle }
      : { type: 'paragraph', content: inlines, ...paragraphStyle };

  const documentStyle: DocumentNode['style'] = {
    font: family.family,
    size: pick(r, [9, 10, 11, 12]),
    ...parts.document,
    ...(styleLang ? { lang: styleLang } : {}),
  };

  // The block as the document holds it.
  let block: Block;
  if (context === 'checkboxLabel') block = { type: 'checkbox', label: inlines, checked: chance(r, 0.5) };
  else if (context === 'choicesLabel') block = { type: 'choices', items: [{ label: inlines, checked: chance(r, 0.5) }] };
  else block = paragraph;
  const { content, header, footer } = wrap(context, block, r);
  const body: Block[] = sectionLang ? [{ type: 'section', lang: sectionLang, content }] : content;

  const document: DocumentNode = {
    meta: { ...META, lang: metaLang },
    page: page(header, footer),
    style: documentStyle,
    content: body,
  };
  const renderOptions: RenderInputs = {
    fonts: set.fonts,
    fallbackFonts: recipe.noFallback ? [] : set.fallbackFonts,
    ...(recipe.maxItems ? { limits: { maxItems: recipe.maxItems } } : {}),
  };
  const marks: Marks = {
    fallback: recipe.fallback,
    rtlRule: recipe.rtlRule,
    ...(recipe.k ? { k: recipe.k } : {}),
    classes: [...recipe.classes].sort(),
    ...(recipe.pair ? { pair: recipe.pair } : {}),
    mode: recipe.mode,
  };
  return { index, context, fontSet: setName, variant, style, lang, metaLang, sectionLang, paragraph, documentStyle, document, renderOptions, marks };
}

/** Items `0` to `count - 1` of `seed`. */
export function* generateItems(seed: number, count: number): Generator<TextCheckItem> {
  for (let i = 0; i < count; i += 1) yield generateItem(seed, i);
}

/**
 * The indexes of a kept sample: `perCell` items of each context and font set pair, the first ones of the
 * sequence, in order of index.
 */
export const sampleIndexes = (perCell: number): number[] => Array.from({ length: perCell * CONTEXTS.length * FONT_SETS.length }, (_, i) => i);

/** The number of kinds of `overCapItem`, the last of which is exactly at the cap. */
export const OVER_CAP_KINDS = 5;

/**
 * Item `k` of the texts over a cap of the check, which `render` takes: more than 16,384 code units in one inline,
 * the same with two page tokens counted as 3 each, more than 4,096 inlines, and one string of 16,384 code units
 * used three times. Every fifth item is exactly at the cap and must be accepted. Their indexes start at
 * 1,000,000, so that they never meet the index of `generateItem`.
 */
export function overCapItem(seed: number, k: number): TextCheckItem {
  const r = rngFor(seed ^ 0x5bd1e995, k);
  const kind = k % OVER_CAP_KINDS;
  const set = fontSet(k % 2 === 0 ? 'F1' : 'F5');
  const filler = (length: number): string => {
    let out = '';
    while (out.length < length) out += `${pick(r, EN)} `;
    return out.slice(0, length);
  };
  let content: Inline[];
  let overCap: Marks['overCap'];
  if (kind === 0) {
    content = [filler(16_385 + between(r, 0, 2_000))];
    overCap = 'length';
  } else if (kind === 1) {
    content = [filler(16_380), { pageNumber: true }, { pageCount: true }];
    overCap = 'token';
  } else if (kind === 2) {
    content = Array.from({ length: 4_097 + between(r, 0, 40) }, (_, i) => (i % 2 === 0 ? 'ab ' : { text: 'cd ', weight: 700 as const }));
    overCap = 'inlines';
  } else if (kind === 3) {
    const shared = filler(16_384);
    content = [shared, shared, shared];
    overCap = 'shared';
  } else {
    content = [filler(16_384)];
  }
  const paragraph: Paragraph = { type: 'paragraph', content };
  const documentStyle: DocumentNode['style'] = { font: 'Inter', size: 11 };
  const document: DocumentNode = {
    meta: { ...META, lang: 'en' },
    page: page(),
    style: documentStyle,
    content: [paragraph],
  };
  const marks: Marks = { fallback: false, rtlRule: false, classes: [], mode: kind === 4 ? 'atCap' : 'overCap', ...(overCap ? { overCap } : {}) };
  return {
    index: 1_000_000 + k,
    context: 'body',
    fontSet: set.name,
    variant: set.variant,
    style: 0,
    lang: 'en',
    metaLang: 'en',
    sectionLang: null,
    paragraph,
    documentStyle,
    document,
    renderOptions: { fonts: set.fonts, fallbackFonts: set.fallbackFonts },
    marks,
  };
}
