// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import type { Face } from '../src/fonts.ts';
import { hyphenationPoints } from '../src/hyphenate.ts';
import { breakLines } from '../src/text/lines.ts';
import type { Line, Run } from '../src/text/lines.ts';
import type { Size } from '../src/tree.ts';

const load = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fonts/${name}`, import.meta.url)));

const book = new FontBook([
  { family: 'Inter', weight: 400, style: 'normal', data: load('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: load('Inter-Bold.ttf') },
]);
const regular = book.face('Inter', 400, false);
const bold = book.face('Inter', 700, false);

const run = (text: string, extra: Partial<Run> = {}): Run => ({
  text,
  face: regular,
  size: 10,
  color: '#000000',
  features: [],
  lang: 'de',
  ...extra,
});

interface Opts {
  align?: 'left' | 'right' | 'center';
  lineHeight?: Size;
  hyphenate?: boolean;
  fallback?: { face: Face; size: number };
}

const lay = (runs: Run[], maxWidth: number, opts: Opts = {}): Line[] => {
  const lines = breakLines(runs, maxWidth, {
    align: opts.align ?? 'left',
    lineHeight: opts.lineHeight ?? { em: 1.2 },
    hyphenate: opts.hyphenate ?? false,
    book,
    fallback: opts.fallback ?? { face: regular, size: 10 },
  });
  // Every run must draw exactly as wide as it says, with nothing invisible left in it.
  for (const line of lines) {
    let sum = 0;
    for (const r of line.runs) {
      const drawn = r.token ? '000' : r.text;
      expect(r.width).toBe(book.measure(r.face, drawn, r.size, r.features));
      expect(book.visibleText(r.text)).toBe(r.text);
      expect(r.text).not.toContain('\n');
      sum += r.width;
    }
    expect(line.width).toBeCloseTo(sum, 9);
  }
  return lines;
};

const textOf = (line: Line): string => line.runs.map((r) => r.text).join('');
const width = (text: string, face: Face = regular, size = 10): number =>
  book.measure(face, text, size);

const LONG =
  'Die Abrechnung der Nebenkosten fuer das vergangene Jahr liegt bei und kann bis zum Ende des ' +
  'naechsten Monats geprueft werden. Bitte melden Sie sich bei Fragen direkt bei der Verwaltung.';

describe('breakLines', () => {
  it('gives one line for a short text', () => {
    const lines = lay([run('Hallo Welt')], 200);
    expect(lines).toHaveLength(1);
    expect(textOf(lines[0]!)).toBe('Hallo Welt');
    expect(lines[0]!.runs[0]!.x).toBe(0);
    expect(lines[0]!.width).toBe(width('Hallo Welt'));
  });

  it('gives lines no wider than maxWidth for a long text, losing no words', () => {
    const lines = lay([run(LONG)], 120);
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(120);
    expect(lines.map(textOf).join(' ')).toBe(LONG);
  });

  it('keeps every line within maxWidth with hyphenation at several widths', () => {
    for (const w of [25, 40, 60, 90]) {
      const lines = lay([run(LONG)], w, { hyphenate: true });
      for (const line of lines) expect(line.width).toBeLessThanOrEqual(w);
      expect(lines.some((l) => textOf(l).endsWith('-'))).toBe(true);
      const letters = lines.map((l) => textOf(l).replace(/-$/, '')).join('').replace(/ /g, '');
      expect(letters).toBe(LONG.replace(/ /g, ''));
    }
  });

  it('ends with an empty line after a trailing newline', () => {
    expect(lay([run('a\n')], 200).map(textOf)).toEqual(['a', '']);
  });

  it('drops the spaces at a line break, in text and width', () => {
    const lines = lay([run('aaa  bbb')], width('aaa  b'));
    expect(lines.map(textOf)).toEqual(['aaa', 'bbb']);
    expect(lines[0]!.width).toBe(width('aaa'));
  });

  it('gives no empty line when leading spaces leave no room for the first word', () => {
    const max = width('abc') + 1;
    expect(width('   abc')).toBeGreaterThan(max);
    for (const text of ['   abc def', 'x\n   abc def']) {
      const lines = lay([run(text)], max);
      for (const line of lines) {
        expect(line.runs.length).toBeGreaterThan(0);
        expect(line.width).toBeLessThanOrEqual(max);
      }
      expect(lines.map(textOf).join('').replace(/ /g, '')).toBe(text.replace(/[ \n]/g, ''));
      expect(lines.some((l) => textOf(l).startsWith('   '))).toBe(true);
    }
    expect(lay([run('   ')], max).map(textOf)).toEqual(['']);
    expect(lay([run('x\n   ')], max).map(textOf)).toEqual(['x', '']);
  });

  it('keeps inner spaces', () => {
    expect(textOf(lay([run('a  b')], 200)[0]!)).toBe('a  b');
  });

  it("breaks 'a\\nb' into two lines", () => {
    const lines = lay([run('a\nb')], 200);
    expect(lines.map(textOf)).toEqual(['a', 'b']);
  });

  it('gives an empty line with the fallback metrics for a blank line', () => {
    const lines = lay([run('a\n\nb', { size: 12 })], 200, { fallback: { face: bold, size: 8 } });
    expect(lines.map(textOf)).toEqual(['a', '', 'b']);
    expect(lines[1]!.runs).toEqual([]);
    expect(lines[1]!.width).toBe(0);
    expect(lines[1]!.ascent).toBe(bold.ascent(8));
    expect(lines[1]!.descent).toBe(bold.descent(8));
    expect(lines[1]!.height).toBeCloseTo(8 * 1.2, 9);
    expect(lines[0]!.height).toBeCloseTo(12 * 1.2, 9);
  });

  it('never splits at a no-break space (U+00A0) or a narrow no-break space (U+202F) where the group fits on a line', () => {
    for (const nbsp of ['\u00a0', '\u202f']) {
      const text = `Summe 10${nbsp}000 EUR`;
      const group = width(`10${nbsp}000`);
      for (let w = Math.ceil(group); w <= 120; w += 1) {
        const joined = lay([run(text)], w).map(textOf);
        expect(joined.join('|')).not.toContain(`10${nbsp}|`);
        expect(joined.join('|')).not.toContain(`|${nbsp}`);
        expect(joined.some((t) => t.includes(`10${nbsp}000`))).toBe(true);
      }
    }
  });

  it('keeps a no-break group that fits exactly on one line', () => {
    const group = 'Summe\u00a010\u00a0000\u00a0EUR';
    const lines = lay([run(`Text ${group}`)], width(group));
    expect(lines.map(textOf)).toEqual(['Text', group]);
  });

  it('cuts a no-break group wider than a line of its own at the line width, without a hyphen', () => {
    const group = 'Summe\u00a010\u00a0000\u00a0EUR';
    const max = width(group) - 1;
    const lines = lay([run(`Text ${group}`)], max);
    expect(lines.length).toBe(3);
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(max);
    expect(lines.map(textOf).join('')).toBe(`Text${group}`);
    expect(lines.some((l) => textOf(l).endsWith('-'))).toBe(false);
  });

  it('splits a 200-character token with no break opportunity so that every line fits', () => {
    const token = 'abcdefghij'.repeat(20);
    for (const hyphenate of [false, true]) {
      const lines = lay([run(token)], 50, { hyphenate });
      expect(lines.length).toBeGreaterThan(5);
      for (const line of lines) expect(line.width).toBeLessThanOrEqual(50);
      expect(lines.map((l) => textOf(l).replace(/-$/, '')).join('')).toBe(token);
    }
  });

  it('cuts a word longer than 100 code units without hyphenating it, and hyphenates what is left once shorter', () => {
    const word = 'Betriebskostenabrechnung'.repeat(5);
    expect(word.length).toBe(120);
    const lines = lay([run(word)], 120, { hyphenate: true });
    expect(textOf(lines[0]!)).not.toMatch(/-$/);
    expect(lines.slice(1).some((line) => textOf(line).endsWith('-'))).toBe(true);
    expect(lines.map((l) => textOf(l).replace(/-$/, '')).join('')).toBe(word);
    const shorter = lay([run(word.slice(0, 96))], 120, { hyphenate: true });
    expect(textOf(shorter[0]!)).toMatch(/-$/);
    const longest = lay([run(word.slice(0, 100))], 120, { hyphenate: true });
    expect(textOf(longest[0]!)).toMatch(/-$/);
    const tooLong = lay([run(word.slice(0, 101))], 120, { hyphenate: true });
    expect(textOf(tooLong[0]!)).not.toMatch(/-$/);
  });

  it('places one code point per line at maxWidth 1, and terminates at maxWidth 0', () => {
    const text = 'ab cd\u{1F600}';
    const lines = lay([run(text)], 1);
    expect(lines.map(textOf)).toEqual(['a', 'b', 'c', 'd', '\u{1F600}']);
    expect(lay([run(text)], 0).map(textOf)).toEqual(['a', 'b', 'c', 'd', '\u{1F600}']);
  });

  it("hyphenates 'Betriebskostenabrechnung' in German with a trailing hyphen", () => {
    const word = 'Betriebskostenabrechnung';
    const max = width('Betriebskosten-') + 0.5;
    const lines = lay([run(word)], max, { hyphenate: true });
    expect(lines.length).toBeGreaterThan(1);
    expect(textOf(lines[0]!)).toMatch(/-$/);
    expect(textOf(lines[0]!)).toBe('Betriebskosten-');
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(max);
    expect(lines.map((l) => textOf(l).replace(/-$/, '')).join('')).toBe(word);
  });

  it('adds no hyphen without hyphenation', () => {
    const word = 'Betriebskostenabrechnung';
    const lines = lay([run(word)], width(word) * 0.6, { hyphenate: false });
    for (const line of lines) expect(textOf(line)).not.toContain('-');
    expect(lines.map(textOf).join('')).toBe(word);
  });

  it('moves a word that fits on a line of its own whole to the next line without hyphenation', () => {
    const text = 'Die Betriebskostenabrechnung';
    const lines = lay([run(text)], width('Betriebskostenabrechnung') + 1, { hyphenate: false });
    expect(lines.map(textOf)).toEqual(['Die', 'Betriebskostenabrechnung']);
    const hyphenated = lay([run(text)], width('Die Betriebskosten-') + 1, { hyphenate: true });
    expect(hyphenated.map(textOf)).toEqual(['Die Betriebskosten-', 'abrechnung']);
  });

  it('breaks at a soft hyphen when needed, showing a hyphen, and drops it otherwise', () => {
    const text = 'Neben­kosten';
    const narrow = lay([run(text)], width('Neben-') + 1, { hyphenate: false });
    expect(textOf(narrow[0]!)).toBe('Neben-');
    expect(narrow.slice(1).map(textOf).join('')).toBe('kosten');
    const wide = lay([run(text)], 200, { hyphenate: false });
    expect(wide.map(textOf)).toEqual(['Nebenkosten']);
  });

  it('draws no hyphen for a soft hyphen at the very end of the text', () => {
    for (const hyphenate of [false, true]) {
      expect(lay([run('abc\u00ad')], 200, { hyphenate }).map(textOf)).toEqual(['abc']);
      expect(lay([run('Wort abc\u00ad')], width('Wort') + 1, { hyphenate }).map(textOf)).toEqual(['Wort', 'abc']);
      expect(lay([run('abc'), run('\u00ad', { face: bold })], 200, { hyphenate }).map(textOf)).toEqual(['abc']);
    }
    // Before a forced line break or more text, the soft hyphen still breaks as before.
    expect(lay([run('Neben\u00adkosten')], width('Neben-') + 1).map(textOf)).toEqual(['Neben-', 'kosten']);
  });

  it('takes the next piece when a soft-hyphen break fails only because of its hyphen', () => {
    // The hyphen is wider than the letter after the soft hyphen: "ab-" does not fit where "abi" does.
    expect(width('ab-')).toBeGreaterThan(width('abi'));
    const lines = lay([run('ab\u00adi cd')], width('abi'));
    expect(lines.map(textOf)).toEqual(['abi', 'cd']);
  });

  it('does not break a word that spans two runs at the run boundary', () => {
    const runs = [run('aaa Betriebs'), run('kosten', { face: bold })];
    const max = width('Betriebs') + width('kosten', bold) + 1;
    expect(width('aaa Betriebs')).toBeLessThan(max);
    const lines = lay(runs, max);
    expect(lines).toHaveLength(2);
    expect(textOf(lines[0]!)).toBe('aaa');
    expect(lines[1]!.runs.map((r) => [r.text, r.face.key])).toEqual([
      ['Betriebs', regular.key],
      ['kosten', bold.key],
    ]);
    expect(lines[1]!.runs[1]!.x).toBe(width('Betriebs'));
    expect(lines[1]!.width).toBe(width('Betriebs') + width('kosten', bold));
  });

  it('measures a token run as 000, never breaks it and keeps the token', () => {
    const runs = [run('Seite '), run('7', { token: 'pageNumber' }), run(' von '), run('9', { token: 'pageCount' })];
    const lines = lay(runs, 200);
    expect(lines).toHaveLength(1);
    const page = lines[0]!.runs[1]!;
    expect(page.token).toBe('pageNumber');
    expect(page.text).toBe('000');
    expect(page.width).toBe(width('000'));
    expect(lines[0]!.runs[3]!.token).toBe('pageCount');
    expect(lines[0]!.runs[0]!.token).toBeUndefined();
    const narrow = lay([run('7', { token: 'pageNumber' })], 1);
    expect(narrow.map(textOf)).toEqual(['000']);
  });

  it("puts the last run's right edge at maxWidth for align right, and centres for center", () => {
    const runs = [run('Hallo '), run('Welt', { face: bold })];
    const right = lay(runs, 200, { align: 'right' })[0]!;
    const last = right.runs[1]!;
    expect(last.x + last.width).toBeCloseTo(200, 9);
    expect(right.runs[0]!.x).toBeCloseTo(200 - right.width, 9);
    const center = lay(runs, 200, { align: 'center' })[0]!;
    expect(center.runs[0]!.x).toBeCloseTo((200 - center.width) / 2, 9);
  });

  it('takes ascent, descent and height from the largest run on the line', () => {
    const runs = [run('klein ', { size: 8 }), run('gross', { size: 16, face: bold })];
    const em = lay(runs, 300, { lineHeight: { em: 1.5 } })[0]!;
    expect(em.ascent).toBe(Math.max(regular.ascent(8), bold.ascent(16)));
    expect(em.descent).toBe(Math.max(regular.descent(8), bold.descent(16)));
    expect(em.height).toBeCloseTo(24, 9);
    expect(lay(runs, 300, { lineHeight: 20 })[0]!.height).toBe(20);
  });

  it('gives one empty line with the height of the default style for empty runs', () => {
    const lines = lay([], 100, { fallback: { face: regular, size: 11 }, lineHeight: { em: 1.4 } });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.runs).toEqual([]);
    expect(lines[0]!.width).toBe(0);
    expect(lines[0]!.height).toBeCloseTo(11 * 1.4, 9);
    expect(lines[0]!.ascent).toBe(regular.ascent(11));
    expect(lines[0]!.descent).toBe(regular.descent(11));
  });

  it('cleans text itself and removes invisible characters from the output', () => {
    const lines = lay([run('a\tb\r​c')], 200);
    expect(lines.map(textOf)).toEqual(['a b', 'c']);
  });

  it('starts a new line at every kind of line end, as at a newline', () => {
    const laid = (end: string): unknown[] =>
      lay([run('a b\nc\n\nd\n'.replaceAll('\n', end))], 200).map((line) => [textOf(line), line.width, line.height, line.end]);
    expect(laid('\n').map((line) => (line as unknown[])[0])).toEqual(['a b', 'c', '', 'd', '']);
    for (const end of ['\r', '\r\n', '\u000b', '\u000c', '\u0085', '\u2028', '\u2029']) expect(laid(end), JSON.stringify(end)).toEqual(laid('\n'));
  });
});

describe('hyphenationPoints', () => {
  it('finds German points, matching the language by primary subtag', () => {
    expect(hyphenationPoints('Betriebskostenabrechnung', 'de')).toEqual([2, 8, 11, 14, 16, 20]);
    expect(hyphenationPoints('Betriebskostenabrechnung', 'DE-at')).toEqual([2, 8, 11, 14, 16, 20]);
  });

  it('uses US English patterns for en', () => {
    expect(hyphenationPoints('hyphenation', 'en')).toEqual([2, 6]);
    expect(hyphenationPoints('Hyphenation', 'en-GB')).toEqual([2, 6]);
  });

  it('handles Turkish, including the dotted capital I', () => {
    expect(hyphenationPoints('istanbul', 'tr')).toEqual([2, 5]);
    expect(hyphenationPoints('İstanbul', 'tr')).toEqual([2, 5]);
    expect(hyphenationPoints('KİTAPLIK', 'tr')).toEqual([2, 5]);
  });

  it('uses the Croatian patterns for Bosnian', () => {
    expect(hyphenationPoints('prijateljstvo', 'bs')).toEqual([3, 5, 9]);
  });

  it('returns no points for other languages, short words and an empty word', () => {
    expect(hyphenationPoints('Betriebskostenabrechnung', 'fr')).toEqual([]);
    expect(hyphenationPoints('hyphenation', '')).toEqual([]);
    expect(hyphenationPoints('Haus', 'de')).toEqual([]);
    expect(hyphenationPoints('', 'de')).toEqual([]);
  });

  it('gives offsets into the word as passed, punctuation included', () => {
    expect(hyphenationPoints('(Betriebskosten),', 'de')).toEqual([3, 9, 12]);
  });
});

describe('hyphenation memory', () => {
  const script = fileURLToPath(new URL('./support/hyphen-memory.ts', import.meta.url));
  const flags = process.features.typescript ? ['--no-warnings'] : ['--no-warnings', '--experimental-strip-types'];

  it('keeps less than 4 MB after hyphenating 200,000 distinct words in each language', { timeout: 120_000 }, async () => {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [...flags, '--expose-gc', script], { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stderr}`));
        else resolve(stdout);
      });
    });
    const { retained } = JSON.parse(output) as { retained: number };
    expect(retained).toBeLessThan(4_000_000);
  });

  it('finds the same points after it has made its hyphenators anew', { timeout: 15_000 }, () => {
    const words = ['Betriebskostenabrechnung', 'Hyphenation', 'İstanbul', 'KİTAPLIK', 'prijateljstvo', '(Betriebskosten),'];
    const langs = ['de', 'en', 'tr', 'tr', 'bs', 'de'];
    const first = words.map((w, i) => hyphenationPoints(w, langs[i]!));
    // Far more text than a hyphenator is given before it is made anew.
    for (let n = 0; n < 30_000; n += 1) for (const lang of ['de', 'en', 'tr', 'bs']) hyphenationPoints(`wort${n.toString(36)}ung`, lang);
    expect(words.map((w, i) => hyphenationPoints(w, langs[i]!))).toEqual(first);
    expect(first).toEqual([[2, 8, 11, 14, 16, 20], [2, 6], [2, 5], [2, 5], [3, 5, 9], [3, 9, 12]]);
  });
});
