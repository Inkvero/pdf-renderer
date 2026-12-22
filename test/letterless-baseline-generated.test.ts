// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents in which every piece of text that is shaped holds at least one letter: no piece of only
// digits, punctuation, symbols or spaces. Paragraphs, headings, tables, grids, boxes, groups, sections with a
// language, check boxes and choices; runs of Inter in four faces with and without OpenType features; letters
// from a fallback font; hyphenation; page breaks; and, with the Hebrew and Arabic fonts, paragraphs of
// right-to-left words.
//
// (a) The generator is checked. Per document, two checks, each written apart from the layout:
//     - a static one: the text of every paragraph is cut where the library can cut it into pieces (every line
//       break opportunity of the text, every hyphenation point, every change of style and of font), and each
//       part must hold a character of a script of its own (not Common, Inherited or Unknown);
//     - a dynamic one: every text that is shaped while the document is rendered (the measurements, the trial
//       pieces of line breaking and the drawn pieces) is recorded and must hold such a character, but for a
//       single code point, which the library measures on its own for an estimate.
// (b) The bytes, or the error, of every document pinned as one digest per batch of documents, as laid out
//     by 0.9.0 (but for lines with a character from a fallback font, re-pinned after such a line took the metrics of
//     the font of its text), and the fixture and the examples pinned one by one (see `PINNED_EXAMPLES`).

import { createHash } from 'node:crypto';
import { LineBreaker } from 'linebreak';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadFonts } from '../examples/files.ts';
import type { Example } from '../examples/files.ts';
import { form } from '../examples/form.ts';
import { invoice } from '../examples/invoice.ts';
import { letter } from '../examples/letter.ts';
import { box, checkbox, choices, grid, group, heading, line, pageBreak, paragraph, render, RenderError, section, spacer, table } from '../src/index.ts';
import type { Block, Column, DocumentNode, FontInput, Inline, TableRules } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import { hyphenationPoints } from '../src/hyphenate.ts';
import { NEVER_DRAWN } from '../src/fonts.ts';
import { fallbackMaySupply, splitByFace } from '../src/text/faces.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { structureText } from './support/struct.ts';

const MONO = 'DejaVu Sans Mono';
const HEBREW = 'Noto Sans Hebrew';
const ARABIC = 'Noto Sans Arabic';
const FONTS: FontInput[] = [
  ...basicFixture().fonts,
  { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') },
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
  { family: HEBREW, weight: 700, style: 'normal', data: loadFont('NotoSansHebrew-Bold.ttf') },
  { family: ARABIC, weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') },
  { family: ARABIC, weight: 700, style: 'normal', data: loadFont('NotoSansArabic-Bold.ttf') },
];

/** The fallback fonts of a document: none, the mono font only, or that and the Hebrew and Arabic fonts. */
const FALLBACKS: readonly (readonly string[])[] = [[], [MONO], [MONO, HEBREW, ARABIC]];

const DOCUMENTS = 1600;
const RUN = 200;

/** The seeds in which 0.9.0 shapes a text without a letter after all (see the test); found by the check below, none by guess. (Seeds 1065 and 1250 were two more, because a text of spaces only was shaped there: such a text is no longer counted.) */
const EXCLUDED = new Set<number>([31, 178, 242, 247, 371, 508, 537, 587, 664, 718, 775, 924, 928, 1070, 1262, 1284, 1301, 1314]);

/**
 * The outcomes of 0.9.0 for each batch of `RUN` generated documents without a space after a fallback character, hashes
 * and errors joined; but for lines with a character from a fallback font, placed by the metrics of the font of their text,
 * for a space at the end of each line that a newline ends, and for a row of a table with `splitRows` kept with what stands before it, which is cut where it stands when it does not fit the rest of the page.
 */
const PINNED: string[] = [
  'a59f6c7c3cb233de324fd86165ecf7f4c44d867bd5595040459967879790e09d',
  '116a8a1df3d4a2b35f8ff1039ba41baadfe10cbcb6c46152b8bd85a5ac6fd3d4',
  '78a7eccf7821619745267c6925a9a01e71220def09377853bc4f4cbbd8115c19',
  '5263e9e28f31bc34cf1451708257da2d345e35a956e423370e2ab51128daf688',
  '3e7c2be6db152b08ee051a9468f7110533e3e4363cb7d1c82e1c3c10e1e01807',
  '4fe0664a95b48fda81468a40292c83f0f7139b26d3a3ad9d483de90a00852fa7',
  'fab5f92288de05a3d632acc5d171ee1958df18d82417cafade4ec89fe3afc307',
  'a26304cf991478b86e71e7afdc5eeb6cce67fdeb243340e1ce6f5bf18ec3e5f5',
];

/** The outcomes for the documents with a space after a character from a fallback font (`spaceAfterFallback`), as laid out once such a space takes the font of the text and such a line the metrics of that font, and once a row of a table with `splitRows` kept with what stands before it is cut where it stands when it does not fit the rest of the page. */
const PINNED_SPACE: string[] = [
  'c3d5a53888827efa4a511b105088d00c99b8463ba6fac20c9819718ba4bd3fb6',
  'd10eb32ecb73b3d0054b77ee1cd29b13b03afdc2f6d453c89736dfb4b999fa74',
  '65e7496de648772d13651b7e0e5c49ee0c178d908d443b7a669ae2e5caef760f',
  '53454ce9ae2702fb171eb70446a25e37b0742b1fd51e934139c07706a9db7570',
  '883ec6cdb12eefabbc629481e90af3819a82c8b84445b74ef2b4410acd4bc2c7',
  '8a0c199719661597d0a1d806e223647b0574eabc545bfff5183f9633e1406385',
  'd2f4fa0d96eb104896720c1306a3706166c5704b80c4279e151d53af3a4d2954',
  'c678cb24c5c55e184a890b722930d94e2e180f5c2dbcce725dee93685b6b4ab2',
];

/** The text read back through the tag tree (in NFC, soft hyphens removed) of the same documents: as 0.9.0 gave it, but for
 * a space where a newline ends a line. */
const PINNED_SPACE_TEXT: string[] = [
  'e962e3c32717be8e7678770671b517c546783f8d11de7b52e1e3264ab4f9126a',
  'b9aa433cea60d795751709de397ff06fca4f7269f0db454694c7704b4cc6deb7',
  'b641ab00b66bb077c5ad9bb28a02ae2fcac855f1cdbb957eb7b5e8e12ba2f02e',
  'c2066855de4db26d6f668f48a2882c354abf6b50e53a406b7582349f6550f8d9',
  '17dfb38e673152e4f54da10b68f33a35c04b50eb64b138fb6b19ef2d5c50eac2',
  '9d638cd0d3c07cd347996beed8947b596746decc9aa178d3798d332075de91b7',
  'd8384700e278c255d4a02bbed4f13cd96ed6163c2af45483f489abb27ac12b48',
  'b415f5394ddbefb798bc08943e86f5dac27133cfe6c7072235bf70dff20dcfdb',
];
/**
 * The fixture and the three examples as 0.9.0 renders them, but for the invoice, whose amounts stand alone in table
 * cells: pinned with a piece without letters shaped with the script of the text around it; and all with a space at the end of each line that a newline ends.
 */
const PINNED_EXAMPLES: string[] = [
  'ee25d77a92df54855078b66187e9ea394cf51d59c111381108e7739b714aa2f7',
  '9c94495a6c72cc332bdaa6dea6db4e1580c993d4c88a1262f163dfd37badade7',
  'da94d69fe689338031742a5d31521edc19dd5c7397837e1928d148bd0a8770db',
  'd1811dde393e8199bfb4880c5d07de3244808d04e811748183e014e85d3fb1e5',
];

/** A small deterministic generator (mulberry32). */
const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// ---------------------------------------------------------------------------------------------------------------
// The checkers.

/**
 * What the shaper takes as a script of its own: a character that is not of the script Common, Inherited or
 * Unknown (the test fontkit makes when it picks a script from a text; a text with none is shaped under the
 * font's default script).
 */
/** A piece of spaces and no-break spaces only (a space that takes the font of the text, standing between two pieces of a fallback font): shaped as Latin, with no pair to adjust. */
const ONLY_SPACES = /^[ \u00a0\u00ad]+$/u;
const HAS_SCRIPT = /[^\p{Script=Common}\p{Script=Inherited}\p{Script=Unknown}]/u;

/** One paragraph's runs as the checker sees them: the texts in order, with what decides the cuts. */
interface Paragraph {
  runs: string[];
  hyphenate: boolean;
  lang: string;
  /** Holds a character of a right-to-left block, so it is cut by level and script and not only by face. */
  rightToLeft: boolean;
}

const RIGHT_TO_LEFT = /[֐-ࣿ]/u;

/** The inlines of every text-bearing block of a document, in order, with the language and hyphenation that apply. */
function paragraphsOf(document: DocumentNode): Paragraph[] {
  const found: Paragraph[] = [];
  type Inherited = { hyphenate: boolean; lang: string };
  const add = (inlines: Inline[], style: { hyphenate?: boolean; lang?: string }, inherited: Inherited): void => {
    const runs = inlines.map((inline) => (typeof inline === 'string' ? inline : 'text' in inline ? inline.text : ''));
    let lang = style.lang ?? inherited.lang;
    for (const inline of inlines) {
      if (typeof inline !== 'string' && 'text' in inline && inline.lang !== undefined) {
        lang = inline.lang;
        break;
      }
    }
    found.push({ runs, hyphenate: style.hyphenate ?? inherited.hyphenate, lang, rightToLeft: RIGHT_TO_LEFT.test(runs.join('')) });
  };
  const visit = (block: Block, inherited: Inherited): void => {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        add(block.content, block, inherited);
        break;
      case 'checkbox':
        if (block.label) add(block.label, {}, inherited);
        break;
      case 'choices':
        for (const item of block.items) add(item.label, {}, inherited);
        break;
      case 'table':
        for (const row of [...(block.header ?? []), ...block.rows]) for (const cell of row) visit(cell, inherited);
        break;
      case 'grid':
        for (const row of block.cells) for (const cell of row) visit(cell, inherited);
        break;
      case 'box':
      case 'group':
        for (const inner of block.content) visit(inner, inherited);
        break;
      case 'section':
        for (const inner of block.content) visit(inner, { ...inherited, lang: block.lang ?? inherited.lang });
        break;
      default:
        break;
    }
  };
  const base = { hyphenate: document.style.hyphenate ?? false, lang: document.style.lang ?? document.meta.lang };
  for (const block of document.content) visit(block, base);
  return found;
}

/**
 * The parts of a paragraph that are letterless, as the library forms pieces. A piece is one run, in one face,
 * clipped to one line. A line may begin or end at any line break opportunity of the whole text (the same
 * `linebreak` the library cuts with, on the texts of all runs joined), or at a hyphenation point of a word
 * (words end at white space; the patterns of the language of the paragraph), or, inside a word that is wider
 * than the line, anywhere; a run and a face end where their texts end (`splitByFace` cuts each run by the face
 * of each character, with the fallback fonts of the book). So the text is cut at every one of those places at
 * once, and each part is a piece that can stand alone on a line: it must hold a character of a script of its
 * own. Cuts anywhere inside a word are not enumerated here; the dynamic check covers them, as it sees every
 * text that is shaped. A paragraph with right-to-left text is cut by level and script as well; it is held to
 * one run of words made of letters only, separated by single spaces, and then every piece holds a word.
 */
function letterlessParts(paragraph: Paragraph, book: FontBook): string[] {
  const all = paragraph.runs.join('');
  const bad: string[] = [];
  if (paragraph.rightToLeft) {
    if (paragraph.runs.length !== 1) return [`${paragraph.runs.length} runs in a paragraph with right-to-left text`];
    for (const word of all.split(' ')) if (!HAS_SCRIPT.test(word) || /[\p{N}\p{P}\p{S}]/u.test(word)) bad.push(word);
    return bad;
  }
  const cuts = new Set<number>();
  const breaker = new LineBreaker(all);
  for (let found = breaker.nextBreak(); found; found = breaker.nextBreak()) cuts.add(found.position);
  if (paragraph.hyphenate) {
    for (const match of all.matchAll(/\S+/gu)) {
      for (const point of hyphenationPoints(match[0], paragraph.lang)) cuts.add(match.index + point);
    }
  }
  const face = book.face('Inter', 400, false);
  let offset = 0;
  for (const run of paragraph.runs) {
    cuts.add(offset);
    for (const piece of splitByFace(book, face, run)) {
      cuts.add(offset);
      offset += piece.text.length;
    }
    cuts.add(offset);
  }
  const ordered = [...cuts].filter((cut) => cut >= 0 && cut <= all.length).sort((a, b) => a - b);
  for (let i = 1; i < ordered.length; i += 1) {
    // A soft hyphen is not drawn and not shaped (the font book removes it before measuring): a part of it alone is no piece.
    const part = all.slice(ordered[i - 1]!, ordered[i]!);
    if (part.replaceAll('\u00ad', '') !== '' && !HAS_SCRIPT.test(part) && !ONLY_SPACES.test(part)) bad.push(part);
  }
  return bad;
}


/**
 * Whether a document holds a space or a no-break space after a character that a fallback font supplies (the
 * mark of such a character, a soft hyphen or a line feed in between do not matter): in a paragraph without
 * right-to-left text, such a space is drawn in the font of the text and not, as in 0.9.0, in the fallback
 * font. A run with a character of a script of its own is not cut and has none. Spaces before such a
 * character, at the start of a run and after text in the font of the text are as they were.
 */
function spaceAfterFallback(document: DocumentNode, book: FontBook): boolean {
  const face = book.face('Inter', 400, false);
  const chain = book.chain(face);
  const noGlyph = (code: number): boolean => code === 0x0a || NEVER_DRAWN.has(code);
  return paragraphsOf(document).some(
    (paragraph) =>
      !paragraph.rightToLeft &&
      paragraph.runs.some((run) => {
        if (![...run].every((ch) => noGlyph(ch.codePointAt(0) as number) || fallbackMaySupply(ch))) return false;
        let inFallback = false;
        for (const ch of run) {
          const code = ch.codePointAt(0) as number;
          if (noGlyph(code) || /\p{M}/u.test(ch)) continue;
          if (code === 0x20 || code === 0xa0) {
            if (inFallback) return true;
            continue;
          }
          inFallback = !book.has(face, code) && chain.slice(1).some((other) => book.has(other, code));
        }
        return false;
      }),
  );
}

/** The texts shaped while a document renders, recorded when they hold no character of a script of its own. */
const letterless = new Set<string>();
let shaped = 0;
const restores: (() => void)[] = [];

beforeAll(() => {
  for (const method of ['measure', 'shape'] as const) {
    const prototype = FontBook.prototype as unknown as Record<string, (this: FontBook, face: unknown, text: string, ...rest: unknown[]) => unknown>;
    const original = prototype[method]!;
    prototype[method] = function (this: FontBook, face: unknown, text: string, ...rest: unknown[]) {
      shaped += 1;
      // A single code point is measured on its own for an estimate (`estimateEnd` in lines.ts: each distinct code
      // point once per render, to bound a search); it has no pair to adjust and is not a piece of a line.
      if ([...text].length > 1 && !HAS_SCRIPT.test(text) && !ONLY_SPACES.test(text)) letterless.add(text);
      return original.call(this, face, text, ...rest);
    };
    restores.push(() => {
      prototype[method] = original;
    });
  }
});
afterAll(() => {
  for (const restore of restores) restore();
});

// ---------------------------------------------------------------------------------------------------------------
// The generator.

/** Words of letters. */
const PLAIN = [
  'a', 'of', 'the', 'name', 'value', 'account', 'reference', 'due', 'date', 'amount', 'Main', 'Street', 'Westbridge',
  'documentation', 'administration', 'renewal', 'membership', 'opening', 'hours', 'Invoice', 'total', 'Please', 'pay',
  'within', 'days', 'international', 'representation',
];
/**
 * Words with digits between letters: no line break opportunity inside, and a letter after every run of digits,
 * so that a word cut anywhere (a word that does not fit a line is) leaves no digits alone. A line is far wider
 * than three characters, so no part of a cut is of the digits and their punctuation only.
 */
const MIXED = ['No12x', 'Q4x', 'v26b', 'A12b', 'x3,5y', 'Ref26x', 'Plan9b', 'B2B', 'M4.5m', 'a1b'];
/** Letters with punctuation and symbols around them, in one word. */
const PUNCTUATED = ['(name)', 'amount:', 'date,', 'end.', '"quoted"', 'a/b', 'ab-cd', "O'Neil", 'R&D', '[ref]', 'total;', 'what?', '#tag', '‘ab’', 'a–b'];
const GREEK = ['Αθήνα', 'καλημέρα', 'Ελλάδα', 'τιμή', 'ποσό'];
const CYRILLIC = ['Москва', 'привет', 'счёт', 'сумма', 'дата'];
/** A letter with a combining mark after it (two code points) and the same written composed. */
const MARKED = ['café', 'naïve', 'resumé', 'café', 'naïve'];
/** Letters Inter lacks and DejaVu Sans Mono has (Latin, Greek and Cyrillic): each cut of the text in the fallback font holds one. */
const FALLBACK_LETTERS = ['ɕɼ', 'aʅb', 'ͷϘϙ', 'Ԑԑx', 'ϛϞ', 'ɽa', 'abɕ', 'ϛϞ́'];
const HEBREW_WORDS = ['שלום', 'עולם', 'בית', 'ספר', 'מים'];
const ARABIC_WORDS = ['مرحبا', 'كتاب', 'بيت', 'سلام'];

const FEATURES = [['tnum'], ['zero'], ['tnum', 'zero'], ['ss01'], ['case'], ['cv11'], ['calt'], ['kern'], ['frac'], ['cpsp'], ['dlig']];
const INSETS = [0, 1, 2, 3, 4, 5];
const LANGS = ['en', 'de', 'el', 'ru', 'hr', 'tr', 'fr'];

function generate(seed: number): { document: DocumentNode; fallbackFonts: string[] } {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const chance = (p: number): boolean => next() < p;

  const fallbackFonts = [...pick([FALLBACKS[0]!, FALLBACKS[0]!, FALLBACKS[1]!, FALLBACKS[1]!, FALLBACKS[2]!])];
  const withMono = fallbackFonts.includes(MONO);
  const withRtl = fallbackFonts.includes(HEBREW);
  const hyphenate = chance(0.35);

  /** One word, from a pool that suits the document. */
  const word = (): string => {
    const kind = next();
    if (kind < 0.42) return pick(PLAIN);
    if (kind < 0.54) return pick(MIXED);
    if (kind < 0.66) return pick(PUNCTUATED);
    if (kind < 0.72) return pick(GREEK);
    if (kind < 0.78) return pick(CYRILLIC);
    if (kind < 0.84) return pick(MARKED);
    if (kind < 0.92 && withMono) return pick(FALLBACK_LETTERS);
    // A soft hyphen inside a long word: both sides hold letters.
    const long = pick(PLAIN.filter((value) => value.length >= 8));
    const at = int(3, long.length - 3);
    return `${long.slice(0, at)}­${long.slice(at)}`;
  };

  const styleOf = (italics: boolean): { weight?: 600 | 700; italic?: boolean; features?: string[]; size?: number; lang?: string } => ({
    ...(chance(0.3) ? { weight: pick([600, 700] as const) } : italics && chance(0.2) ? { italic: true } : {}),
    ...(chance(0.3) ? { features: [...pick(FEATURES)] } : {}),
    ...(chance(0.12) ? { size: pick([8, 9, 11, 12]) } : {}),
    ...(chance(0.08) ? { lang: pick(LANGS) } : {}),
  });

  /**
   * Inlines of `count` words. A separator belongs to the word before it, so no run begins with a space and no
   * part of a text is a separator alone; a run changes at word ends, now and then inside a word of letters.
   */
  const inlines = (count: number, italics = true): Inline[] => {
    if (withRtl && chance(0.1)) {
      // Right-to-left words (and Latin words) in one run, separated by single spaces.
      const words = Array.from({ length: count }, () => (chance(0.6) ? pick(chance(0.5) ? HEBREW_WORDS : ARABIC_WORDS) : pick(PLAIN)));
      return [words.join(' ')];
    }
    const words = Array.from({ length: count }, () => word());
    const runs: Inline[] = [];
    let current = '';
    let style = styleOf(italics);
    const flush = (): void => {
      if (current === '') return;
      runs.push(Object.keys(style).length === 0 ? current : { text: current, ...style });
      current = '';
      style = styleOf(italics);
    };
    words.forEach((value, index) => {
      const last = index === words.length - 1;
      const separator = last ? '' : chance(0.05) ? '\n' : chance(0.06) ? ' ' : ' ';
      if (/^[a-z]{6,}$/u.test(value) && chance(0.15)) {
        // A change of style inside a word of letters: both parts hold letters.
        const at = int(2, value.length - 2);
        current += value.slice(0, at);
        flush();
        current += value.slice(at) + separator;
      } else {
        current += value + separator;
      }
      if (chance(0.45)) flush();
    });
    flush();
    return runs;
  };

  const paragraphStyle = (): { size?: number; align?: 'left' | 'right' | 'center'; hyphenate?: boolean; spaceAfter?: number } => ({
    ...(chance(0.25) ? { align: pick(['left', 'right', 'center'] as const) } : {}),
    ...(chance(0.15) ? { size: pick([8, 9, 11]) } : {}),
    ...(chance(0.12) ? { spaceAfter: pick([0, 2, 8]) } : {}),
    ...(chance(0.08) ? { hyphenate: !hyphenate } : {}),
  });

  /** Text blocks; `plain`: a paragraph or a heading only, as a cell of a table with `splitRows` holds. Italic is for runs in a paragraph: the bold faces have none. */
  const text = (plain = false): Block => {
    if (plain) return chance(0.85) ? paragraph(inlines(int(1, 8)), paragraphStyle()) : heading(pick([1, 2] as const), inlines(int(1, 4), false));
    const kind = next();
    if (kind < 0.5) return paragraph(inlines(int(1, 8)), paragraphStyle());
    if (kind < 0.62) return paragraph(inlines(int(1, 3)), { ...paragraphStyle(), align: pick(['left', 'right', 'center'] as const) });
    if (kind < 0.76) return group([paragraph(inlines(int(1, 3))), paragraph(inlines(int(1, 6)), { size: pick([8, 12]) })], chance(0.4) ? { keepTogether: pick([true, 'ifFits'] as const) } : {});
    if (kind < 0.88) return heading(pick([1, 2] as const), inlines(int(1, 4), false));
    if (kind < 0.94) return checkbox({ label: inlines(int(1, 3)), ...(chance(0.5) ? { checked: true } : {}) });
    return choices({ items: Array.from({ length: int(1, 5) }, () => ({ label: inlines(int(1, 2)), ...(chance(0.3) ? { checked: true } : {}) })) });
  };

  const inset = (): { inset?: number } => (chance(0.8) ? { inset: pick(INSETS) } : {});

  const columnsOf = (count: number): Column[] =>
    Array.from({ length: count }, (): Column => {
      const kind = next();
      const align = chance(0.3) ? { align: pick(['left', 'right', 'center'] as const) } : {};
      if (kind < 0.4) return { auto: true, ...(chance(0.35) ? { maxWidth: int(90, 200) } : {}), ...align };
      if (kind < 0.75) return { fr: pick([1, 1, 2]), ...align };
      return { width: int(90, 150), ...align };
    });

  const boxOf = (depth: number): Block =>
    box(
      Array.from({ length: int(0, 2) }, () => (depth < 2 && chance(0.2) ? boxOf(depth + 1) : text())),
      {
        ...(chance(0.6) ? { stroke: { width: pick([0.3, 0.5, 1, 2]), color: '#555555' } } : {}),
        ...(chance(0.4) ? { radius: pick([2, 4, 8]) } : {}),
        ...inset(),
      },
    );

  const cell = (rich: boolean): Block => (rich && chance(0.18) ? boxOf(1) : text(!rich));

  const gridOf = (): Block => {
    const columns = columnsOf(int(1, 3));
    const cells = Array.from({ length: int(1, 4) }, () => columns.slice(0, int(1, columns.length)).map(() => cell(true)));
    return grid({
      columns,
      cells,
      ...(chance(0.5) ? { gutter: pick([2, 4, 10]) } : {}),
      ...(chance(0.4) ? { rowGap: pick([2, 6]) } : {}),
    });
  };

  const rulesOf = (): boolean | TableRules =>
    pick<boolean | TableRules>([
      false,
      true,
      { width: 0.4, color: '#aaaaaa' },
      { width: pick([0.4, 1, 3]), color: '#777777', vertical: true },
      { width: pick([0.4, 2]), color: '#777777', frame: true },
    ]);

  const tableOf = (): Block => {
    const columns = columnsOf(int(1, 3));
    const splitRows = chance(0.3);
    const header = Array.from({ length: pick([0, 0, 1, 2]) }, () => columns.map(() => cell(true)));
    const rows = Array.from({ length: int(1, 14) }, () => columns.map(() => cell(!splitRows)));
    const rules = rulesOf();
    return table({
      columns,
      ...(header.length > 0 ? { header } : {}),
      rows,
      ...(rules !== false || chance(0.5) ? { rules } : {}),
      ...inset(),
      ...(chance(0.5) ? { gutter: pick([0, 3, 8]) } : {}),
      ...(chance(0.2) ? { keepLastRows: int(1, 3) } : {}),
      ...(splitRows ? { splitRows } : {}),
    });
  };

  const content: Block[] = [];
  for (let b = int(1, 6); b > 0; b -= 1) {
    const kind = next();
    if (kind < 0.35) content.push(tableOf());
    else if (kind < 0.47) content.push(boxOf(0));
    else if (kind < 0.6) content.push(gridOf());
    else if (kind < 0.68) content.push(pageBreak());
    else if (kind < 0.72) content.push(spacer(int(10, 200)));
    else if (kind < 0.75) content.push(line());
    else if (kind < 0.84) content.push(section(Array.from({ length: int(1, 3) }, () => (chance(0.5) ? text() : tableOf())), { lang: pick(LANGS) }));
    else content.push(text());
  }
  const width = pick([420, 480, 595.28]);
  const margin = pick([30, 40]);
  return {
    document: {
      meta: { title: 'Letters', author: 'Example Author', lang: pick(LANGS), creationDate: '2026-12-13' },
      page: { width, height: pick([420, 600, 841.89]), margins: { top: margin, right: margin, bottom: margin, left: margin } },
      style: { font: 'Inter', size: pick([8, 10, 12]), hyphenate, ...(chance(0.1) ? { lang: pick(LANGS) } : {}) },
      content,
    },
    fallbackFonts,
  };
}

/** The pinned hash of a render, or its error as code, message and details. */
const outcome = async (document: DocumentNode, fallbackFonts: string[]): Promise<string> => {
  try {
    return pinnedHash((await render(document, { fonts: FONTS, fallbackFonts, limits: { maxPages: 50 } })).pdf);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${error.message} ${JSON.stringify(error.details)}`;
  }
};

/** The books the static check cuts with, one per set of fallback fonts. */
const BOOKS = new Map<string, FontBook>();
const bookFor = (fallbackFonts: string[]): FontBook => {
  const key = fallbackFonts.join('|');
  let book = BOOKS.get(key);
  if (!book) {
    book = new FontBook(FONTS, { fallbackFonts });
    BOOKS.set(key, book);
  }
  return book;
};

/** The one pass over the generated documents that both tests read. */
interface Generated {
  started: number;
  digests: string[];
  spaceDigests: string[];
  /** Null when `pdfinfo` is not available. */
  textDigests: string[] | null;
  unexpected: string[];
  errors: Map<string, number>;
  count: { rendered: number; failed: number; excluded: number; spaced: number; spacedExcluded: number; paragraphs: number; rightToLeft: number; withFallback: number; hyphenated: number; texts: number };
}
let generatedRun: Promise<Generated> | undefined;
const generated = (): Promise<Generated> => (generatedRun ??= generate_all());

async function generate_all(): Promise<Generated> {
  const started = performance.now();
  const digests: string[] = [];
  const spaceDigests: string[] = [];
  const textDigests: string[] = [];
  let haveText = true;
  const unexpected: string[] = [];
  const errors = new Map<string, number>();
  const count = { rendered: 0, failed: 0, excluded: 0, spaced: 0, spacedExcluded: 0, paragraphs: 0, rightToLeft: 0, withFallback: 0, hyphenated: 0, texts: 0 };
  let digest = createHash('sha256');
  let spaceDigest = createHash('sha256');
  let textDigest = createHash('sha256');
  for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
    const { document, fallbackFonts } = generate(seed);
    const paragraphs = paragraphsOf(document);
    const book = bookFor(fallbackFonts);
    const bad = paragraphs.flatMap((paragraph) => letterlessParts(paragraph, book));
    expect(bad, `seed ${seed}: parts without a letter`).toEqual([]);
    count.paragraphs += paragraphs.length;
    count.rightToLeft += paragraphs.filter((paragraph) => paragraph.rightToLeft).length;
    count.hyphenated += paragraphs.filter((paragraph) => paragraph.hyphenate).length;
    if (fallbackFonts.length > 0) count.withFallback += 1;
    const spacedText = spaceAfterFallback(document, book);

    letterless.clear();
    const before = shaped;
    const got = await outcome(document, fallbackFonts);
    const spaced = spacedText;
    count.texts += shaped - before;
    if (letterless.size > 0 && EXCLUDED.has(seed)) {
      // Where a line is close to the width it is given, line breaking measures trial parts of a word that can be
      // letterless (a word cut before its punctuation). A document of 0.9.0 in which that happens is not one
      // without a letterless piece, and is left out of the digest (its bytes may rightly change).
      count.excluded += 1;
      if (spaced) {
        count.spacedExcluded += 1;
        spaceDigest.update(`${seed} excluded\n`);
        textDigest.update(`${seed} excluded\n`);
      } else digest.update(`${seed} excluded\n`);
    } else {
      if (letterless.size > 0) unexpected.push(`seed ${seed}: ${JSON.stringify([...letterless])}`);
      if (spaced) count.spaced += 1;
      else if (/^[0-9a-f]{64}$/.test(got)) count.rendered += 1;
      else {
        count.failed += 1;
        const code = got.slice(0, 90);
        errors.set(code, (errors.get(code) ?? 0) + 1);
      }
      expect(got, `seed ${seed}`).not.toMatch(/^INTERNAL/);
      if (spaced) {
        spaceDigest.update(`${seed} ${got}\n`);
        if (/^[0-9a-f]{64}$/.test(got) && haveText) {
          const { pdf } = await render(document, { fonts: FONTS, fallbackFonts, limits: { maxPages: 50 } });
          const read = await structureText(pdf);
          if (read === null) haveText = false;
          else textDigest.update(`${seed} ${read.blocks.map((block) => block.text.replace(/­/g, '')).join('\n').normalize('NFC')}\n`);
        }
      } else digest.update(`${seed} ${got}\n`);
    }
    if (seed % RUN === 0) {
      digests.push(digest.digest('hex'));
      spaceDigests.push(spaceDigest.digest('hex'));
      textDigests.push(textDigest.digest('hex'));
      digest = createHash('sha256');
      spaceDigest = createHash('sha256');
      textDigest = createHash('sha256');
    }
  }
  return { started, digests, spaceDigests, textDigests: haveText ? textDigests : null, unexpected, errors, count };
}

describe('documents with a letter in every piece', () => {
  it('the checker finds the parts without a letter that the library can stand alone', () => {
    const book = bookFor([MONO]);
    const check = (runs: string[], extra: Partial<Paragraph> = {}): string[] =>
      letterlessParts({ runs, hyphenate: false, lang: 'en', rightToLeft: false, ...extra }, book);
    expect(check(['The date 17.11.2026 is set'])).toEqual(['17.11.2026 ']);
    expect(check(['due ', '17.11.2026'])).toEqual(['17.11.2026']);
    expect(check(['due', ' 2026'])).toEqual(['2026']);
    expect(check(['ab-12'])).toEqual([]);
    expect(check(['ab-', '12'])).toEqual(['12']);
    expect(check(['ab → cd'])).toEqual(['→ ']);
    expect(check(['ɕɼ2'])).toEqual(['2']);
    // A piece of spaces only is no part without a letter: it is shaped as Latin and has no pair to adjust.
    expect(check(['name amount', ' '])).toEqual([]);
    expect(check(['ɕɼ \u00a0 ɕɼ'])).toEqual([]);
    expect(check(['a1,250.00 of the name ', 'value'])).toEqual([]);
    expect(check(['שלום 12'], { rightToLeft: true })).toEqual(['12']);
    expect(check(['שלום', ' abc'], { rightToLeft: true })).toHaveLength(1);
    expect(HAS_SCRIPT.test('17.11.2026,')).toBe(false);
    expect(HAS_SCRIPT.test('é́')).toBe(true);
  });

  it('the four Inter faces have the same characters, so the static check may cut with one of them', () => {
    const book = bookFor([MONO]);
    const faces = [book.face('Inter', 400, false), book.face('Inter', 400, true), book.face('Inter', 600, false), book.face('Inter', 700, false)];
    const alphabet = new Set<string>();
    for (const value of [...PLAIN, ...MIXED, ...PUNCTUATED, ...GREEK, ...CYRILLIC, ...MARKED, ...FALLBACK_LETTERS, ' ', '\n', ' ']) {
      for (const ch of value) alphabet.add(ch);
    }
    for (const ch of alphabet) {
      const code = ch.codePointAt(0) as number;
      expect(new Set(faces.map((face) => book.has(face, code))).size, `U+${code.toString(16)}`).toBe(1);
    }
  });

  it('render the fixture and the examples to their pinned bytes', { timeout: 120_000 }, async () => {
    const basic = basicFixture();
    const got = [pinnedHash((await render(basic.document, { fonts: basic.fonts })).pdf)];
    const exampleFonts = loadFonts();
    for (const build of [letter, invoice, form] as (() => Example)[]) {
      const { document, assets } = build();
      got.push(pinnedHash((await render(document, { fonts: exampleFonts, assets })).pdf));
    }
    expect(got).toEqual(PINNED_EXAMPLES);
  });

  it(`render ${DOCUMENTS} documents, each piece with a letter, to their pinned bytes`, { timeout: 1_800_000 }, async () => {
    const { digests, count, errors, unexpected, started } = await generated();
    console.info(`letters in every piece, generated: ${JSON.stringify(count)} in ${Math.round((performance.now() - started) / 1000)} s`);
    console.info(`errors: ${JSON.stringify([...errors].map(([code, n]) => [code.slice(0, 30), n]))}`);
    expect(unexpected, 'documents in which a text without a letter is shaped').toEqual([]);
    expect(count.rendered + count.failed + count.spaced).toBeGreaterThanOrEqual(1500);
    expect(count.rendered + count.spaced).toBeGreaterThanOrEqual(1000);
    expect(count.rightToLeft).toBeGreaterThan(50);
    expect(count.withFallback).toBeGreaterThan(DOCUMENTS / 2);
    // The documents with a space after a fallback character are the other test's; all the others are as in 0.9.0, but for lines with a fallback character (see PINNED).
    expect(count.spaced).toBeGreaterThan(500);
    expect(count.rendered + count.failed + count.excluded + count.spaced).toBe(DOCUMENTS);
    expect(digests).toEqual(PINNED);
  });

  it(`documents with a space after a character from a fallback font: bytes pinned after spaces take the font of the text, text read back unchanged; lines and pages may move with the narrower space`, { timeout: 1_800_000 }, async (ctx) => {
    const { spaceDigests, textDigests, count } = await generated();
    expect(count.spaced).toBeGreaterThan(500);
    expect(spaceDigests).toEqual(PINNED_SPACE);
    // The text of each of these documents, read through the tag tree, is what 0.9.0 gave, but for a space where a newline
    // ends a line.
    if (textDigests === null) return ctx.skip();
    expect(textDigests).toEqual(PINNED_SPACE_TEXT);
  });
});
