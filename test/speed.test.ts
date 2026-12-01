// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Work counts rather than times: how often text is shaped, and how many characters, for inputs of a
// given size. Shaping (fontkit's `layout`) is where line breaking spends its time.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import type { Fragment, LayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { flow } from '../src/layout/paginate.ts';
import { runSteps } from '../src/guard.ts';
import { breakLines } from '../src/text/lines.ts';
import type { BreakOptions, Line, Run } from '../src/text/lines.ts';
import { loadFont } from './support/fixtures.ts';
import { referenceBreakLines } from './support/lines-reference.ts';

const book = new FontBook([
  { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: loadFont('Inter-Bold.ttf') },
  { family: 'Inter', weight: 400, style: 'italic', data: loadFont('Inter-Italic.ttf') },
  { family: 'Mono', weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') },
]);
const regular = book.face('Inter', 400, false);
const bold = book.face('Inter', 700, false);
const italic = book.face('Inter', 400, true);
const mono = book.face('Mono', 400, false);
const FACES = [regular, bold, italic, mono];

const run = (text: string, extra: Partial<Run> = {}): Run => ({
  text,
  face: regular,
  size: 10,
  color: '#000000',
  features: [],
  lang: 'de',
  ...extra,
});

const options = (extra: Partial<BreakOptions> = {}): BreakOptions => ({
  align: 'left',
  lineHeight: { em: 1.2 },
  hyphenate: false,
  book,
  fallback: { face: regular, size: 10 },
  ...extra,
});

/** Every call to fontkit's `layout` on any face: the number of calls, of characters, and each text shaped. */
const countShaping = (): { calls: number; chars: number; texts: string[] } => {
  const count = { calls: 0, chars: 0, texts: [] as string[] };
  for (const face of FACES) {
    const font = face._font as { layout: (text: string, features?: string[]) => unknown };
    const layout = font.layout.bind(font);
    vi.spyOn(font, 'layout').mockImplementation((text: string, features?: string[]) => {
      count.calls += 1;
      count.chars += text.length;
      count.texts.push(`${face.key} ${JSON.stringify(features ?? [])} ${text}`);
      return layout(text, features);
    });
  }
  return count;
};

afterEach(() => {
  vi.restoreAllMocks();
});

const WORDS = [
  'Abrechnung', 'der', 'Nebenkosten', 'für', 'das', 'vergangene', 'Jahr', 'liegt', 'bei', 'und', 'kann',
  'geprüft', 'werden.', 'Bitte', 'melden', 'Sie', 'sich', 'bei', 'Fragen', 'direkt.',
];
const words = (n: number): string => Array.from({ length: n }, (_, i) => WORDS[i % WORDS.length]).join(' ');

/** Lines as plain data, so that two results compare field by field, faces by key. */
const plain = (lines: Line[]): unknown =>
  lines.map((line) => ({ ...line, runs: line.runs.map((r) => ({ ...r, face: r.face.key })) }));

/** A small deterministic pseudo-random generator (mulberry32). */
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

/** `n` words of `WORDS` in random order, so that no two lines are alike. */
const randomWords = (n: number, next: () => number): string =>
  Array.from({ length: n }, () => WORDS[Math.floor(next() * WORDS.length)]).join(' ');

const PIECES = [
  ...WORDS, 'Betriebskostenabrechnung', 'Donaudampfschifffahrtsgesellschaft', 'hyphenation', 'İstanbul', 'KİTAPLIK',
  'prijateljstvo', 'AV', 'To,', 'r,', 'f.', "L'Y", '"Quote"', '1-2', 'A-B', '10:30', 'office', '\ufb01ne', 'Wasser\u00adbad',
  'Neben\u00adkosten', '10\u00a0000', '5\u202f%', 'EUR', 'x\u{1F600}y', 'a​b', 'tab\there', 'cr\rlf', 'äöüß', 'ğşıİ', 'čćđšž',
  'abcdefghij'.repeat(8), 'W'.repeat(30), 'i', '.', '-', '–', '—', '(Betriebskosten),',
];
const GAPS = [' ', ' ', ' ', '  ', '\n', ' \n', '\u00a0', '\u202f', '\u00ad', '', ' - '];

/** A random paragraph of mixed runs, sizes, faces, languages, features and page tokens. */
const randomRuns = (next: () => number): Run[] => {
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const runs: Run[] = [];
  const count = 1 + Math.floor(next() * 6);
  for (let r = 0; r < count; r += 1) {
    const extra: Partial<Run> = {
      face: pick(FACES),
      size: pick([6, 8, 9.5, 10, 11, 14, 24]),
      features: pick([[], [], ['tnum'], ['ss01'], ['liga', 'kern']]),
      lang: pick(['de', 'en', 'tr', 'bs', 'fr', 'de-AT']),
    };
    if (next() < 0.08) {
      runs.push(run('', { ...extra, token: pick(['pageNumber', 'pageCount'] as const) }));
      continue;
    }
    let text = next() < 0.2 ? pick([' ', '  ']) : '';
    const n = Math.floor(next() * 25);
    for (let w = 0; w < n; w += 1) text += pick(PIECES) + pick(GAPS);
    runs.push(run(text, extra));
  }
  return runs;
};

describe('breakLines against the line breaking it replaced', () => {
  it('gives deeply equal lines for 600 random paragraphs', { timeout: 300_000 }, () => {
    const next = random(20261201);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    for (let i = 0; i < 600; i += 1) {
      const runs = randomRuns(next);
      const width = pick([0, 1, 12, 30, 55, 90, 140, 260, 475, 900, Infinity]);
      const opts = options({
        align: pick(['left', 'right', 'center'] as const),
        lineHeight: pick([12, { em: 1.2 }, { em: 1.5 }]),
        hyphenate: next() < 0.5,
        fallback: { face: pick(FACES), size: pick([8, 10, 12]) },
      });
      const expected = plain(referenceBreakLines(runs, width, opts));
      expect(plain(breakLines(runs, width, opts)), `paragraph ${i} at width ${width}`).toStrictEqual(expected);
    }
  });
});

describe('remembered widths', () => {
  it('shapes the same text in the same style once, and forgets everything past its bound', () => {
    const small = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') }], {
      remember: 100,
    });
    const face = small.face('Inter', 400, false);
    const font = face._font as { layout: (text: string) => unknown };
    const layout = vi.spyOn(font, 'layout');
    const first = small.measure(face, 'Abrechnung', 10);
    expect(small.measure(face, 'Abrechnung', 10)).toBe(first);
    expect(layout).toHaveBeenCalledTimes(1);
    small.measure(face, 'Abrechnung', 12);
    small.measure(face, 'Abrechnung', 10, ['tnum']);
    small.measure(face, 'Abrechnung', -0);
    small.measure(face, 'Abrechnung', 0);
    expect(layout).toHaveBeenCalledTimes(5);
    // 100 code units of keys at most: the next long text makes it forget the others.
    small.measure(face, 'x'.repeat(80), 10);
    expect(small.measure(face, 'Abrechnung', 10)).toBe(first);
    expect(layout).toHaveBeenCalledTimes(7);
  });
});

describe('shaping work of breakLines', () => {
  it('never shapes the same text twice within one paragraph', () => {
    const count = countShaping();
    const runs = [
      run('Sehr geehrte Frau Muster, die Abrechnung liegt bei. '),
      run('Bitte prüfen Sie die Beträge', { face: bold }),
      run(` und melden Sie sich bei Fragen. ${words(60)}`),
    ];
    breakLines(runs, 300, options({ hyphenate: true }));
    expect(count.calls).toBeGreaterThan(0);
    expect(new Set(count.texts).size).toBe(count.texts.length);
  });

  it('shapes each line once when nothing limits the width', () => {
    const count = countShaping();
    const text = `${words(300)}\n${words(20)}`;
    const lines = breakLines([run(text)], Infinity, options());
    expect(lines).toHaveLength(2);
    expect(count.calls).toBe(2);
    expect(count.chars).toBe(text.length - 1);
  });

  // A line 475 pt wide at 10 pt holds about 90 characters. Finding where a line ends shapes each longer
  // start of it once, so each word costs about half a line of characters, whatever the paragraph's length.
  it('shapes a 5,000-word paragraph once per word, about half a line of characters each', () => {
    const count = countShaping();
    const lines = breakLines([run(randomWords(5000, random(1)))], 475, options());
    expect(lines.length).toBeGreaterThan(300);
    expect(count.calls).toBeLessThanOrEqual(1.05 * 5000);
    expect(count.chars).toBeLessThanOrEqual(62 * 5000);
  });

  it('shapes a 2,000-character token once per character, about half a line of characters each', () => {
    const count = countShaping();
    const next = random(2);
    const token = Array.from({ length: 2000 }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join('');
    const lines = breakLines([run(token)], 475, options());
    expect(lines.length).toBeGreaterThan(15);
    expect(count.calls).toBeLessThanOrEqual(1.05 * 2000);
    expect(count.chars).toBeLessThanOrEqual(62 * 2000);
  });

  it('shapes a paragraph of 2,000 one-letter words once per word, about half a line of characters each', () => {
    const count = countShaping();
    const next = random(3);
    const text = Array.from({ length: 2000 }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join(' ');
    const lines = breakLines([run(text)], 475, options());
    expect(lines.length).toBeGreaterThan(15);
    expect(count.calls).toBeLessThanOrEqual(1.05 * 2000);
    expect(count.chars).toBeLessThanOrEqual(62 * 2000);
  });
});

describe('pagination work', () => {
  /** A fragment that counts how often its items are looked at. */
  const fragment = (height: number, items: Item[], reads: { count: number }, extra: Partial<Fragment> = {}): Fragment => {
    const f = { height, breakBefore: 'allowed', spaceAfter: 0, path: 'content', ...extra } as Fragment;
    Object.defineProperty(f, 'items', {
      get: () => {
        reads.count += 1;
        return items;
      },
    });
    return f;
  };
  const rect: Item = { kind: 'rect', x: 0, y: 0, width: 10, height: 10, fill: '#000000', artifact: 'layout' };
  const ctx = { checkpoint: () => {} } as LayoutContext;
  const place = (fragments: Fragment[], bodyHeight: number): Fragment[][] => {
    // Every fragment exists already: there is nothing to lay out and so no step to yield.
    // oxlint-disable-next-line require-yield
    const reach = function* (index: number): Generator<void, boolean, void> {
      return index < fragments.length;
    };
    const pages = runSteps(flow(fragments, reach, bodyHeight, ctx, Infinity));
    return pages.map((page) => page.map((placed) => placed.fragment));
  };

  it('looks at each of 20,000 zero-height fragments on one page a few times only', () => {
    const reads = { count: 0 };
    const empty = Array.from({ length: 20_000 }, () => fragment(0, [], reads));
    const fragments = [fragment(10, [rect], reads), ...empty, fragment(10, [rect], reads), ...empty.slice(0, 100)];
    const pages = place(fragments, 100);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toHaveLength(fragments.length);
    expect(reads.count).toBeLessThanOrEqual(5 * fragments.length);
  });

  it('looks at each fragment a few times only when a page breaks after 20,000 zero-height fragments', () => {
    const reads = { count: 0 };
    const empty = Array.from({ length: 20_000 }, () => fragment(0, [], reads));
    const fragments = [
      fragment(60, [rect], reads),
      ...empty,
      fragment(60, [rect], reads, { breakBefore: 'avoid' }),
      fragment(60, [rect], reads, { breakBefore: 'forced' }),
    ];
    const pages = place(fragments, 100);
    // The kept fragment takes the zero-height fragment before it along: a break is allowed only there.
    expect(pages.map((page) => page.length)).toEqual([20_000, 2, 1]);
    expect(reads.count).toBeLessThanOrEqual(5 * fragments.length);
  });
});
