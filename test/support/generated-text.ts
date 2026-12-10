// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated paragraphs and headings with characters only a fallback font has, for the generated tests:
// words of four languages, symbols only DejaVu Sans Mono has, marks, soft hyphens, zero-width spaces,
// no-break spaces, newlines and page numbers, in runs of several styles.
// Inter lacks U+2610, U+2611, U+2660, U+266A and U+2714, which DejaVu Sans Mono has; neither has
// U+4E2D, U+05D0 or U+1F600; Inter has U+20DD, DejaVu Sans Mono does not.

import { heading, pageNumber, paragraph, text } from '../../src/index.ts';

/** A small deterministic generator (mulberry32). */
export const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const WORDS: Record<string, string[]> = {
  de: ['Betriebskostenabrechnung', 'für', 'das', 'Wohnungseigentümerinnen', 'und', 'Nachzahlungen', 'sind', 'zu', 'überweisen', 'Hausverwaltungs-Software', 'Übergabeprotokoll', 'Straße', 'a', 'Mängelbeseitigung;', 'Zählerstand:'],
  en: ['The', 'statement', 'of', 'service', 'charges', 'is', 'attached', 'a', 'well-known', 'responsibility', 'maintenance', 'representative,', 'acknowledgement', 'to'],
  tr: ['Kira', 'sözleşmesi', 've', 'işletme', 'giderleri', 'değerlendirilmiştir', 'bir', 'ödeme', 'yükümlülüğü', 'İstanbul', 'ığdır', 'şu'],
  bs: ['Obračun', 'troškova', 'za', 'održavanje', 'zgrade', 'i', 'odgovornosti', 'vlasnika', 'stanova', 'čišćenje', 'đak', 'što', 'u'],
};
export const LANGS = Object.keys(WORDS);
export const SOFT = '­';
export const NBSP = ' ';
export const ZWSP = '​';
/**
 * Characters only the fallback font has. Not U+0627, which DejaVu Sans Mono has too: right-to-left text is
 * not supported (README), and a piece with an Arabic letter is shaped right to left, symbols next to it
 * included.
 */
export const FALLBACK = ['☐', '☑', '♠', '♪', '✔'];
/** Characters both fonts have, outside the basic Latin letters. */
export const BOTH = ['→', '✓'];
/** Marks: both fonts have U+0301 and U+0308; only Inter has U+20DD. */
export const MARKS = ['́', '̈', '⃝'];
/** Characters no font has. */
export const NOWHERE = ['中', 'א', '\u{1f600}'];
/** Not drawn: no glyph is looked for. */
export const INVISIBLE = /[­​-‍⁠]/u;
export const MARK = /\p{M}/u;
export const FALLBACK_CHAR = new RegExp(`[${FALLBACK.join('')}]`, 'u');

export type Part = string | ReturnType<typeof text> | ReturnType<typeof pageNumber>;
export interface Made {
  block: ReturnType<typeof paragraph> | ReturnType<typeof heading>;
  /** The source text, a page number as `#`. */
  source: string;
  /** For each UTF-16 unit of `source`, the key of the face of its inline run. */
  keys: string[];
  /** The inline parts with the face key of each. */
  parts: { part: Part; key: string }[];
}

/** One paragraph or heading, fallback characters in and around its words, in runs of several styles. */
export function make(next: () => number): Made {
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
