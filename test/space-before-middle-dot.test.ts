// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A line may break at a space that is directly followed by a middle dot (U+00B7), the dot starting the next
// line, as it may at a space before a bullet, a vertical line or a dash. Nothing else about where lines break
// changes: other separators, a dot without a space before it, a dot after a no-break space or a word joiner,
// the places the standard forbids, page tokens, hyphenation and the paragraphs that do not hold the pair.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { breakLines, breakLinesTraced } from '../src/text/lines.ts';
import type { Run } from '../src/text/lines.ts';

const load = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fonts/${name}`, import.meta.url)));

const book = new FontBook([
  { family: 'Inter', weight: 400, style: 'normal', data: load('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: load('Inter-Bold.ttf') },
]);
const FACES = { Regular: book.face('Inter', 400, false), Bold: book.face('Inter', 700, false) };
const regular = FACES.Regular;

const run = (text: string, extra: Partial<Run> = {}, size = 9, face = regular): Run => ({
  text,
  face,
  size,
  color: '#000000',
  features: [],
  lang: 'en',
  ...extra,
});

const options = (hyphenate = false, face = regular, size = 9) => ({
  align: 'left' as const,
  lineHeight: { em: 1.2 },
  hyphenate,
  book,
  fallback: { face, size },
});

/** The text of each line, trailing spaces taken off. */
const linesOf = (runs: Run[], width: number, hyphenate = false): string[] =>
  breakLines(runs, width, options(hyphenate)).map((line) => line.runs.map((r) => r.text).join('').trimEnd());

const widthOf = (text: string, size = 9, face = regular): number => book.measure(face, book.visibleText(text), size, []);
/** A width between that of `fits` and that of `fitsNot`, which must be wider. */
const between = (fits: string, fitsNot: string, size = 9, face = regular): number => {
  const a = widthOf(fits, size, face);
  const b = widthOf(fitsNot, size, face);
  expect(b).toBeGreaterThan(a + 2);
  return (a + b) / 2;
};

const PARTS = ['Order 2026-0417', 'Item sample.widget_large', 'Form v2', 'Ref XY 5678'];

describe('a space before a middle dot is a place to break (the reference lines)', () => {
  // One paragraph per separator, as wide as the line up to `Form v2` and the separator after it, halfway: the
  // line fits up to `v2`, never up to the separator. Line 2 then starts with the separator when a line may break
  // before it, and with `v2` when it may not.
  const SEPARATORS: { name: string; before: string; sep: string; breaks: boolean }[] = [
    { name: 'U+00B7 middle dot', before: ' ', sep: '\u00b7', breaks: true },
    { name: 'U+2022 bullet', before: ' ', sep: '\u2022', breaks: true },
    { name: 'U+007C vertical line', before: ' ', sep: '|', breaks: true },
    { name: 'U+2013 en dash', before: ' ', sep: '\u2013', breaks: true },
    { name: 'U+2014 em dash', before: ' ', sep: '\u2014', breaks: true },
    { name: 'U+2027 hyphenation point', before: ' ', sep: '\u2027', breaks: true },
    { name: 'U+00B7 after a space and a zero-width space', before: ' \u200b', sep: '\u00b7', breaks: true },
    { name: 'U+002F solidus', before: ' ', sep: '/', breaks: false },
    { name: 'U+00B7 after a no-break space', before: '\u00a0', sep: '\u00b7', breaks: false },
  ];
  const cases = (['Regular', 'Bold'] as const).flatMap((weight) =>
    [8, 9].flatMap((size) => SEPARATORS.map((s) => ({ weight, size, ...s }))),
  );

  it.each(cases)('$name, Inter $weight $size pt', ({ weight, size, before, sep, breaks }) => {
    const face = FACES[weight];
    const join = `${before}${sep} `;
    const head = PARTS.slice(0, 3).join(join);
    const width = between(head, head + before + sep, size, face);
    const text = PARTS.join(join);
    const lines = breakLines([run(text, {}, size, face)], width, options(false, face, size)).map((line) =>
      line.runs.map((r) => r.text).join(''),
    );
    expect(lines).toHaveLength(2);
    if (breaks) {
      expect(lines[0]!.trimEnd()).toBe(book.visibleText(head));
      expect(lines[1]!.startsWith(sep)).toBe(true);
    } else {
      expect(lines[1]!.startsWith('v2')).toBe(true);
    }
  });
});

describe('where the pair stands in the text', () => {
  const join = ' \u00b7 ';
  const text = PARTS.join(join);

  it('breaks at each pair that the line is full at, and nowhere else', () => {
    const up = (n: number): string => PARTS.slice(0, n).join(join);
    const width = between(up(3), `${up(3)} \u00b7`);
    expect(linesOf([run(text)], width)).toEqual([up(3), '\u00b7 Ref XY 5678']);
    const two = between(up(2), `${up(2)} \u00b7`);
    expect(linesOf([run(text)], two)).toEqual([up(2), '\u00b7 Form v2 \u00b7 Ref XY 5678']);
  });

  it('takes a break before the dot also after several spaces, which stay at the end of the line', () => {
    const spaced = `${PARTS.slice(0, 3).join(join)}   \u00b7 ${PARTS[3]}`;
    const width = between(PARTS.slice(0, 3).join(join), `${PARTS.slice(0, 3).join(join)} \u00b7`);
    expect(linesOf([run(spaced)], width)).toEqual([PARTS.slice(0, 3).join(join), '\u00b7 Ref XY 5678']);
  });

  it('takes the break at a pair after a hard line break as after any other text', () => {
    const second = '\u00b7 Ref XY 5678 \u00b7 Item sample';
    const width = between('\u00b7 Ref XY 5678', '\u00b7 Ref XY 5678 \u00b7');
    expect(linesOf([run(`Form v2\n${second}`)], width)).toEqual(['Form v2', '\u00b7 Ref XY 5678', '\u00b7 Item sample']);
  });

  it('puts no break before a dot that starts the paragraph or follows a hard line break', () => {
    expect(linesOf([run('\u00b7 Order 2026-0417')], 400)).toEqual(['\u00b7 Order 2026-0417']);
    const narrow = widthOf('\u00b7') + 0.5;
    expect(linesOf([run('\u00b7 Order 2026-0417')], narrow)[0]).toBe('\u00b7');
    expect(linesOf([run('Form v2\n\u00b7 Ref XY 5678')], 400)).toEqual(['Form v2', '\u00b7 Ref XY 5678']);
    const traced = breakLinesTraced([run('\u00b7 Order 2026-0417')], 400, options());
    expect(traced.breaks.map((b) => b.position).every((p) => p > 1)).toBe(true);
  });

  it('reads a tab as the space it is cleaned to', () => {
    const tabbed = `${PARTS.slice(0, 3).join(join)}\t\u00b7 ${PARTS[3]}`;
    const spaced = `${PARTS.slice(0, 3).join(join)} \u00b7 ${PARTS[3]}`;
    const width = between(PARTS.slice(0, 3).join(join), `${PARTS.slice(0, 3).join(join)} \u00b7`);
    expect(linesOf([run(tabbed)], width)).toEqual(linesOf([run(spaced)], width));
    expect(linesOf([run(tabbed)], width)[1]).toBe('\u00b7 Ref XY 5678');
  });

  it('puts no break between a no-break space and the dot, however many follow', () => {
    for (const glue of ['\u00a0', '\u00a0\u00a0', '\u2060', ' \u2060', '\u202f']) {
      const joined = `${PARTS.slice(0, 3).join(` ${glue}\u00b7 `)} Ref \u00b7 end`;
      const traced = breakLinesTraced([run(joined)], 1000, options());
      for (let p = 0; p < joined.length; p += 1) {
        if (joined[p] === '\u00b7' && joined[p - 1] !== ' ') expect(traced.breaks.some((b) => b.position === p)).toBe(false);
      }
      // The pair elsewhere in the text is taken, so the second pass did run.
      expect(traced.breaks.some((b) => b.position === joined.lastIndexOf(' \u00b7') + 1)).toBe(true);
    }
  });

  it('puts no break before a dot except directly after a space, in a paragraph that holds such a pair', () => {
    const others = [
      'a\u2013\u00b7b',
      'c!\u00b7d',
      'e\u00b7(f',
      'g\u00a0\u00b7h',
      'i\u2060\u00b7j',
      '( \u00b7k',
      '\u201c \u00b7l',
      '\u4e2d\u00b7\u6587',
      '\u6587\u00b7a',
      'b\u00b7\u4e2d',
    ];
    const build = (pairSpace: string): string => `Ref 12${pairSpace}\u00b7 ${others.join(' x ')} end`;
    const withPair = build(' ');
    const pairAt = withPair.indexOf(' \u00b7') + 1;
    // The same text with the space of every pair made a letter: no pair is left, so only the standard's own
    // rules decide. The pairs after an opening bracket or quote have no break in either text.
    const without = build('x').replaceAll(' \u00b7', 'x\u00b7');
    expect(without.includes(' \u00b7')).toBe(false);
    expect(without).toHaveLength(withPair.length);
    const positions = (t: string): number[] => breakLinesTraced([run(t)], 1000, options()).breaks.map((b) => b.position);
    const expected = [...new Set([...positions(without), pairAt])].sort((a, b) => a - b);
    expect(positions(without)).not.toContain(pairAt);
    expect(positions(withPair)).toEqual(expected);
    // Stated outright, not only against the reference: a dot not directly after a space has no break before it,
    // and of the pairs only the first has one (the others follow an opening bracket or quote).
    const got = positions(withPair);
    for (let i = 0; i < withPair.length; i += 1) {
      if (withPair[i] === '\u00b7') expect(got.includes(i)).toBe(i === pairAt);
    }
  });

  it('puts no break after an opening bracket or an opening quote and spaces, as the standard says', () => {
    for (const open of ['(', '[', '\u201c', '\u00ab', '\u201e']) {
      const t = `Form v2 ${open} \u00b7 Ref XY 5678`;
      const dot = t.indexOf('\u00b7');
      const traced = breakLinesTraced([run(t)], 1000, options());
      expect(traced.breaks.some((b) => b.position === dot)).toBe(false);
    }
  });

  it('keeps the break opportunities in order and once, also where the standard already allowed one', () => {
    const t = 'Form v2 \u00b75 Ref \u00b7 \u00b7 Item \u00b7(x) \u00b7\u00b7 end \u00b7 ';
    const positions = breakLinesTraced([run(t)], 1000, options()).breaks.map((b) => b.position);
    expect(positions).toEqual([...new Set(positions)].sort((a, b) => a - b));
    for (let i = 1; i < t.length; i += 1) {
      if (t[i] === '\u00b7' && t[i - 1] === ' ') expect(positions).toContain(i);
    }
    expect(positions.at(-1)).toBe(t.length);
  });
});

describe('a middle dot after a space in text of several runs and of a page token', () => {
  it('finds the pair across the border of two runs', () => {
    const runs = [run('Order 2026-0417 \u00b7 Item sample.widget_large \u00b7 Form v2 '), run('\u00b7 Ref XY 5678', {}, 9, FACES.Bold)];
    const head = 'Order 2026-0417 \u00b7 Item sample.widget_large \u00b7 Form v2';
    const width = between(head, `${head} \u00b7`);
    const lines = breakLines(runs, width, options()).map((l) => l.runs.map((r) => r.text).join('').trimEnd());
    expect(lines).toEqual([head, '\u00b7 Ref XY 5678']);
  });

  it('never breaks inside a page token, and breaks at the dot after it', () => {
    const runs = [run('Page '), run('7', { token: 'pageNumber' }), run(' \u00b7 of the report \u00b7 Ref XY 5678')];
    const traced = breakLinesTraced(runs, 1000, options());
    const tokenAt = traced.text.indexOf('000');
    expect(tokenAt).toBeGreaterThan(0);
    for (const b of traced.breaks) expect(b.position > tokenAt && b.position < tokenAt + 3).toBe(false);
    const dots = [...traced.text].flatMap((ch, i) => (ch === '\u00b7' ? [i] : []));
    for (const p of dots) expect(traced.breaks.map((b) => b.position)).toContain(p);
    const narrow = widthOf('Page 000') + 0.5;
    const lines = breakLines(runs, narrow, options());
    expect(lines[0]!.runs.map((r) => r.text).join('').trimEnd()).toBe('Page 000');
    expect(lines[1]!.runs[0]!.text.startsWith('\u00b7')).toBe(true);
  });
});

describe('a middle dot after a space next to a hyphenation point', () => {
  const word = 'Betriebskostenabrechnung';
  const de = (text: string): Run => run(text, { lang: 'de' });

  it('breaks before the dot where the line is full there, and hyphenates the word after it', () => {
    const head = 'Ref 12';
    const width = between(head, `${head} \u00b7`);
    const lines = linesOf([de(`${head} \u00b7 ${word}`)], width, true);
    expect(lines[0]).toBe(head);
    expect(lines[1]!.startsWith(`\u00b7 ${word.slice(0, 2)}`)).toBe(true);
  });

  it('keeps a hyphen break after the dot when the line still holds the dot and the first part of the word', () => {
    const wide = widthOf('Ref 12 \u00b7 Betriebskos-') + 0.5;
    const lines = linesOf([de(`Ref 12 \u00b7 ${word}`)], wide, true);
    expect(lines[0]!.startsWith('Ref 12 \u00b7 Betrieb')).toBe(true);
    expect(lines[0]!.endsWith('-')).toBe(true);
    expect(lines[1]!.startsWith('\u00b7')).toBe(false);
  });

  it('gives the same lines with and without hyphenation where no word needs it', () => {
    const t = PARTS.join(' \u00b7 ');
    const width = between(PARTS.slice(0, 3).join(' \u00b7 '), `${PARTS.slice(0, 3).join(' \u00b7 ')} \u00b7`);
    expect(linesOf([run(t)], width, true)).toEqual(linesOf([run(t)], width, false));
  });
});

describe('the text after a pair is hyphenated as a piece of its own', () => {
  // A stretch of no-break spaces makes a long piece: with the pair it is split at the space before the dot, so
  // the word after the dot is hyphenated; without a break there the piece is 100 characters or more, which
  // is not hyphenated and the word is cut at the edge.
  const stretch = 'ab\u00a0'.repeat(26);
  const word = 'internationalization';
  const width = 372;

  it('hyphenates a long word after the dot where the piece before would have been too long', () => {
    const lines = linesOf([run(`${stretch}ab \u00b7${word}`)], width, true);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.endsWith(' \u00b7in-')).toBe(true);
    expect(lines[1]).toBe('ternationalization');
  });

  it('cuts the same word without a hyphen when it is not after a pair', () => {
    const lines = linesOf([run(`${stretch}ab\u00a0\u00b7${word}`)], width, true);
    expect(lines[0]!.endsWith('\u00b7in')).toBe(false);
    expect(lines.some((l) => l.endsWith('-'))).toBe(false);
  });
});

describe('a bullet without a space before it gains no break', () => {
  it('does not break between a letter and a bullet', () => {
    const t = 'aaaa\u2022bbbb cc\u2022dd';
    const min = Math.ceil(widthOf('aaaa\u2022bbbb')) + 1;
    for (let w = min; w < min + 60; w += 3) {
      for (const l of linesOf([run(t)], w).slice(1)) expect(l.startsWith('\u2022')).toBe(false);
    }
  });
});

describe('text without the pair keeps its lines', () => {
  it('breaks a dot without a space before it as before, at several widths', () => {
    const t = 'Order 2026-0417\u00b7Item sample.widget_large\u00b7Form v2\u00b7Ref XY 5678 and (\u00b7) \u201c\u00b7 x\u00b7y 1\u00b75';
    for (let w = 30; w < 300; w += 7) {
      const lines = linesOf([run(t)], w);
      expect(lines.join(' ').replace(/ /g, '')).toBe(t.replace(/ /g, ''));
      for (const l of lines.slice(1)) expect(l.startsWith('\u00b7')).toBe(false);
    }
  });
});
