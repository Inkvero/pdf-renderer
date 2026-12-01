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
  /**
   * The most the lines may add up to in height: past it, line breaking stops at once with the error that
   * `fail` makes, so a paragraph that cannot be placed is not broken whole first.
   */
  bound?: TextBound;
}

/** A height that the lines of one paragraph cannot pass without the paragraph failing anyway. */
export interface TextBound {
  height: number;
  fail: () => Error;
  /** Set inside an unbreakable block (a table row, box, grid, checkbox or placed block): it sets the bound. */
  contained?: true;
}

/** What a token run is measured and drawn as until the real number is known. */
const TOKEN_TEXT = '000';
const SOFT_HYPHEN = '­';
/**
 * A first segment of a line longer than this many code units is first measured only that far: when that
 * much does not fit, neither does the whole, and a very long word is not shaped whole for every line.
 */
const LONG_SEGMENT = 256;
/**
 * Longer words are not hyphenated but cut where they reach the edge: the hyphenation package takes time
 * quadratic in a word's length, and no language has words this long.
 */
const MAX_HYPHENATED = 1000;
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

/**
 * First-fit line breaking of styled runs into lines no wider than `maxWidth` where at all possible. Every
 * width in the result is measured exactly as the text is drawn; where a line ends is found from estimates
 * and confirmed by exact measurement, which gives first fit whenever a line grows wider with every piece
 * added to it.
 */
export function breakLines(runs: Run[], maxWidth: number, opts: BreakOptions): Line[] {
  return breakLinesTraced(runs, maxWidth, opts).lines;
}

/** How `breakLinesTraced` broke a paragraph, for tests. */
export interface LineTrace {
  lines: Line[];
  /** The text of all runs, cleaned, tokens as their placeholder. */
  text: string;
  /** The break opportunities, as UTF-16 offsets into `text`. */
  breaks: { position: number; required: boolean }[];
  /** Where each line starts and ends in `text`, and whether it ends with a hyphen added. */
  ends: { start: number; end: number; hyphen: boolean }[];
  /** The exact width of the line from `start` to `end`, as `breakLines` measures it. */
  widthOf(start: number, end: number, hyphen: boolean): number;
}

/**
 * `breakLines` with where each line starts and ends, for tests.
 * @internal
 */
export function breakLinesTraced(runs: Run[], maxWidth: number, opts: BreakOptions): LineTrace {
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

  /**
   * The largest of the ascending positions `cuts` for which `fitsAt` holds, or -1 when the first does not
   * fit: a galloping search from the smallest, then a binary search, so a long word costs a number of
   * measurements logarithmic in its length and each measures little more than what fits.
   */
  const largestFitting = (cuts: number[], fitsAt: (cut: number) => boolean): number => {
    let good = -1;
    let bad = cuts.length;
    for (let step = 1; good + step < bad; step *= 2) {
      checkpoint();
      if (fitsAt(cuts[good + step]!)) good += step;
      else {
        bad = good + step;
        break;
      }
    }
    while (bad - good > 1) {
      checkpoint();
      const mid = (good + bad) >>> 1;
      if (fitsAt(cuts[mid]!)) good = mid;
      else bad = mid;
    }
    return good === -1 ? -1 : cuts[good]!;
  };

  /** Best hyphenation point of the word in [segStart, segEnd) that still fits after `start`, or -1. */
  const hyphenateWord = (start: number, segStart: number, segEnd: number): number => {
    const word = all.slice(segStart, contentEnd(segStart, segEnd));
    if (word.length > MAX_HYPHENATED) return -1;
    const span = spans[spanAfter(segStart)]!;
    const cuts = hyphenationPoints(word, span.run.lang)
      .map((point) => segStart + point)
      .filter((cut) => !insideToken(cut));
    return largestFitting(cuts, (cut) => fits(start, cut, true));
  };

  /** Whether a break inside a word may fall at `cut` in (start, stop]: whole code points, not before glue. */
  const cutAllowed = (start: number, cut: number, stop: number): boolean =>
    (cut === stop || canCutAt(cut)) && contentEnd(start, cut) !== start;

  /** The first allowed cut at or after `from` (moved off the middle of a surrogate pair), or -1 up to `stop`. */
  const cutFrom = (start: number, from: number, stop: number): number => {
    let cut = from;
    if (cut > start && charLength(cut - 1) === 2) cut += 1;
    for (; cut <= stop; cut += charLength(cut)) {
      checkpoint();
      if (cutAllowed(start, cut, stop)) return cut;
    }
    return -1;
  };

  /**
   * Break inside an unbreakable word: as many code points as fit, at least one. No hyphen. The cuts tried
   * are found by a galloping and then a binary search over the code units of the word.
   */
  const emergencyCut = (start: number, segEnd: number): number => {
    const stop = contentEnd(start, segEnd);
    const first = cutFrom(start, start + charLength(start), stop);
    let good = -1;
    let bad = stop;
    // Galloping: cuts 1, 2, 4, ... code units on, until one does not fit or the word ends.
    for (let step = 1; ; step *= 2) {
      const cut = cutFrom(start, Math.max(start + step, good + 1), stop);
      if (cut === -1 || cut >= bad) break;
      if (fits(start, cut, false)) good = cut;
      else {
        bad = cut;
        break;
      }
    }
    // Binary search between the last cut that fits and the first that does not (or the end of the word).
    let low = good === -1 ? start : good;
    while (bad - low > 1) {
      let cut = cutFrom(start, low + ((bad - low) >>> 1), stop);
      if (cut === -1 || cut >= bad) cut = cutFrom(start, low + 1, stop);
      if (cut === -1 || cut >= bad) break;
      if (fits(start, cut, false)) {
        good = cut;
        low = cut;
      } else bad = cut;
    }
    const end = good !== -1 ? good : first;
    // Only spaces or a newline would be left of the word: the line takes them too.
    return end === stop ? segEnd : end;
  };

  /** For each break, the index of the first required break at or after it (or the last break). */
  const requiredFrom: number[] = new Array<number>(breaks.length);
  for (let k = breaks.length - 1; k >= 0; k -= 1) {
    requiredFrom[k] = breaks[k]!.required || k === breaks.length - 1 ? k : requiredFrom[k + 1]!;
  }
  const softAt = (k: number): boolean => all[breaks[k]!.position - 1] === SOFT_HYPHEN;
  /** Whether the line from `start` to break `k` fits, measured exactly as it would be drawn. */
  const fitsTo = (start: number, k: number): boolean => {
    checkpoint();
    return fits(start, breaks[k]!.position, softAt(k));
  };
  /** Width of [from, to) as drawn inside a line, trailing spaces included: for estimates only. */
  const rangeWidth = (from: number, to: number): number => {
    let width = 0;
    for (let i = spanAfter(from); i < spans.length && spans[i]!.start < to; i += 1) {
      const span = spans[i]!;
      const text = all.slice(Math.max(from, span.start), Math.min(to, span.end));
      width += book.measure(span.run.face, text, span.run.size, span.run.features);
    }
    return width;
  };

  /**
   * The index of the first break from `next` on whose line from `pos` does not fit, or `limit + 1` when all
   * up to `limit` fit. The widths of the pieces between breaks, each measured once, lead to a candidate
   * without measuring the line; exact measurements of the line then move from there, forwards while the
   * next break still fits and backwards until one fits. This is first fit on exact widths whenever a line
   * grows wider with every piece added.
   */
  const firstOverflow = (pos: number, next: number, limit: number): number => {
    if (unlimited) return limit + 1;
    const head = contentEnd(pos, breaks[next]!.position);
    if (head - pos > LONG_SEGMENT) {
      let probe = pos + LONG_SEGMENT;
      if (charLength(probe - 1) === 2) probe += 1;
      if (!fits(pos, probe, false)) return next;
    }
    // The candidate: the last break whose estimate fits.
    let candidate = next - 1;
    let before = 0;
    let from = pos;
    for (let k = next; k <= limit; k += 1) {
      checkpoint();
      const position = breaks[k]!.position;
      const stop = contentEnd(from, position);
      const estimate = before + place(from, position, softAt(k)).width;
      if (estimate > maxWidth) break;
      candidate = k;
      before += place(from, position, false).width + rangeWidth(stop, position);
      from = position;
    }
    let k = Math.max(candidate, next);
    if (fitsTo(pos, k)) {
      while (k < limit && fitsTo(pos, k + 1)) k += 1;
      return k + 1;
    }
    k -= 1;
    while (k >= next && !fitsTo(pos, k)) k -= 1;
    return k + 1;
  };

  const lines: Line[] = [];
  const ends: LineTrace['ends'] = [];
  /** Height of the lines so far, counted only against `opts.bound`. */
  let height = 0;
  let pos = 0;
  let next = 0;
  while (pos < all.length) {
    checkpoint();
    while (breaks[next]!.position <= pos) next += 1;
    let end = -1;
    let hyphen = false;
    const limit = requiredFrom[next]!;
    const overflow = firstOverflow(pos, next, limit);
    let k: number;
    if (overflow > limit && breaks[limit]!.required) {
      // Everything up to the forced break fits.
      k = limit;
      end = breaks[limit]!.position;
      hyphen = softAt(limit);
    } else {
      k = overflow;
      // The last break that fits, unless only leading spaces lie before it: they are not a line alone.
      for (let j = overflow - 1; j >= next; j -= 1) {
        if (contentEnd(pos, breaks[j]!.position) === pos) continue;
        end = breaks[j]!.position;
        hyphen = softAt(j);
        break;
      }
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
    const line = makeLine(place(pos, end, hyphen), maxWidth, opts);
    lines.push(line);
    ends.push({ start: pos, end, hyphen });
    if (opts.bound) {
      height += line.height;
      if (height > opts.bound.height) throw opts.bound.fail();
    }
    pos = end;
  }
  if (lines.length === 0 || all.endsWith('\n')) lines.push(makeLine({ pieces: [], width: 0 }, maxWidth, opts));
  return { lines, text: all, breaks, ends, widthOf: (start, end, hyphen) => place(start, end, hyphen).width };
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
