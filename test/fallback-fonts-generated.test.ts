// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated paragraphs and headings with characters only a fallback font has, in narrow columns and table
// cells, rendered with DejaVu Sans Mono as the fallback of Inter. Each document is read back through the tag
// tree and compared with its source text, and every drawn piece is checked against the font files read
// here with fontkit, apart from the code that picks the faces: a piece's face has each of its characters,
// nothing the run's own Inter face has is drawn from the fallback, and the pieces joined are the source.
// Inter lacks U+2610, U+2611, U+2660, U+266A and U+2714, which DejaVu Sans Mono has; neither has
// U+4E2D, U+05D0 or U+1F600; Inter has U+20DD, DejaVu Sans Mono does not.

import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { heading, pageNumber, paragraph, render, table, text } from '../src/index.ts';
import type { DocumentNode, FontInput } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { structureText } from './support/struct.ts';

const inter = basicFixture().fonts;
const MONO = 'DejaVu Sans Mono';
const mono: FontInput = { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') };
const fonts = [...inter, mono];
const MONO_KEY = `${MONO}-400-normal`;
const OPTIONS = { fonts, fallbackFonts: [MONO], limits: { maxPages: 2000 } };

const DOCUMENTS = 40;
const PER_DOCUMENT = 50;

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

/** The glyph oracle: the font files read directly, one per face key. */
const ORACLE = new Map<string, Font>(
  [
    ['Inter-400-normal', 'Inter-Regular.ttf'],
    ['Inter-400-italic', 'Inter-Italic.ttf'],
    ['Inter-600-normal', 'Inter-SemiBold.ttf'],
    ['Inter-700-normal', 'Inter-Bold.ttf'],
    [MONO_KEY, 'DejaVuSansMono.ttf'],
  ].map(([key, file]) => [key!, fontkit.create(loadFont(file!) as Buffer) as Font]),
);
const has = (key: string, codePoint: number): boolean => {
  const font = ORACLE.get(key);
  if (!font) throw new Error(`no oracle font for ${key}`);
  return font.glyphForCodePoint(codePoint).id !== 0;
};

const WORDS: Record<string, string[]> = {
  de: ['Betriebskostenabrechnung', 'für', 'das', 'Wohnungseigentümerinnen', 'und', 'Nachzahlungen', 'sind', 'zu', 'überweisen', 'Hausverwaltungs-Software', 'Übergabeprotokoll', 'Straße', 'a', 'Mängelbeseitigung;', 'Zählerstand:'],
  en: ['The', 'statement', 'of', 'service', 'charges', 'is', 'attached', 'a', 'well-known', 'responsibility', 'maintenance', 'representative,', 'acknowledgement', 'to'],
  tr: ['Kira', 'sözleşmesi', 've', 'işletme', 'giderleri', 'değerlendirilmiştir', 'bir', 'ödeme', 'yükümlülüğü', 'İstanbul', 'ığdır', 'şu'],
  bs: ['Obračun', 'troškova', 'za', 'održavanje', 'zgrade', 'i', 'odgovornosti', 'vlasnika', 'stanova', 'čišćenje', 'đak', 'što', 'u'],
};
const LANGS = Object.keys(WORDS);
const SOFT = '­';
const NBSP = ' ';
const ZWSP = '​';
/**
 * Characters only the fallback font has. Not U+0627, which DejaVu Sans Mono has too: right-to-left text is
 * not supported (README), and a piece with an Arabic letter is shaped right to left, symbols next to it
 * included.
 */
const FALLBACK = ['☐', '☑', '♠', '♪', '✔'];
/** Characters both fonts have, outside the basic Latin letters. */
const BOTH = ['→', '✓'];
/** Marks: both fonts have U+0301 and U+0308; only Inter has U+20DD. */
const MARKS = ['́', '̈', '⃝'];
/** Characters no font has. */
const NOWHERE = ['中', 'א', '\u{1f600}'];
/** Not drawn: no glyph is looked for. */
const INVISIBLE = /[­​-‍⁠]/u;
const MARK = /\p{M}/u;
const FALLBACK_CHAR = new RegExp(`[${FALLBACK.join('')}]`, 'u');

type Part = string | ReturnType<typeof text> | ReturnType<typeof pageNumber>;
interface Made {
  block: ReturnType<typeof paragraph> | ReturnType<typeof heading>;
  /** The source text, a page number as `#`. */
  source: string;
  /** For each UTF-16 unit of `source`, the key of the face of its inline run. */
  keys: string[];
  /** The inline parts with the face key of each. */
  parts: { part: Part; key: string }[];
}

/** One paragraph or heading, fallback characters in and around its words, in runs of several styles. */
function make(next: () => number): Made {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const fallbackRun = (): string => Array.from({ length: next() < 0.6 ? 1 : 2 + Math.floor(next() * 3) }, () => pick(FALLBACK)).join('');
  const lang = pick(LANGS);
  const level = next() < 0.1 ? (next() < 0.5 ? 1 : 2) : 0;
  const blockWeight = level === 1 ? 700 : level === 2 ? 600 : 400;
  const count = next() < 0.05 ? 0 : 1 + Math.floor(next() * (next() < 0.2 ? 60 : 14));
  const parts: { part: Part; key: string }[] = [];
  let source = '';
  const keys: string[] = [];
  let current = '';
  const flush = (): void => {
    if (current === '') return;
    const r = next();
    // Inter has no semibold or bold italic here, so a run is italic only at weight 400.
    const [style, key] =
      r < 0.6
        ? [undefined, `Inter-${blockWeight}-normal`]
        : r < 0.72
          ? [{ weight: 700 as const }, 'Inter-700-normal']
          : r < 0.84
            ? [{ weight: 600 as const }, 'Inter-600-normal']
            : [{ weight: 400 as const, italic: true }, 'Inter-400-italic'];
    parts.push({ part: style ? text(current, style) : current, key });
    for (let i = 0; i < current.length; i += 1) keys.push(key);
    source += current;
    current = '';
  };
  /** Inserts `value` at a code-point boundary of `word` chosen by `where`. */
  const insertAt = (word: string, at: number, value: string): string => {
    const units = [...word];
    return [...units.slice(0, at), value, ...units.slice(at)].join('');
  };
  for (let i = 0; i < count; i += 1) {
    let word = pick(WORDS[lang]!);
    // A typed soft hyphen or a zero-width space inside a longer word.
    if (word.length > 8 && next() < 0.2) {
      const at = 3 + Math.floor(next() * (word.length - 6));
      word = word.slice(0, at) + (next() < 0.7 ? SOFT : ZWSP) + word.slice(at);
    }
    // Fallback characters as a word of their own, at the start or end of a word or inside it.
    const r = next();
    if (r < 0.12) word = fallbackRun();
    else if (r < 0.15) word = pick(BOTH);
    else if (r < 0.23) word = fallbackRun() + word;
    else if (r < 0.31) word += fallbackRun();
    else if (r < 0.43) word = insertAt(word, 1 + Math.floor(next() * Math.max(1, [...word].length - 1)), fallbackRun());
    // A soft hyphen or a zero-width space right before or after a fallback character.
    if (FALLBACK_CHAR.test(word) && next() < 0.35) {
      const points = [...word];
      const at = points.findIndex((ch) => FALLBACK_CHAR.test(ch));
      const after = next() < 0.5;
      word = insertAt(word, after ? at + 1 : at, next() < 0.7 ? SOFT : ZWSP);
      // Sometimes also before the last one, so a word may break between fallback characters.
      const last = [...word].findLastIndex((ch) => FALLBACK_CHAR.test(ch));
      if (next() < 0.3) word = insertAt(word, last, SOFT);
      // Never two invisible characters in a row: a line broken after two soft hyphens that follow a space
      // draws a hyphen after the word before the space and loses the space, with or without fallback
      // fonts (`ab`, a space, two soft hyphens, `cd` at 15 pt), which is not what this test is about.
      word = word.replace(/([­​])[­​]+/gu, '$1');
    }
    // A combining mark after a fallback character or after a letter.
    if (next() < 0.15) {
      const points = [...word];
      const fallbackAt = points.findIndex((ch) => FALLBACK_CHAR.test(ch));
      // Not after a dotless i: Inter draws it and U+0308 with the glyph of `ï`, and a glyph reads back as
      // the text of its first use in the document, with or without fallback fonts (`ı` U+0308 in one
      // paragraph and `i` U+0308 in the next both read `ı` U+0308), which is not what this test is about.
      const letters = points.flatMap((ch, index) => (/\p{L}/u.test(ch) && ch !== 'ı' && !FALLBACK_CHAR.test(ch) ? [index] : []));
      const base = fallbackAt !== -1 && (letters.length === 0 || next() < 0.6) ? fallbackAt : letters.length > 0 ? pick(letters) : -1;
      if (base !== -1) word = insertAt(word, base + 1, pick(MARKS));
    }
    if (next() < 0.04) {
      flush();
      parts.push({ part: pageNumber(), key: `Inter-${blockWeight}-normal` });
      source += '#';
      keys.push(`Inter-${blockWeight}-normal`);
    } else {
      current += word;
    }
    if (i === count - 1) break;
    const between = next();
    // Between words: a space, several spaces, a no-break space, a newline (also after spaces) or a new run.
    current += between < 0.7 ? ' ' : between < 0.8 ? '   ' : between < 0.86 ? NBSP : between < 0.9 ? '\n' : between < 0.93 ? ' \n' : ' ';
    if (next() < 0.2) flush();
  }
  if (next() < 0.1) current += ' ';
  flush();
  const style = {
    lang,
    hyphenate: next() < 0.6,
    align: pick(['left', 'left', 'right', 'center'] as const),
    ...(next() < 0.2 ? { size: 6 + Math.floor(next() * 12) } : {}),
  };
  const content = parts.map(({ part }) => part);
  const block = level > 0 ? heading(level as 1 | 2, content, style) : paragraph(content, style);
  return { block, source, keys, parts };
}

/**
 * Both sides the same way: nothing invisible, no hard line break, one space for several, and composed (NFC):
 * Inter draws a letter and a mark after it as one glyph where it has one (`i` and U+0308 as `ï`), which a
 * reader gets as the composed character.
 */
const normalise = (value: string): string =>
  value
    .normalize('NFC')
    .replace(/[­​]/g, '')
    .replace(/ *\n/g, '')
    .replace(/ +/g, ' ')
    // Page numbers that follow each other are digits in a row.
    .replace(/#+/g, '#')
    .trim();

/** The document of a seed: every third holds its blocks in table cells, most of those with rows that may be split. */
function documentFor(seed: number): { document: DocumentNode; made: Made[] } {
  const next = random(seed);
  const made = Array.from({ length: PER_DOCUMENT }, () => make(next));
  const inTable = seed % 3 === 0;
  const splitRows = !(seed % 9 === 0);
  // A cell must hold its widest character, so a table is not made as narrow as a column of text can be.
  const bodyWidth = inTable ? 120 + Math.floor(next() * 200) : seed % 5 === 0 ? 30 + Math.floor(next() * 40) : 50 + Math.floor(next() * 250);
  const blocks = made.map((one) => one.block);
  const content = inTable
    ? [table({
        columns: [{ fr: 1 }, { fr: 2 }],
        rows: Array.from({ length: PER_DOCUMENT / 2 }, (_, row) => [blocks[2 * row]!, blocks[2 * row + 1]!]),
        splitRows,
      })]
    : blocks;
  const document: DocumentNode = {
    meta: { title: 'Erzeugte Absätze mit Ersatzschrift', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
    // A row that may not be split must fit on one page.
    page: { width: bodyWidth * (inTable ? 2 : 1) + 80, height: inTable && !splitRows ? 6000 : 500, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 9, lineHeight: 12, spaceAfter: 3 },
    content,
  };
  return { document, made };
}

/** Counts of what the generated set holds, so that it is not empty of what it is for. */
interface Counts {
  blocks: number;
  withFallback: number;
  softNextToFallback: number;
  breaksNextToFallback: number;
  hyphenBreaksNextToFallback: number;
  fallbackItems: number;
}

/** The last drawn character of a text, marks and invisible characters left out. */
const lastBase = (value: string): string => [...value].filter((ch) => !MARK.test(ch) && !INVISIBLE.test(ch)).at(-1) ?? '';
const firstBase = (value: string): string => [...value].find((ch) => !MARK.test(ch) && !INVISIBLE.test(ch) && ch !== ' ') ?? '';

/**
 * The face oracle for one laid-out document. Lays it out as `render` does, takes the text items of each
 * paragraph and heading, and walks them along the source text: within a line the pieces follow each other
 * exactly; at a line break only spaces, newlines and invisible characters may be left out, and a hyphen
 * added at the break is taken off first. So the pieces joined are the source text, apart from what a line
 * break consumes. Each code point is then checked against the font files.
 */
function checkFaces(seed: number, document: DocumentNode, made: Made[], counts: Counts): void {
  const doc = validateDocument(document);
  const book = new FontBook(fonts, { fallbackFonts: [MONO] });
  const laid = paginate(doc, createLayoutContext(doc, book));
  const byTag = new Map<number, { item: Extract<Item, { kind: 'text' }>; page: number }[]>();
  laid.pages.forEach((page, index) => {
    for (const item of page.items) {
      if (item.kind !== 'text' || !('tag' in item)) continue;
      const list = byTag.get(item.tag) ?? [];
      list.push({ item, page: index });
      byTag.set(item.tag, list);
    }
  });
  const tags = laid.tags.filter((tag) => /^(P|H1|H2)$/.test(tag.type));
  const visible = made.filter((one) => normalise(one.source) !== '');
  expect(tags.length, `seed ${seed}: one element per block with visible text`).toBe(visible.length);
  // What a line break may consume: spaces and newlines.
  const skip = /[ \n]/;
  visible.forEach((one, index) => {
    const at = `seed ${seed}, block ${index}: ${JSON.stringify(one.source)}`;
    const items = byTag.get(tags[index]!.id) ?? [];
    // Items hold the text as it is drawn: without invisible characters.
    const indices = Array.from({ length: one.source.length }, (_, i) => i).filter((i) => !INVISIBLE.test(one.source[i]!));
    const source = indices.map((i) => one.source[i]).join('');
    const keys = indices.map((i) => one.keys[i]!);
    let p = 0;
    let previous: { item: Extract<Item, { kind: 'text' }>; page: number } | undefined;
    for (const entry of items) {
      const { item, page } = entry;
      const lineBreak = previous === undefined || previous.page !== page || previous.item.baseline !== item.baseline;
      if (previous && lineBreak) {
        const before = previous.item.end === 'hyphen' ? previous.item.text.slice(0, -1) : previous.item.text;
        if (!previous.item.token && !item.token && (FALLBACK_CHAR.test(lastBase(before)) || FALLBACK_CHAR.test(firstBase(item.text)))) {
          counts.breaksNextToFallback += 1;
          if (previous.item.end === 'hyphen') counts.hyphenBreaksNextToFallback += 1;
        }
      }
      previous = entry;
      if (item.token) {
        if (lineBreak) while (p < source.length && source[p] !== '#' && skip.test(source[p]!)) p += 1;
        expect(source[p], `${at}: a page number where the source has one`).toBe('#');
        p += 1;
        continue;
      }
      const added = item.end === 'hyphen';
      if (added) expect(item.text.endsWith('-'), `${at}: a line ending with an added hyphen ends with '-'`).toBe(true);
      const drawn = added ? item.text.slice(0, -1) : item.text;
      if (lineBreak) while (p < source.length && !source.startsWith(drawn, p) && skip.test(source[p]!)) p += 1;
      expect(source.slice(p, p + drawn.length), `${at}: the piece ${JSON.stringify(item.text)} in ${item.face.key} at ${p}`).toBe(drawn);
      const runKey = keys[p]!;
      // A piece is in the face of its run or in the fallback face, never in another face.
      expect([runKey, MONO_KEY], `${at}: the face of ${JSON.stringify(item.text)}`).toContain(item.face.key);
      if (item.face.key === MONO_KEY) counts.fallbackItems += 1;
      const points = [...item.text];
      points.forEach((ch, i) => {
        const codePoint = ch.codePointAt(0)!;
        if (INVISIBLE.test(ch)) return;
        const where = `${at}: U+${codePoint.toString(16).toUpperCase().padStart(4, '0')} in ${JSON.stringify(item.text)}`;
        // (a) The face of the piece has every character drawn in it.
        expect(has(item.face.key, codePoint), `${where}: ${item.face.key} has it`).toBe(true);
        // (b) Nothing the run's own face has comes from the fallback, apart from marks and spaces (which
        // follow the character before them) and a hyphen added at the line break.
        const follows = MARK.test(ch) || ch === ' ' || ch === NBSP;
        if (item.face.key === MONO_KEY && !follows && !(added && i === points.length - 1)) {
          expect(has(runKey, codePoint), `${where}: drawn from the fallback though ${runKey} has it`).toBe(false);
        }
      });
      p += drawn.length;
    }
    expect(source.slice(p).replace(/[ \n]/g, ''), `${at}: left over`).toBe('');
    expect(source.slice(p).replace(/[ \n]/g, ''), `${at}: left over`).toBe('');
  });
}

describe('fallback fonts, generated paragraphs', () => {
  it(`draws ${DOCUMENTS * PER_DOCUMENT} paragraphs in the right faces and reads them as their source text`, async ({ skip }) => {
    const counts: Counts = { blocks: 0, withFallback: 0, softNextToFallback: 0, breaksNextToFallback: 0, hyphenBreaksNextToFallback: 0, fallbackItems: 0 };
    let spans = 0;
    let poppler = true;
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const { document, made } = documentFor(seed);
      counts.blocks += made.length;
      counts.withFallback += made.filter((one) => FALLBACK_CHAR.test(one.source)).length;
      const softNext = new RegExp(`[${FALLBACK.join('')}]\\p{M}*­|­[${FALLBACK.join('')}]`, 'u');
      counts.softNextToFallback += made.filter((one) => softNext.test(one.source)).length;
      checkFaces(seed, document, made, counts);

      const { pdf } = await render(document, OPTIONS);
      const structure = await structureText(pdf);
      if (!structure) {
        poppler = false;
        continue;
      }
      // A paragraph without visible text has no element.
      const expected = made.map((one) => normalise(one.source)).filter((value) => value !== '');
      const got = structure.blocks.map((block) => normalise(block.text.replace(/\d+/g, '#')));
      expect(got, `seed ${seed}`).toEqual(expected);
      for (const span of structure.spans) {
        expect(span.actual.endsWith(SOFT), `seed ${seed}`).toBe(true);
        expect(span.glyphs.normalize('NFC'), `seed ${seed}`).toBe(`${span.actual.slice(0, -1)}-`.normalize('NFC'));
      }
      spans += structure.spans.length;
    }
    console.info(`fallback fonts, generated: ${JSON.stringify(counts)}, ${spans} spans`);
    // The set is not empty of what it is for.
    expect(counts.withFallback).toBeGreaterThan(counts.blocks * 0.5);
    expect(counts.softNextToFallback).toBeGreaterThan(100);
    expect(counts.breaksNextToFallback).toBeGreaterThan(500);
    expect(counts.hyphenBreaksNextToFallback).toBeGreaterThan(20);
    if (!poppler) skip('poppler is not installed');
    expect(spans).toBeGreaterThan(500);
  }, 300_000);

  it('renders the same bytes twice', async () => {
    for (const seed of [1, 3]) {
      const { document } = documentFor(seed);
      const a = await render(document, OPTIONS);
      const b = await render(documentFor(seed).document, OPTIONS);
      expect(b.sha256, `seed ${seed}`).toBe(a.sha256);
    }
  }, 60_000);

  // veraPDF runs in a container and takes a while: three documents, a column of text, rows that may be
  // split and rows that may not.
  for (const seed of [1, 3, 9]) {
    it(`writes document ${seed} as valid PDF/A`, async () => {
      const { pdf } = await render(documentFor(seed).document, OPTIONS);
      await checkPdf(pdf);
    }, 120_000);
  }
});

describe('fallback fonts, a character no font has', () => {
  it('is refused, naming the face of its own run', async () => {
    const next = random(7_001);
    let refused = 0;
    for (let i = 0; i < 120; i += 1) {
      const made = make(next);
      const texts = made.parts.flatMap((entry, index) => (typeof entry.part === 'string' || 'text' in entry.part ? [index] : []));
      if (texts.length === 0) continue;
      const index = texts[Math.floor(next() * texts.length)]!;
      const entry = made.parts[index]!;
      const value = typeof entry.part === 'string' ? entry.part : (entry.part as { text: string }).text;
      const points = [...value];
      const at = Math.floor(next() * (points.length + 1));
      const nowhere = NOWHERE[Math.floor(next() * NOWHERE.length)]!;
      const changed = [...points.slice(0, at), nowhere, ...points.slice(at)].join('');
      const content = made.parts.map(({ part }, j) => (j !== index ? part : typeof part === 'string' ? changed : { ...part, text: changed }));
      const block = { ...made.block, content };
      const document: DocumentNode = {
        meta: { title: 'Fehlendes Zeichen', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
        page: { width: 400, height: 500, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
        style: { font: 'Inter', size: 9, lineHeight: 12 },
        content: [block as typeof made.block],
      };
      const hex = `U+${nowhere.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
      const where = `case ${i}: ${JSON.stringify(changed)} in ${entry.key}`;
      try {
        await render(document, OPTIONS);
        throw new Error(`${where}: rendered`);
      } catch (error) {
        expect(error, where).toBeInstanceOf(RenderError);
        expect((error as RenderError).code, where).toBe('MISSING_GLYPH');
        expect((error as RenderError).details, where).toEqual({ char: hex, font: entry.key });
      }
      refused += 1;
    }
    expect(refused).toBeGreaterThan(90);
  }, 60_000);
});
