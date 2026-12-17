// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Work counts rather than times, as in `speed.test.ts`: how often line breaking asks the font book for the text as
// it is drawn (`visibleText`) and for a width (`measure`), and how many characters it gives them, as a paragraph
// doubles in length. Each paragraph holds a long run of one character, or of two in turns; its lines and widths are
// pinned too. Last, how often line breaking calls the checkpoint it is given, by which a render can be stopped.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import type { FontInput } from '../src/index.ts';
import { bidiRuns } from '../src/text/bidi-runs.ts';
import { breakLinesTraced } from '../src/text/lines.ts';
import type { LineTrace, Run } from '../src/text/lines.ts';
import { loadFont } from './support/fixtures.ts';

const HEBREW = 'Noto Sans Hebrew';
const FONTS: FontInput[] = [
  { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
];

/** A paragraph made around a run, for each of the units listed: the run is the unit again and again. */
interface Shape {
  name: string;
  text: (run: string) => string;
  units: string[];
  rightToLeft?: true;
}

const SHAPES: Shape[] = [
  { name: 'between', text: (run) => `a${run}b`, units: [' ', '\n', '\u00ad', '\u200b', '\u200c', '\u200d', '\u2060'] },
  { name: 'first', text: (run) => `${run}b`, units: ['\n', '\u00ad', '\u200b', '\u200c', '\u200d', '\u2060'] },
  {
    name: 'right-to-left',
    text: (run) => `\u05e9\u05dc\u05d5\u05dd \u05d0${run}\u05d1 \u05e2\u05d5\u05dc\u05dd`,
    units: [' ', '\n', '\u00ad', '\u200b', '\u200c', '\u200d', '\u2060'],
    rightToLeft: true,
  },
  { name: 'before a long word', text: (run) => `${run}${'x'.repeat(400)}`, units: ['\u00ad ', '\u200b\u2060'] },
];

/** A run of `length` code units of `unit` again and again. */
const runOf = (unit: string, length: number): string => unit.repeat(length / unit.length);

const nameOf = (unit: string): string => [...unit].map((ch) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`).join(' ');

interface Work {
  visibleText: number;
  visibleCharacters: number;
  measure: number;
  measuredCharacters: number;
}

/**
 * Breaks `text` into lines 475 pt wide at 10 pt with a fresh font book (nothing remembered from another paragraph),
 * counting the calls to `visibleText` and `measure` on the way and the characters given to each, and the calls to
 * the checkpoint. A paragraph with right-to-left text is first cut into its pieces, as a render does, before anything
 * is counted.
 */
const breakCounted = (text: string, rightToLeft: boolean): { trace: LineTrace; work: Work; checkpoints: number } => {
  const book = new FontBook(FONTS, { fallbackFonts: [HEBREW] });
  const face = book.face('Inter', 400, false);
  const typed: Run[] = [{ text, face, size: 10, color: '#000000', features: [], lang: 'en' }];
  const runs = rightToLeft ? bidiRuns(typed, book, 'content[0]', 'content[0].content', () => {}, { left: 1_000_000, fail: () => new Error('pieces') }) : typed;
  const work: Work = { visibleText: 0, visibleCharacters: 0, measure: 0, measuredCharacters: 0 };
  const visibleText = book.visibleText.bind(book);
  const measure = book.measure.bind(book);
  book.visibleText = (value: string): string => {
    work.visibleText += 1;
    work.visibleCharacters += value.length;
    return visibleText(value);
  };
  book.measure = (...args: Parameters<FontBook['measure']>): number => {
    work.measure += 1;
    work.measuredCharacters += args[1].length;
    return measure(...args);
  };
  let checkpoints = 0;
  const checkpoint = (): void => {
    checkpoints += 1;
  };
  const trace = breakLinesTraced(runs, 475, { align: 'left', lineHeight: { em: 1.2 }, hyphenate: false, book, fallback: { face, size: 10 }, checkpoint });
  return { trace, work, checkpoints };
};

/**
 * The counts that grow more than 2.5 times from a run of 3,000 code units to one of 6,000: work in proportion to the
 * length takes about twice as much for twice the characters, with room for a line or a width more.
 */
const overgrown = (shape: Shape): string[] => {
  const over: string[] = [];
  for (const unit of shape.units) {
    const small = breakCounted(shape.text(runOf(unit, 3_000)), shape.rightToLeft === true).work;
    const large = breakCounted(shape.text(runOf(unit, 6_000)), shape.rightToLeft === true).work;
    expect(small.measure).toBeGreaterThan(0);
    for (const key of Object.keys(small) as (keyof Work)[]) {
      if (large[key] > 2.5 * small[key]) over.push(`${nameOf(unit)} ${key}: ${small[key]} to ${large[key]}`);
    }
  }
  return over;
};

/**
 * The lines of a paragraph: each as its length in code units, ` hyphen` when a hyphen is added at its end, and its
 * width; equal lines one after another as one entry with their number.
 */
const linesOf = (trace: LineTrace): string[] => {
  const out: string[] = [];
  let last = '';
  let times = 0;
  const flush = (): void => {
    if (times > 0) out.push(times === 1 ? last : `${last} (${times} times)`);
  };
  trace.lines.forEach((line, i) => {
    const end = trace.ends[i];
    const one = `${end ? end.end - end.start : 0}${end?.hyphen ? ' hyphen' : ''}: ${line.width}`;
    if (one === last) times += 1;
    else {
      flush();
      last = one;
      times = 1;
    }
  });
  flush();
  return out;
};

/** The lines of each paragraph of `SHAPES`, by shape, unit and length of the run. */
const LINES: Record<string, string[]> = {
  'between U+0020 3000': ['3001: 5.615234375', '1: 6.123046875'],
  'between U+0020 6000': ['6001: 5.615234375', '1: 6.123046875'],
  'between U+000A 3000': ['2: 5.615234375', '1: 0 (2999 times)', '1: 6.123046875'],
  'between U+000A 6000': ['2: 5.615234375', '1: 0 (5999 times)', '1: 6.123046875'],
  'between U+00AD 3000': ['3001 hyphen: 10.21484375', '1: 6.123046875'],
  'between U+00AD 6000': ['6001 hyphen: 10.21484375', '1: 6.123046875'],
  'between U+200B 3000': ['3001: 5.615234375', '1: 6.123046875'],
  'between U+200B 6000': ['6001: 5.615234375', '1: 6.123046875'],
  'between U+200C 3000': ['3001: 5.615234375', '1: 6.123046875'],
  'between U+200C 6000': ['6001: 5.615234375', '1: 6.123046875'],
  'between U+200D 3000': ['3001: 5.615234375', '1: 6.123046875'],
  'between U+200D 6000': ['6001: 5.615234375', '1: 6.123046875'],
  'between U+2060 3000': ['3001: 5.615234375', '1: 6.123046875'],
  'between U+2060 6000': ['6001: 5.615234375', '1: 6.123046875'],
  'first U+000A 3000': ['1: 0 (3000 times)', '1: 6.123046875'],
  'first U+000A 6000': ['1: 0 (6000 times)', '1: 6.123046875'],
  'first U+00AD 3000': ['3001: 6.123046875'],
  'first U+00AD 6000': ['6001: 6.123046875'],
  'first U+200B 3000': ['3001: 6.123046875'],
  'first U+200B 6000': ['6001: 6.123046875'],
  'first U+200C 3000': ['3001: 6.123046875'],
  'first U+200C 6000': ['6001: 6.123046875'],
  'first U+200D 3000': ['3001: 6.123046875'],
  'first U+200D 6000': ['6001: 6.123046875'],
  'first U+2060 3000': ['3001: 6.123046875'],
  'first U+2060 6000': ['6001: 6.123046875'],
  'right-to-left U+0020 3000': ['3006: 31.29', '6: 29.42'],
  'right-to-left U+0020 6000': ['6006: 31.29', '6: 29.42'],
  'right-to-left U+000A 3000': ['7: 31.29', '1: 0 (2999 times)', '6: 29.42'],
  'right-to-left U+000A 6000': ['7: 31.29', '1: 0 (5999 times)', '6: 29.42'],
  'right-to-left U+00AD 3000': ['5: 22.27', '3001: 6.32', '6: 29.42'],
  'right-to-left U+00AD 6000': ['5: 22.27', '6001: 6.32', '6: 29.42'],
  'right-to-left U+200B 3000': ['3006: 31.29', '6: 29.42'],
  'right-to-left U+200B 6000': ['6006: 31.29', '6: 29.42'],
  'right-to-left U+200C 3000': ['5: 22.27', '2048: 6.32', '959: 29.42'],
  'right-to-left U+200C 6000': ['5: 22.27', '2048: 6.32', '2048: 0', '1911: 29.42'],
  'right-to-left U+200D 3000': ['5: 22.27', '2048: 6.32', '959: 29.42'],
  'right-to-left U+200D 6000': ['5: 22.27', '2048: 6.32', '2048: 0', '1911: 29.42'],
  'right-to-left U+2060 3000': ['5: 22.27', '3001: 6.32', '6: 29.42'],
  'right-to-left U+2060 6000': ['5: 22.27', '6001: 6.32', '6: 29.42'],
  'before a long word U+00AD U+0020 3000': ['3001: 4224.208984375', '87: 474.931640625 (4 times)', '51: 278.408203125'],
  'before a long word U+00AD U+0020 6000': ['6001: 8442.958984375', '87: 474.931640625 (4 times)', '51: 278.408203125'],
  'before a long word U+200B U+2060 3000': ['3001: 5.458984375', '87: 474.931640625 (4 times)', '51: 278.408203125'],
  'before a long word U+200B U+2060 6000': ['6001: 5.458984375', '87: 474.931640625 (4 times)', '51: 278.408203125'],
};

describe('work of line breaking', () => {
  it('breaks a long paragraph with work in proportion to its length', { timeout: 120_000 }, () => {
    expect(overgrown(SHAPES[0]!)).toEqual([]);
  });

  it('breaks a paragraph that starts with a long run with work in proportion to its length', { timeout: 120_000 }, () => {
    expect(overgrown(SHAPES[1]!)).toEqual([]);
  });

  it('breaks a long paragraph with right-to-left text with work in proportion to its length', { timeout: 120_000 }, () => {
    expect(overgrown(SHAPES[2]!)).toEqual([]);
  });

  it('breaks a paragraph with many breaks before a long word with work in proportion to its length', { timeout: 120_000 }, () => {
    expect(overgrown(SHAPES[3]!)).toEqual([]);
  });

  it('calls the checkpoint at least once per 1,024 code units of a long paragraph', () => {
    // Two letters around 100,000 spaces: two lines, with few breaks and little to measure on the way.
    const text = `a${' '.repeat(100_000)}b`;
    const { trace, checkpoints } = breakCounted(text, false);
    expect(trace.lines).toHaveLength(2);
    expect(checkpoints).toBeGreaterThanOrEqual(Math.ceil(text.length / 1_024));
  });

  it('keeps the lines and widths of paragraphs with a long run', { timeout: 120_000 }, () => {
    const lines: Record<string, string[]> = {};
    for (const shape of SHAPES) {
      for (const unit of shape.units) {
        for (const n of [3_000, 6_000]) {
          lines[`${shape.name} ${nameOf(unit)} ${n}`] = linesOf(breakCounted(shape.text(runOf(unit, n)), shape.rightToLeft === true).trace);
        }
      }
    }
    expect(lines).toEqual(LINES);
  });
});
