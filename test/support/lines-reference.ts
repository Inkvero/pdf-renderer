// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The previous line breaking of `src/text/lines.ts`: first fit by measuring every longer start of a line,
// kept unchanged apart from measuring every string with fontkit directly, and from shaping a piece without a script
// of its own with the script of the text around it (found here by a plain scan, apart from the library's). Test-only:
// the differential test in `test/speed.test.ts` compares `breakLines` with it.

import { LineBreaker } from 'linebreak';
import type { Font } from 'fontkit';
import type { Face, FontBook } from '../../src/fonts.ts';
import { hyphenationPoints } from '../../src/hyphenate.ts';
import type { Line, Run } from '../../src/text/lines.ts';
import type { NeutralScript } from '../../src/text/neutral-script.ts';
import type { Size } from '../../src/tree.ts';
import { EPSILON } from '../../src/units.ts';

/** `FontBook.measure` as it was: every call shapes the visible text with fontkit, nothing remembered. */
export const measureDirect = (book: FontBook, face: Face, text: string, size: number, features: string[] = [], script?: string): number => {
  const visible = book.visibleText(text);
  if (visible === '') return 0;
  const font = face._font as Font;
  const run = script ? font.layout(visible, features.length > 0 ? features : undefined, script) : font.layout(visible, features.length > 0 ? features : undefined);
  let units = 0;
  for (const position of run.positions) units += position.xAdvance;
  return (units / font.unitsPerEm) * size;
};

interface BreakOptions {
  align: 'left' | 'right' | 'center';
  lineHeight: Size;
  hyphenate: boolean;
  book: FontBook;
  /** Metrics for a line with no runs. */
  fallback: { face: Face; size: number };
  /** Called for every break opportunity tried and every line made; may throw to stop. */
  checkpoint?: () => void;
}

/** What a token run is measured and drawn as until the real number is known. */
const TOKEN_TEXT = '000';
const SOFT_HYPHEN = '­';
/** No-break space and narrow no-break space: never a break next to them. */
const GLUE = new Set([' ', ' ']);

interface Span {
  run: Run;
  /** UTF-16 offsets into the concatenated text. */
  start: number;
  end: number;
}

interface Piece {
  run: Run;
  text: string;
  width: number;
  script?: NeutralScript;
}

/** A character of a script other than Common, Inherited and Unknown. */
const SCRIPTED = /[^\p{Script=Common}\p{Script=Inherited}\p{Script=Unknown}]/u;
/** The script tags of Latin, Greek and Cyrillic characters. */
const TAGS: [RegExp, NeutralScript][] = [
  [/\p{Script=Latin}/u, 'latn'],
  [/\p{Script=Greek}/u, 'grek'],
  [/\p{Script=Cyrillic}/u, 'cyrl'],
];
const tagOf = (ch: string): NeutralScript | undefined => TAGS.find(([pattern]) => pattern.test(ch))?.[1];
/** The script of a language, by its primary subtag. */
const LANGUAGE_TAGS: Record<string, NeutralScript> = { el: 'grek', ru: 'cyrl', uk: 'cyrl', be: 'cyrl', bg: 'cyrl', mk: 'cyrl' };

/**
 * The script for a piece without one at [from, to) of `all`: the nearest Latin, Greek or Cyrillic character before,
 * else after, else that of `lang`, else latn. Scans from the piece outwards each time.
 */
export const scriptAround = (all: string, from: number, to: number, lang: string): NeutralScript => {
  // A low surrogate is read with its high one, one code unit before.
  const tagAt = (i: number): NeutralScript | undefined => {
    const codePoint = all.codePointAt(i) as number;
    return codePoint >= 0xdc00 && codePoint <= 0xdfff ? undefined : tagOf(String.fromCodePoint(codePoint));
  };
  for (let i = from - 1; i >= 0; i -= 1) {
    const tag = tagAt(i);
    if (tag) return tag;
  }
  for (let i = to; i < all.length; i += 1) {
    const tag = tagAt(i);
    if (tag) return tag;
  }
  return LANGUAGE_TAGS[lang.split('-')[0]!.toLowerCase()] ?? 'latn';
};
/** Whether a text has no character of a script of its own. */
export const withoutScript = (text: string): boolean => !SCRIPTED.test(text);

/** First-fit line breaking of styled runs into lines no wider than `maxWidth` where at all possible. */
export function referenceBreakLines(runs: Run[], maxWidth: number, opts: BreakOptions): Line[] {
  const { book } = opts;
  const checkpoint = opts.checkpoint ?? ((): void => {});

  // The text of all runs in one string, so break opportunities ignore run boundaries.
  let all = '';
  const spans: Span[] = [];
  for (const run of runs) {
    const text = run.token ? TOKEN_TEXT : book.cleanText(run.text);
    if (text === '') continue;
    spans.push({ run, start: all.length, end: all.length + text.length });
    all += text;
  }

  const insideToken = (pos: number): boolean =>
    spans.some((s) => s.run.token !== undefined && s.start < pos && pos < s.end);

  const breaks: { position: number; required: boolean }[] = [];
  const breaker = new LineBreaker(all);
  for (let b = breaker.nextBreak(); b; b = breaker.nextBreak()) {
    checkpoint();
    if (!insideToken(b.position)) breaks.push({ position: b.position, required: b.required });
  }

  /** End of the content in [start, end): trailing spaces, newlines and invisible characters removed. */
  const contentEnd = (start: number, end: number): number => {
    let stop = end;
    while (stop > start) {
      const ch = all[stop - 1]!;
      if (ch !== ' ' && ch !== '\n' && book.visibleText(ch) !== '') break;
      stop -= 1;
    }
    return stop;
  };

  /** The runs of a line covering [start, end), with a hyphen appended when `hyphen` is set. */
  const place = (start: number, end: number, hyphen: boolean): { pieces: Piece[]; width: number } => {
    const stop = contentEnd(start, end);
    const texts: { run: Run; text: string; from: number; to: number }[] = [];
    for (const span of spans) {
      const from = Math.max(start, span.start);
      const to = Math.min(stop, span.end);
      if (from >= to) continue;
      const text = book.visibleText(all.slice(from, to));
      if (text !== '') texts.push({ run: span.run, text, from, to });
    }
    const last = texts[texts.length - 1];
    if (hyphen && last) last.text += '-';
    let width = 0;
    const pieces = texts.map(({ run, text, from, to }): Piece => {
      const script = withoutScript(text) ? scriptAround(all, from, to, run.lang) : undefined;
      const w = measureDirect(book, run.face, text, run.size, run.features, script);
      width += w;
      return script ? { run, text, width: w, script } : { run, text, width: w };
    });
    return { pieces, width };
  };

  const fits = (start: number, end: number, hyphen: boolean): boolean =>
    place(start, end, hyphen).width <= maxWidth + EPSILON;

  const charLength = (pos: number): number => ((all.codePointAt(pos) as number) > 0xffff ? 2 : 1);

  const canCutAt = (pos: number): boolean =>
    !insideToken(pos) && !GLUE.has(all[pos - 1]!) && !GLUE.has(all[pos]!);

  /** Best hyphenation point of the word in [segStart, segEnd) that still fits after `start`, or -1. */
  const hyphenateWord = (start: number, segStart: number, segEnd: number): number => {
    const word = all.slice(segStart, contentEnd(segStart, segEnd));
    const span = spans.find((s) => s.start <= segStart && segStart < s.end)!;
    const points = hyphenationPoints(word, span.run.lang);
    for (let i = points.length - 1; i >= 0; i -= 1) {
      const cut = segStart + points[i]!;
      if (!insideToken(cut) && fits(start, cut, true)) return cut;
    }
    return -1;
  };

  /** Break inside an unbreakable word: as many code points as fit, at least one. No hyphen. */
  const emergencyCut = (start: number, segEnd: number): number => {
    const stop = contentEnd(start, segEnd);
    let first = -1;
    let best = -1;
    for (let cut = start + charLength(start); cut <= stop; cut += charLength(cut)) {
      checkpoint();
      if (cut < stop && !canCutAt(cut)) continue;
      if (contentEnd(start, cut) === start) continue;
      if (first === -1) first = cut;
      if (cut < stop && fits(start, cut, false)) best = cut;
      else break;
    }
    const end = best !== -1 ? best : first;
    // Only spaces or a newline would be left of the word: the line takes them too.
    return end === stop ? segEnd : end;
  };

  const lines: Line[] = [];
  let pos = 0;
  let next = 0;
  while (pos < all.length) {
    checkpoint();
    while (breaks[next]!.position <= pos) next += 1;
    let end = -1;
    let hyphen = false;
    let k = next;
    for (; k < breaks.length; k += 1) {
      checkpoint();
      const { position, required } = breaks[k]!;
      const soft = all[position - 1] === SOFT_HYPHEN;
      if (!fits(pos, position, soft)) break;
      // Leading spaces alone are not a line: extend to the first word.
      if (!required && contentEnd(pos, position) === pos) continue;
      end = position;
      hyphen = soft;
      if (required) break;
    }
    if (k === breaks.length && end === -1) {
      // Nothing but spaces up to the end of the text.
      end = all.length;
    } else if (k < breaks.length && end !== breaks[k]!.position) {
      // The segment ending at breaks[k] does not fit.
      const segStart = end === -1 ? pos : end;
      const segEnd = breaks[k]!.position;
      const cut = opts.hyphenate ? hyphenateWord(pos, segStart, segEnd) : -1;
      if (cut !== -1) {
        end = cut;
        hyphen = true;
      } else if (end === -1) {
        end = emergencyCut(pos, segEnd);
        hyphen = false;
      }
    }
    lines.push(makeLine(place(pos, end, hyphen), maxWidth, opts));
    pos = end;
  }
  if (lines.length === 0 || all.endsWith('\n')) lines.push(makeLine({ pieces: [], width: 0 }, maxWidth, opts));
  return lines;
}

const makeLine = (
  { pieces, width }: { pieces: Piece[]; width: number },
  maxWidth: number,
  opts: BreakOptions,
): Line => {
  const sized = pieces.length > 0 ? pieces.map((p) => p.run) : [opts.fallback];
  let ascent = 0;
  let descent = 0;
  let size = 0;
  for (const { face, size: s } of sized) {
    ascent = Math.max(ascent, face.ascent(s));
    descent = Math.max(descent, face.descent(s));
    size = Math.max(size, s);
  }
  const height = typeof opts.lineHeight === 'number' ? opts.lineHeight : opts.lineHeight.em * size;
  let x =
    opts.align === 'right' ? maxWidth - width : opts.align === 'center' ? (maxWidth - width) / 2 : 0;
  const placed = pieces.map(({ run, text, width: w, script }) => {
    const out = script ? { ...run, text, x, width: w, script } : { ...run, text, x, width: w };
    x += w;
    return out;
  });
  return { runs: placed, width, ascent, descent, height };
};
