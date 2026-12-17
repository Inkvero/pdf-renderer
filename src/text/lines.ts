// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { LineBreaker } from 'linebreak';
import type { Face, FontBook, Shaping } from '../fonts.ts';
import { DIRECTION_CHARACTER, NEVER_DRAWN } from '../fonts.ts';
import { hyphenationPoints } from '../hyphenate.ts';
import type { Size } from '../tree.ts';
import { EPSILON } from '../units.ts';
import { visualOrder } from './bidi.ts';
import { RIGHT_TO_LEFT } from './faces.ts';
import { hasNoScript, NeutralScripts } from './neutral-script.ts';
import type { NeutralScript } from './neutral-script.ts';

/** A piece of text in one style. */
export interface Run {
  text: string;
  face: Face;
  /**
   * @internal The face the run's style names, set only when `face` is a fallback face that supplies its
   * characters. The line's ascent, descent and cap height are taken from it (see `makeLine`, `capOf`); measuring,
   * shaping and drawing use `face`.
   */
  styleFace?: Face;
  size: number;
  color: string;
  features: string[];
  lang: string;
  /**
   * Replaced by the page number or page count later; laid out as its placeholder: `'000'`, or what
   * `BreakOptions.tokenText` gives.
   */
  token?: 'pageNumber' | 'pageCount';
  /** Set on a run in a fallback face without a hyphen: no hyphen is added at a line break after it. */
  noHyphen?: true;
  /**
   * Set on every run of a paragraph with right-to-left text: how it is shaped (see `Shaping`). Its `text` then
   * has its mirrored characters replaced (rule L4); `source` is the text as typed.
   */
  shaping?: Shaping;
  source?: string;
  /**
   * Set on a run of a laid-out line whose text has no character of a script of its own (a date or an amount alone
   * on a line or in a style of its own), outside a paragraph with right-to-left text: the script it is measured
   * and drawn with, that of the text around it (see `NeutralScripts`). There a run's `shaping` carries it.
   */
  script?: NeutralScript;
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
  /**
   * How the line ends when its text is read on, set only on a line with runs: `'space'` when it was broken
   * at a space (which is not part of any run) or ended by a newline with drawn text after it, `'hyphen'` when
   * the last run ends with a hyphen added at the break. Absent after a hyphen of the text itself, inside a word
   * cut at the line width and at the end of the text; absent too at a newline followed by nothing drawn (only
   * newlines, spaces, characters that are never drawn and direction characters) up to the end of the text, and
   * at a newline when the font of the last run has no space, which is drawn in that font.
   */
  end?: LineEnd;
  /**
   * Set on a line of a paragraph with right-to-left text: its text as typed, with a space where it was broken
   * at a space and a soft hyphen where a hyphen was added, for the reader of the tag tree. Its runs are in
   * the order they are shown (rule L2).
   */
  logical?: string;
}

/** See `Line.end`. */
export type LineEnd = 'space' | 'hyphen';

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
  /**
   * Set for the line-distance model between lines: each line counts against `bound` as its cap height (`capOf`),
   * and inside an unbreakable block with `gap` before every line but the first. In the flow a page break drops
   * the gap, so there the gaps are not counted and the bound stays one that the lines cannot pass and still fit.
   * @internal
   */
  between?: { gap: number };
  /**
   * For natural widths, with `maxWidth` Infinity: a line between forced breaks is never cut for its length.
   * One of up to `MAX_LINE` code units is measured whole; a longer one gets no runs and the width of
   * `chunkedWidth`.
   * @internal
   */
  natural?: true;
  /**
   * The placeholder a page token run is laid out as, in place of `'000'`: digits only, given the run and the shaping
   * and script it is measured with (those of the piece it becomes). Set only where the numbers are known.
   * @internal
   */
  tokenText?: (run: Run, shaping: Shaping | undefined, script: NeutralScript | undefined) => string;
}

/** A height that the lines of one paragraph cannot pass without the paragraph failing anyway. */
export interface TextBound {
  height: number;
  fail: () => Error;
  /** Set inside an unbreakable block (a table row, box, grid, checkbox or placed block): it sets the bound. */
  contained?: true;
}

/** What a token run is measured and drawn as until the real number is known, unless `BreakOptions.tokenText` is set. */
const TOKEN_TEXT = '000';
/**
 * A page token in the typed text of a line (`Line.logical`): as long as its placeholder, made of control characters
 * that cleaned text never holds, so that pagination can put in the digits: a mark for the token, then a filler.
 */
const TYPED_MARK = { pageNumber: '\u0001', pageCount: '\u0002' } as const;
const TYPED_FILL = '\u0003';
const typedToken = (token: 'pageNumber' | 'pageCount', length: number): string => TYPED_MARK[token] + TYPED_FILL.repeat(length - 1);
/** Finds each page token in the typed text of a line, whatever the length of its placeholder. */
// oxlint-disable-next-line no-control-regex -- the marks and filler are control characters
export const TYPED_TOKEN: { readonly pageNumber: RegExp; readonly pageCount: RegExp } = { pageNumber: /\u0001\u0003*/g, pageCount: /\u0002\u0003*/g };
const SOFT_HYPHEN = '\u00ad';
const MIDDLE_DOT = '\u00b7';
const SPACE_MIDDLE_DOT = ` ${MIDDLE_DOT}`;
/**
 * A first segment of a line longer than this many code units is first measured only a little past where
 * its code points' own widths pass the line: when that much does not fit, neither does the whole, and a very
 * long word is not shaped whole for every line.
 */
const LONG_SEGMENT = 256;
/**
 * The most code units a line holds. Longer content is broken as if it did not fit, so no line, piece or
 * candidate measured is longer: half of what the font book shapes in one call (`MAX_SHAPED`), leaving room
 * for a hyphen and page numbers. A single line is cut at 2,048 UTF-16 code units even if more would fit,
 * which only matters for font sizes below about half a point.
 */
export const MAX_LINE = 2048;
/** The most code units of each piece whose widths add up to the natural width of a longer line. */
const NATURAL_CHUNK = 256;
/** A combining mark: a piece never ends right before one where that can be avoided. */
const MARK_CHAR = /\p{M}/u;
/**
 * Longer words are not hyphenated but cut where they reach the edge: the hyphenation package takes time
 * quadratic in a word's length, and words this long are not words of any language.
 */
const MAX_HYPHENATED = 100;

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
  /** The shaping of this part of the run's text, when the run has one. */
  shaping?: Shaping;
  /** See `Run.script`. */
  script?: NeutralScript;
}

/**
 * The placeholder of each page token run (undefined for other runs), from `tokenText` with the shaping and script
 * the run is measured with in `breakLinesTraced`: its own shaping, and where that names no script, the script of
 * the text around it (`NeutralScripts`). Digits have no script of their own, so that script does not depend on
 * how many digits the placeholders have, and is found here on the text with every token as `TOKEN_TEXT`.
 */
function tokenPlaceholders(runs: Run[], tokenText: NonNullable<BreakOptions['tokenText']>, book: FontBook, checkpoint: () => void): (string | undefined)[] | undefined {
  if (!runs.some((run) => run.token)) return undefined;
  let text = '';
  const tokens: { index: number; start: number; end: number }[] = [];
  for (const [index, run] of runs.entries()) {
    const piece = run.token ? TOKEN_TEXT : book.cleanText(run.text);
    if (run.token) tokens.push({ index, start: text.length, end: text.length + piece.length });
    text += piece;
  }
  const neutral = new NeutralScripts(text, checkpoint);
  const out: (string | undefined)[] = new Array<string | undefined>(runs.length);
  for (const { index, start, end } of tokens) {
    checkpoint();
    const run = runs[index]!;
    const given = run.shaping;
    const script = given?.script === undefined ? neutral.at(start, end, run.lang) : undefined;
    const shaping = given && script ? { ...given, script } : given;
    out[index] = tokenText(run, shaping, shaping ? undefined : script);
  }
  return out;
}

/**
 * First-fit line breaking of styled runs into lines no wider than `maxWidth` where at all possible. Every
 * width in the result is measured exactly as the text is drawn; where a line ends is found from estimates
 * and confirmed by exact measurement, which gives first fit whenever a line grows wider with every piece
 * added to it. A line fits when it is no wider than `maxWidth` plus `EPSILON`.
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
  const placeholders = opts.tokenText ? tokenPlaceholders(runs, opts.tokenText, book, checkpoint) : undefined;
  const placeholderOf = (index: number): string => placeholders?.[index] ?? TOKEN_TEXT;
  let all = '';
  const spans: Span[] = [];
  for (const [index, run] of runs.entries()) {
    const text = run.token ? placeholderOf(index) : book.cleanText(run.text);
    if (text === '') continue;
    spans.push({ run, start: all.length, end: all.length + text.length });
    all += text;
  }
  // A paragraph with right-to-left text: its text as typed (mirroring keeps every offset), for each line's
  // text in the tag tree.
  // A page token stands as control characters there, as many as its placeholder has digits (never in typed text,
  // which is cleaned of them), replaced by its digits once they are known (`TYPED_TOKEN`).
  const typed = runs.some((run) => run.shaping)
    ? runs.map((run, index) => (run.token ? typedToken(run.token, placeholderOf(index).length) : book.cleanText(run.source ?? run.text))).join('')
    : undefined;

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

  /**
   * For each position, where the content of the text before it ends: just after the last code unit before it that is
   * content, or 0 when there is none. Spaces, newlines and characters that are never drawn are not content, except
   * that in a paragraph with right-to-left text a joiner or non-joiner is: at a line's end it stays with its word, as
   * it gives the letter before it its form.
   */
  const contentStop = new Int32Array(all.length + 1);
  for (let i = 0; i < all.length; i += 1) {
    if ((i & 1023) === 0) checkpoint();
    const ch = all[i]!;
    const trailing = (ch === ' ' || ch === '\n' || book.visibleText(ch) === '') && !(typed !== undefined && (ch === '\u200d' || ch === '\u200c'));
    contentStop[i + 1] = trailing ? contentStop[i]! : i + 1;
  }

  /** End of the content in [start, end): trailing spaces, newlines and invisible characters removed. */
  const contentEnd = (start: number, end: number): number => (end <= start ? end : Math.max(start, contentStop[end]!));

  /**
   * For each position, whether a hyphen added there would be drawn in a face that has none: the hyphen
   * joins the last run with visible text before it. Made in one pass, and only when a run is marked (only
   * fallback faces are), so without fallback fonts nothing is made or looked up. No hyphen is added at such
   * a position: a soft hyphen there is still a place to break, taken without a hyphen, and hyphenation
   * offers no point there.
   */
  let noHyphen: Uint8Array | undefined;
  if (spans.some((span) => span.run.noHyphen)) {
    noHyphen = new Uint8Array(all.length + 1);
    let marked = 0;
    for (const span of spans) {
      const flag = span.run.noHyphen ? 1 : 0;
      for (let i = span.start; i < span.end; i += 1) {
        checkpoint();
        const ch = all[i]!;
        if (ch !== ' ' && ch !== '\n' && book.visibleText(ch) !== '') marked = flag;
        noHyphen[i + 1] = marked;
      }
    }
  }
  const noHyphenAt = (pos: number): boolean => noHyphen !== undefined && noHyphen[pos] === 1;

  // In a paragraph with right-to-left text a soft hyphen inside a word with Hebrew or Arabic letters is no place
  // to break: the positions after such soft hyphens, found once for the whole text (words end at white space).
  let keptWhole: Set<number> | undefined;
  if (typed !== undefined && all.includes(SOFT_HYPHEN)) {
    keptWhole = new Set();
    let wordStart = 0;
    for (let i = 0; i <= all.length; i += 1) {
      checkpoint();
      if (i < all.length && !/\s/u.test(all[i]!)) continue;
      const word = all.slice(wordStart, i);
      if (word.includes(SOFT_HYPHEN) && RIGHT_TO_LEFT.test(word)) {
        for (let k = wordStart; k < i; k += 1) if (all[k] === SOFT_HYPHEN) keptWhole.add(k + 1);
      }
      wordStart = i + 1;
    }
  }
  const breaks: { position: number; required: boolean }[] = [];
  const breaker = new LineBreaker(all);
  for (let b = breaker.nextBreak(); b; b = breaker.nextBreak()) {
    checkpoint();
    if (insideToken(b.position)) continue;
    // The break at the end of the text is always kept.
    if (keptWhole?.has(b.position) && !b.required && b.position < all.length) continue;
    breaks.push({ position: b.position, required: b.required });
  }
  // A space directly before a middle dot (U+00B7) is a place to break, as it was before Unicode 18 gave the dot
  // the class of a comma. A second pass reads every middle dot as a letter (its class before) and lends its answer
  // only at that pair, so every other rule (no break after an opening bracket and spaces, after a no-break space,
  // and the like) still decides. Text without the pair takes no second pass.
  if (all.includes(SPACE_MIDDLE_DOT)) {
    const extra: number[] = [];
    const second = new LineBreaker(all.replaceAll(MIDDLE_DOT, 'A'));
    for (let b = second.nextBreak(); b; b = second.nextBreak()) {
      checkpoint();
      const p = b.position;
      if (all[p] !== MIDDLE_DOT || all[p - 1] !== ' ' || insideToken(p)) continue;
      if (keptWhole?.has(p)) continue;
      extra.push(p);
    }
    if (extra.length > 0) {
      const merged: { position: number; required: boolean }[] = [];
      let k = 0;
      for (const brk of breaks) {
        checkpoint();
        while (k < extra.length && extra[k]! < brk.position) merged.push({ position: extra[k++]!, required: false });
        if (k < extra.length && extra[k] === brk.position) k += 1;
        merged.push(brk);
      }
      // The text never ends at a pair's break (the dot follows it), so every extra one is placed above.
      breaks.length = 0;
      for (const brk of merged) breaks.push(brk);
    }
  }

  // A piece without a script of its own is shaped with that of the text around it, not the font's default.
  const neutral = new NeutralScripts(all, checkpoint);

  /** The runs of a line covering [start, end), with a hyphen appended when `hyphen` is set. */
  const place = (start: number, end: number, hyphen: boolean): { pieces: Piece[]; width: number } => {
    const stop = contentEnd(start, end);
    const texts: { run: Run; text: string; shaping?: Shaping; from: number; to: number }[] = [];
    for (let i = spanAfter(start); i < spans.length && spans[i]!.start < stop; i += 1) {
      const span = spans[i]!;
      const from = Math.max(start, span.start);
      const to = Math.min(stop, span.end);
      if (from >= to) continue;
      const { shaping } = span.run;
      if (shaping) {
        const text = book.drawnText(all.slice(from, to), shaping);
        if (text !== '') texts.push({ run: span.run, text, shaping, from, to });
      } else {
        const text = book.visibleText(all.slice(from, to));
        if (text !== '') texts.push({ run: span.run, text, from, to });
      }
    }
    const last = texts[texts.length - 1];
    if (hyphen && last) last.text += '-';
    let width = 0;
    const pieces = texts.map(({ run, text, shaping: given, from, to }): Piece => {
      // A Hebrew or Arabic piece keeps its script; any other without one of its own takes its neighbours'.
      const script = given?.script === undefined && hasNoScript(text) ? neutral.at(from, to, run.lang) : undefined;
      const shaping = given && script ? { ...given, script } : given;
      const w = book.measure(run.face, text, run.size, run.features, shaping, shaping ? undefined : script);
      width += w;
      if (shaping) return { run, text, width: w, shaping };
      return script ? { run, text, width: w, script } : { run, text, width: w };
    });
    return { pieces, width };
  };

  // Without a limit every line fits whatever its width, as long as no width can be NaN: nothing is measured.
  const unlimited = maxWidth === Infinity && spans.every((span) => book.measuresFinite(span.run.face));
  // A line fits within the rounding slack: a width made of the line's own width and other lengths can give
  // back a hair less when those lengths are taken off again.
  const fits = (start: number, end: number, hyphen: boolean): boolean =>
    contentEnd(start, end) - start <= MAX_LINE && (unlimited || place(start, end, hyphen).width <= maxWidth + EPSILON);

  const charLength = (pos: number): number => ((all.codePointAt(pos) as number) > 0xffff ? 2 : 1);

  /**
   * Whether a word may be cut at `pos` when it does not fit on a line of its own: anywhere but inside a page
   * token. A group joined by no-break spaces is cut like a word: nothing is drawn wider than the line.
   */
  const canCutAt = (pos: number): boolean => !insideToken(pos);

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
    let wordEnd = contentEnd(segStart, segEnd);
    if (wordEnd - segStart > MAX_HYPHENATED) return -1;
    // A word with right-to-left letters is never hyphenated.
    if (typed !== undefined && RIGHT_TO_LEFT.test(all.slice(segStart, wordEnd))) return -1;
    // A segment that runs over a soft-hyphen break (one that failed only for its hyphen) is hyphenated up to
    // it: the soft hyphen is a break of its own, and the patterns would read it as a letter.
    for (let i = segStart; i < wordEnd; i += 1) {
      if (all[i] === SOFT_HYPHEN) {
        wordEnd = i;
        break;
      }
    }
    const word = all.slice(segStart, wordEnd);
    const span = spans[spanAfter(segStart)]!;
    const cuts = hyphenationPoints(word, span.run.lang)
      .map((point) => segStart + point)
      .filter((cut) => !insideToken(cut) && !noHyphenAt(cut));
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
   * The end of the longest start of [start, stop) whose code points, each measured on its own, add up to
   * no more than `maxWidth`: an estimate (kerning between them is left out), and never more than
   * `MAX_LINE` code units on. Each distinct code point is shaped once per render.
   */
  const estimateEnd = (start: number, stop: number): number => {
    let width = 0;
    let span = spanAfter(start);
    let p = start;
    while (p < stop && p - start < MAX_LINE) {
      checkpoint();
      while (spans[span]!.end <= p) span += 1;
      const { run } = spans[span]!;
      const n = charLength(p);
      width += book.measure(run.face, all.slice(p, p + n), run.size, run.features, run.shaping);
      if (width > maxWidth) break;
      p += n;
    }
    return p;
  };

  /** The last allowed cut before `before` (and after `start`), or -1. */
  const cutBefore = (start: number, before: number, stop: number): number => {
    let p = before - 1;
    if (p > start && charLength(p - 1) === 2) p -= 1;
    while (p > start) {
      checkpoint();
      if (p < stop && cutAllowed(start, p, stop)) return p;
      p -= 1;
      if (p > start && charLength(p - 1) === 2) p -= 1;
    }
    return -1;
  };

  /**
   * Break inside an unbreakable word: as many code points as fit, at least one. No hyphen. The code points'
   * own widths lead to a candidate cut, which exact measurement then moves forwards while the next cut still
   * fits and backwards until one fits: a few shapings of about a line each.
   */
  const emergencyCut = (start: number, segEnd: number): number => {
    const stop = contentEnd(start, segEnd);
    const first = cutFrom(start, start + charLength(start), stop);
    const estimate = estimateEnd(start, stop);
    let cut = estimate < stop && cutAllowed(start, estimate, stop) && estimate > start ? estimate : cutBefore(start, Math.min(estimate + 1, stop), stop);
    let good = -1;
    if (cut !== -1 && fits(start, cut, false)) {
      good = cut;
      for (;;) {
        const later = cutFrom(start, good + 1, stop);
        if (later === -1 || later >= stop || !fits(start, later, false)) break;
        good = later;
      }
    } else {
      for (cut = cut === -1 ? -1 : cutBefore(start, cut, stop); cut !== -1; cut = cutBefore(start, cut, stop)) {
        if (fits(start, cut, false)) {
          good = cut;
          break;
        }
      }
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
  /** Whether break `k` follows a soft hyphen, and so shows a hyphen; at the very end of the text there is no break to show. */
  const softAt = (k: number): boolean => {
    const position = breaks[k]!.position;
    return position < all.length && all[position - 1] === SOFT_HYPHEN && !noHyphenAt(position);
  };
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
      width += book.measure(span.run.face, text, span.run.size, span.run.features, span.run.shaping);
    }
    return width;
  };

  /**
   * The index of the first break from `next` on whose line from `pos` does not fit, or `limit + 1` when all
   * up to `limit` fit. The widths of the pieces between breaks, each measured once, lead to a candidate
   * without measuring the line; exact measurements of the line then move from there, forwards while the
   * next break still fits and backwards until one fits. A soft-hyphen break that does not fit only because
   * of its hyphen is passed over (and noted in `skipped`). This is first fit on exact widths whenever a line
   * grows wider with every piece added.
   */
  const firstOverflow = (pos: number, next: number, limit: number): number => {
    if (unlimited && opts.natural) return limit + 1;
    if (unlimited) {
      // Every line fits but for its length.
      let k = next;
      while (k <= limit && (breaks[k]!.position - pos <= MAX_LINE || contentEnd(pos, breaks[k]!.position) - pos <= MAX_LINE)) {
        checkpoint();
        k += 1;
      }
      return k;
    }
    const head = contentEnd(pos, breaks[next]!.position);
    if (head - pos > LONG_SEGMENT) {
      // Measure a little past where the code points' own widths pass the line, not the whole word.
      let probe = Math.min(head, estimateEnd(pos, head) + 16);
      if (probe > pos && probe < all.length && charLength(probe - 1) === 2) probe += 1;
      if (!fits(pos, probe, false)) return next;
    }
    // The candidate: the last break whose estimate fits.
    let candidate = next - 1;
    let before = 0;
    let from = pos;
    for (let k = next; k <= limit; k += 1) {
      checkpoint();
      const position = breaks[k]!.position;
      // Too long for a line whatever its width: the exact checks below decide.
      if (position - pos > MAX_LINE) break;
      const stop = contentEnd(from, position);
      const estimate = before + place(from, position, softAt(k)).width;
      if (estimate > maxWidth) break;
      candidate = k;
      before += place(from, position, false).width + rangeWidth(stop, position);
      from = position;
    }
    // A soft-hyphen break that fails only because of its hyphen does not end the line: the next may fit.
    const butForHyphen = (k: number): boolean => softAt(k) && fits(pos, breaks[k]!.position, false);
    let k = Math.max(candidate, next);
    while (k >= next && !fitsTo(pos, k) && !butForHyphen(k)) k -= 1;
    if (k < next) return next;
    if (!fitsTo(pos, k)) skipped.add(k);
    let j = k + 1;
    while (j <= limit) {
      if (!fitsTo(pos, j)) {
        if (!butForHyphen(j)) break;
        skipped.add(j);
      }
      j += 1;
    }
    return j;
  };
  /** The soft-hyphen breaks of the current line that do not fit for their hyphen alone. */
  const skipped = new Set<number>();

  /**
   * The natural width of a line [start, stop) longer than `MAX_LINE`: the sum of the exact widths of
   * consecutive pieces of at most `NATURAL_CHUNK` code units, each ending at the last break opportunity
   * within it, or else at a code point boundary that is not before a combining mark. It differs from the
   * width of the whole line only by kerning across the joins.
   */
  const chunkedWidth = (start: number, stop: number): number => {
    let width = 0;
    for (let from = start; from < stop; ) {
      checkpoint();
      let to = Math.min(from + NATURAL_CHUNK, stop);
      if (to < stop) {
        // The last break opportunity at or before `to`.
        let low = 0;
        let high = breaks.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (breaks[mid]!.position <= to) low = mid + 1;
          else high = mid;
        }
        const opportunity = low > 0 ? breaks[low - 1]!.position : -1;
        if (opportunity > from) to = opportunity;
        else {
          if (charLength(to - 1) === 2) to -= 1;
          while (to - 1 > from && MARK_CHAR.test(all[to]!)) to -= 1;
        }
      }
      width += rangeWidth(from, to);
      from = to;
    }
    return width;
  };

  const lines: Line[] = [];
  const ends: LineTrace['ends'] = [];
  /** The lines that a newline ends with a space, since the last line that shows something. */
  const atNewline: Line[] = [];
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
    skipped.clear();
    const overflow = firstOverflow(pos, next, limit);
    let k: number;
    if (overflow > limit && breaks[limit]!.required && !skipped.has(limit)) {
      // Everything up to the forced break fits.
      k = limit;
      end = breaks[limit]!.position;
      hyphen = softAt(limit);
    } else {
      k = overflow;
      // The last break that fits, unless only leading spaces lie before it: they are not a line alone.
      for (let j = overflow - 1; j >= next; j -= 1) {
        if (skipped.has(j) || contentEnd(pos, breaks[j]!.position) === pos) continue;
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
    const stop = contentEnd(pos, end);
    const line =
      opts.natural && stop - pos > MAX_LINE
        ? makeLine({ pieces: [], width: chunkedWidth(pos, stop) }, maxWidth, opts)
        : makeLine(place(pos, end, hyphen), maxWidth, opts);
    // The writer draws the glyphs just shaped for the runs of a line that is drawn (not one only measured for its
    // natural width). A page token gets other digits, and a run with a shaping is shaped when it is drawn.
    if (!opts.natural) for (const run of line.runs) if (!run.token && !run.shaping) book.keepForDrawing(run.face, run.text, run.size, run.features, run.script);
    // The one place that knows how the line ends: whether a hyphen was added, or which characters were
    // left out between the content and the break.
    if (line.runs.length > 0) {
      // Something drawn follows: the lines held back at a newline are read on into this one.
      if (line.runs.some((run) => showsInk(run.text))) atNewline.length = 0;
      const left = all.slice(stop, end);
      // At a newline, the space is drawn in the font of the last run (no run is empty): only where that font
      // has one, and only if something drawn follows, which the lines after this one tell.
      const newline = left.includes('\n');
      if (hyphen) line.end = 'hyphen';
      else if (end < all.length && (newline ? opts.book.has(line.runs[line.runs.length - 1]!.face, 0x20) : left.includes(' '))) {
        line.end = 'space';
      }
      if (typed !== undefined) {
        line.logical = typed.slice(pos, stop) + (line.end === 'hyphen' ? SOFT_HYPHEN : line.end === 'space' ? ' ' : '');
      }
      if (newline && line.end === 'space') atNewline.push(line);
    } else if (opts.natural && stop - pos > MAX_LINE) {
      // A line too long to place, measured for its natural width only: its text is taken to show something.
      atNewline.length = 0;
    }
    lines.push(line);
    ends.push({ start: pos, end, hyphen });
    if (opts.bound) {
      if (opts.between) height += capOf(line, opts.fallback) + (lines.length > 1 && opts.bound.contained ? opts.between.gap : 0);
      else height += line.height;
      if (height > opts.bound.height) throw opts.bound.fail();
    }
    pos = end;
  }
  // A newline with nothing shown after it up to the end of the text adds nothing to the text read on.
  for (const line of atNewline) {
    delete line.end;
    if (line.logical !== undefined) line.logical = line.logical.slice(0, -1);
  }
  if (lines.length === 0 || all.endsWith('\n')) lines.push(makeLine({ pieces: [], width: 0 }, maxWidth, opts));
  return { lines, text: all, breaks, ends, widthOf: (start, end, hyphen) => place(start, end, hyphen).width };
}

/**
 * Whether a run's text shows anything: a character other than white space, a character that is never drawn
 * and a direction character. A newline followed by runs without one up to the end of the text adds no space.
 */
const showsInk = (text: string): boolean => {
  for (const ch of text) {
    if (!/\s/u.test(ch) && !NEVER_DRAWN.has(ch.codePointAt(0)!) && !DIRECTION_CHARACTER.test(ch)) return true;
  }
  return false;
};

/**
 * The height of a line in the line-distance model between lines: the largest cap height of its runs, each in its
 * own face and size; a line with nothing drawn has the cap height of `fallback` (the paragraph's face and size).
 */
export const capOf = (line: Line, fallback: { face: Face; size: number }): number => {
  let cap = -1;
  // A run in a fallback face counts with the face its style names, so a fallback glyph never moves its line.
  for (const run of line.runs) if (run.text !== '' || run.token) cap = Math.max(cap, (run.styleFace ?? run.face).capHeight(run.size));
  return cap === -1 ? fallback.face.capHeight(fallback.size) : cap;
};

const makeLine = (
  { pieces, width }: { pieces: Piece[]; width: number },
  maxWidth: number,
  opts: BreakOptions,
): Line => {
  // A line's metrics are those of the face its text's style names, at the run's size: a piece drawn from a
  // fallback face counts as if its characters were in that face, so a fallback glyph never moves its line.
  const sized = pieces.length > 0 ? pieces.map(({ run }) => ({ face: run.styleFace ?? run.face, size: run.size })) : [opts.fallback];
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
  // A line of a paragraph with right-to-left text: its pieces in the order they are shown (rule L2 on their
  // levels; the trailing white space of rule L1 is not drawn).
  const shown = pieces.some((piece) => piece.shaping) ? visualOrder(pieces.map((piece) => piece.shaping?.level ?? 0), opts.checkpoint).map((i) => pieces[i]!) : pieces;
  const placed = shown.map(({ run, text, width: w, shaping, script }) => {
    const out = shaping ? { ...run, text, x, width: w, shaping } : script ? { ...run, text, x, width: w, script } : { ...run, text, x, width: w };
    x += w;
    return out;
  });
  return { runs: placed, width, ascent, descent, height };
};
