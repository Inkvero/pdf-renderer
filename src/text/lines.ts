// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { LineBreaker } from 'linebreak';
import type { Face, FontBook } from '../fonts.ts';
import { hyphenationPoints } from '../hyphenate.ts';
import type { Size } from '../tree.ts';

/** A piece of text in one style. */
export interface Run {
  text: string;
  face: Face;
  size: number;
  color: string;
  features: string[];
  lang: string;
  /** Replaced by the page number or page count later; laid out as `'000'`. */
  token?: 'pageNumber' | 'pageCount';
}

/** One laid-out line. `text` of each run is drawn verbatim and is exactly `width` wide. */
export interface Line {
  /** `x` is the offset from the line's left edge, alignment applied. */
  runs: (Run & { x: number; width: number })[];
  /** Width of the content, trailing spaces excluded. */
  width: number;
  ascent: number;
  descent: number;
  /** `lineHeight` resolved against the largest font size on the line. */
  height: number;
}

export interface BreakOptions {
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
}

/** First-fit line breaking of styled runs into lines no wider than `maxWidth` where at all possible. */
export function breakLines(runs: Run[], maxWidth: number, opts: BreakOptions): Line[] {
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

  /** Index of the first span that ends after `pos`: spans are in order and do not overlap. */
  const spanAfter = (pos: number): number => {
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (spans[mid]!.end <= pos) low = mid + 1;
      else high = mid;
    }
    return low;
  };

  const insideToken = (pos: number): boolean => {
    const span = spans[spanAfter(pos)];
    return span !== undefined && span.run.token !== undefined && span.start < pos;
  };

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
    const texts: { run: Run; text: string }[] = [];
    for (let i = spanAfter(start); i < spans.length && spans[i]!.start < stop; i += 1) {
      const span = spans[i]!;
      const from = Math.max(start, span.start);
      const to = Math.min(stop, span.end);
      if (from >= to) continue;
      const text = book.visibleText(all.slice(from, to));
      if (text !== '') texts.push({ run: span.run, text });
    }
    const last = texts[texts.length - 1];
    if (hyphen && last) last.text += '-';
    let width = 0;
    const pieces = texts.map(({ run, text }) => {
      const w = book.measure(run.face, text, run.size, run.features);
      width += w;
      return { run, text, width: w };
    });
    return { pieces, width };
  };

  // Without a limit every line fits whatever its width, as long as no width can be NaN: nothing is measured.
  const unlimited = maxWidth === Infinity && spans.every((span) => book.measuresFinite(span.run.face));
  const fits = (start: number, end: number, hyphen: boolean): boolean =>
    unlimited || place(start, end, hyphen).width <= maxWidth;

  const charLength = (pos: number): number => ((all.codePointAt(pos) as number) > 0xffff ? 2 : 1);

  const canCutAt = (pos: number): boolean =>
    !insideToken(pos) && !GLUE.has(all[pos - 1]!) && !GLUE.has(all[pos]!);

  /** Best hyphenation point of the word in [segStart, segEnd) that still fits after `start`, or -1. */
  const hyphenateWord = (start: number, segStart: number, segEnd: number): number => {
    const word = all.slice(segStart, contentEnd(segStart, segEnd));
    const span = spans[spanAfter(segStart)]!;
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
  const placed = pieces.map(({ run, text, width: w }) => {
    const out = { ...run, text, x, width: w };
    x += w;
    return out;
  });
  return { runs: placed, width, ascent, descent, height };
};
