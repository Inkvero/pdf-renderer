// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Work counts rather than times: how often text is shaped, and how many characters, for inputs of a
// given size. Shaping (fontkit's `layout`) is where line breaking spends its time.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FontBook, MAX_SHAPED } from '../src/fonts.ts';
import type { Fragment, LayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { flow, paginate } from '../src/layout/paginate.ts';
import { runSteps } from '../src/guard.ts';
import { A4, choices, mm, pageCount, pageNumber, paragraph, render, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { validateDocument } from '../src/validate.ts';
import { LayoutMemory, PdfkitWriter } from '../src/writer-pdfkit.ts';
import { breakLines, breakLinesTraced } from '../src/text/lines.ts';
import type { BreakOptions, Line, LineTrace, Run } from '../src/text/lines.ts';
import type { Block, DocumentNode } from '../src/tree.ts';
import { loadFont } from './support/fixtures.ts';
import { measureDirect, referenceBreakLines, withoutScript } from './support/lines-reference.ts';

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

/** No-break space and narrow no-break space. */
const GLUE = /[\u00a0\u202f]/;
const fontsOf = () => [
  { family: 'Inter', weight: 400 as const, style: 'normal' as const, data: loadFont('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700 as const, style: 'normal' as const, data: loadFont('Inter-Bold.ttf') },
  { family: 'Inter', weight: 400 as const, style: 'italic' as const, data: loadFont('Inter-Italic.ttf') },
  { family: 'Mono', weight: 400 as const, style: 'normal' as const, data: loadFont('DejaVuSansMono.ttf') },
];

/**
 * Checks what every result of `breakLines` must satisfy, measuring with fontkit directly: each run is
 * exactly as wide as its text, a line is wider than `maxWidth` only when it cannot be cut (one code point,
 * a no-break group or a page token), no text is lost, doubled or moved, and no line could have taken the
 * next piece and still fitted (first fit). Returns a message for the first violation, or undefined.
 */
const violation = (trace: LineTrace, maxWidth: number): string | undefined => {
  const { lines, ends, text, breaks } = trace;
  const shown: string[] = [];
  for (const [i, line] of lines.entries()) {
    let sum = 0;
    let joined = '';
    /** For each code unit of `joined`, the index of its run when that run is a page token, or -1. */
    const token: number[] = [];
    for (const [r, run] of line.runs.entries()) {
      // A run without a script of its own carries one; a run with one carries none.
      if ((run.script !== undefined) !== withoutScript(run.text)) return `line ${i}: run ${r} script`;
      if (run.width !== measureDirect(book, run.face, run.text, run.size, run.features, run.script)) return `line ${i}: run ${r} width`;
      if (run.x !== sum + (line.runs[0]!.x)) return `line ${i}: run ${r} offset`;
      sum += run.width;
      joined += run.text;
      for (let c = 0; c < run.text.length; c += 1) token.push(run.token ? r : -1);
    }
    if (line.width !== sum) return `line ${i}: line width`;
    const hyphen = ends[i]?.hyphen === true;
    const content = hyphen ? joined.slice(0, -1) : joined;
    if (line.width > maxWidth) {
      for (let c = 1; c < content.length; c += 1) {
        const pair = content.charCodeAt(c - 1) >= 0xd800 && content.charCodeAt(c - 1) < 0xdc00;
        // Leading spaces alone are never a line; a no-break group is cut like a word.
        if (pair || /^[ \n]*$/.test(content.slice(0, c))) continue;
        if (token[c] !== -1 && token[c] === token[c - 1]) continue;
        return `line ${i}: wider than ${maxWidth} though it could be cut: ${JSON.stringify(content)} at ${c}`;
      }
    }
    shown.push(content);
  }
  const letters = (t: string): string => book.visibleText(t).replace(/[ \n]/g, '');
  if (letters(shown.join('')) !== letters(text)) return 'text lost, doubled or moved';
  for (const [i, { start, end }] of ends.entries()) {
    if (end >= text.length || breaks.some((b) => b.position === end && b.required)) continue;
    const following = breaks.find((b) => b.position > end)!;
    const soft = text[following.position - 1] === '\u00ad';
    if (trace.widthOf(start, following.position, soft) <= maxWidth) return `line ${i}: could take the next piece`;
  }
  return undefined;
};

/** Whether exact widths grow with every break from the start of line `i` on, as far as they stay near `maxWidth`. */
const monotonicFrom = (trace: LineTrace, i: number, maxWidth: number): boolean => {
  const start = trace.ends[i]?.start ?? 0;
  let previous = -Infinity;
  for (const b of trace.breaks) {
    if (b.position <= start) continue;
    const width = trace.widthOf(start, b.position, trace.text[b.position - 1] === '\u00ad');
    if (width < previous) return false;
    if (width > maxWidth * 1.5 + 50) break;
    previous = width;
  }
  return true;
};

/** Paragraphs in the differential test; DIFF_PARAGRAPHS runs more. */
const PARAGRAPHS = Number(process.env.DIFF_PARAGRAPHS ?? 80);

describe('breakLines against the previous line breaking', () => {
  it(`keeps every invariant and differs on none of ${PARAGRAPHS} random paragraphs but by design`, { timeout: 600_000 }, () => {
    const next = random(20261201);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    const differences: { paragraph: number; width: number; monotonic: boolean }[] = [];
    /** Differences by design: the previous line breaking let a no-break group overflow the line, ended a
     * line at a soft-hyphen break that failed only because of its hyphen, and drew a hyphen for a soft hyphen
     * at the very end of the text. */
    let noBreak = 0;
    let softHyphen = 0;
    let trailingSoftHyphen = 0;
    for (let i = 0; i < PARAGRAPHS; i += 1) {
      const runs = randomRuns(next);
      const width = pick([0, 1, 12, 30, 55, 90, 140, 260, 475, 900, Infinity]);
      const opts = options({
        align: pick(['left', 'right', 'center'] as const),
        lineHeight: pick([12, { em: 1.2 }, { em: 1.5 }]),
        hyphenate: next() < 0.5,
        fallback: { face: pick(FACES), size: pick([8, 10, 12]) },
      });
      const trace = breakLinesTraced(runs, width, opts);
      expect(violation(trace, width), `paragraph ${i} at width ${width}`).toBeUndefined();
      const lines = plain(trace.lines) as unknown[];
      const before = plain(referenceBreakLines(runs, width, opts)) as unknown[];
      // How a line ends for a reader of the tag tree is new: the previous line breaking did not say it.
      const unmarked = (line: unknown): unknown => ({ ...(line as Line), end: undefined });
      const first = lines.findIndex((line, k) => JSON.stringify(unmarked(line)) !== JSON.stringify(before[k]));
      // Where the two first differ, a no-break group is in play: the previous breaking never cut next to one,
      // and let a group that did not fit a line of its own overflow it.
      const textAt = (list: unknown[], k: number): string => ((list[k] as Line | undefined)?.runs ?? []).map((r) => r.text).join('');
      const at = first === -1 ? Math.min(lines.length, before.length) : first;
      const aroundGlue = GLUE.test([textAt(lines, at), textAt(lines, at + 1), textAt(before, at), textAt(before, at + 1)].join(''));
      const differs = first !== -1 || lines.length !== before.length;
      // The new line takes more text than the previous one, in a paragraph with a soft hyphen.
      const furtherAfterSoftHyphen =
        trace.text.includes('\u00ad') && textAt(lines, at).replace(/-$/, '').length > textAt(before, at).replace(/-$/, '').length;
      // Only the last line differs, by the hyphen the previous breaking drew for a soft hyphen that ends the text.
      const hyphenAtEnd =
        trace.text.endsWith('\u00ad') && lines.length === before.length && at === lines.length - 1 && textAt(before, at) === `${textAt(lines, at)}-`;
      if (differs && aroundGlue) noBreak += 1;
      else if (differs && hyphenAtEnd) trailingSoftHyphen += 1;
      else if (differs && furtherAfterSoftHyphen) softHyphen += 1;
      else if (first !== -1 || lines.length !== before.length) {
        differences.push({ paragraph: i, width, monotonic: monotonicFrom(trace, first === -1 ? before.length : first, width) });
        if (process.env.DIFF_SHOW) console.log('DIFF', i, width, opts.hyphenate, JSON.stringify(trace.lines[first]?.runs.map((r) => r.text)), JSON.stringify((before[first] as Line | undefined)?.runs.map((r) => r.text)), JSON.stringify(trace.lines[first + 1]?.runs.map((r) => r.text)), JSON.stringify((before[first + 1] as Line | undefined)?.runs.map((r) => r.text)));
      }
      // The same result with a font book that has measured nothing before.
      if (i % 25 === 0) {
        const fresh = new FontBook(fontsOf());
        const byKey = new Map(FACES.map((f) => [f.key, fresh.face(f.key.split('-')[0]!, Number(f.key.split('-')[1]), f.key.endsWith('italic'))]));
        const again = breakLines(runs.map((r) => ({ ...r, face: byKey.get(r.face.key)! })), width, { ...opts, book: fresh, fallback: { ...opts.fallback, face: byKey.get(opts.fallback.face.key)! } });
        expect(plain(again)).toStrictEqual(lines);
      }
    }
    if (process.env.DIFF_PARAGRAPHS) {
      console.log('differences', JSON.stringify(differences), 'no-break by design', noBreak, 'soft hyphen by design', softHyphen, 'soft hyphen at the end by design', trailingSoftHyphen);
    }
    expect(differences).toEqual([]);
  });
});

/** The longest text handed to fontkit's `layout` on any font, and the number of characters in all. */
const largestShaped = (): { largest: number; chars: number } => {
  const seen = { largest: 0, chars: 0 };
  const proto = Object.getPrototypeOf(regular._font) as { layout: (text: string, features?: string[]) => unknown };
  const layout = proto.layout;
  vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, text: string, features?: string[]) {
    seen.largest = Math.max(seen.largest, text.length);
    seen.chars += text.length;
    return layout.call(this, text, features);
  });
  return seen;
};

describe('no call to the shaper with more than MAX_SHAPED characters', () => {
  it('refuses, as an internal error, to shape more than MAX_SHAPED characters at once', () => {
    expect(() => book.measure(regular, 'a'.repeat(MAX_SHAPED + 1), 10)).toThrow(/internal error/);
    expect(book.measure(regular, 'a'.repeat(MAX_SHAPED), 10)).toBeGreaterThan(0);
  });

  it('breaks a short word and a 60,000-letter word in calls of at most MAX_SHAPED characters, at bounded cost', { timeout: 135_000 }, () => {
    const seen = largestShaped();
    const next = random(5);
    const word = Array.from({ length: 60_000 }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join('');
    const lines = breakLines([run(`Hallo ${word}`)], 475, options());
    expect(lines.length).toBeGreaterThan(500);
    expect(seen.largest).toBeLessThanOrEqual(MAX_SHAPED);
    expect(seen.chars).toBeLessThanOrEqual(15 * 60_000);
    // The bound on the work is the character count above; the time limit only has to leave room for slow machines.
  });

  it('breaks a paragraph on one line of 60,000 characters, with no limit on the width, in bounded calls', { timeout: 30_000 }, () => {
    const seen = largestShaped();
    const lines = breakLines([run(randomWords(9_000, random(6)))], Infinity, options());
    expect(lines.length).toBeGreaterThan(1);
    expect(seen.largest).toBeLessThanOrEqual(MAX_SHAPED);
  });

  it('cuts a no-break group of 150,000 characters at the line width, in bounded calls and work', () => {
    const seen = largestShaped();
    const group = 'a\u00a0'.repeat(75_000);
    const lines = breakLines([run(group)], 475, options());
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(475);
    expect(lines.map((l) => l.runs.map((r) => r.text).join('')).join('')).toBe(group);
    expect(seen.largest).toBeLessThanOrEqual(MAX_SHAPED);
    expect(seen.chars).toBeLessThanOrEqual(15 * 150_000);
  });
});

describe('variation selectors U+FE0E and U+FE0F', () => {
  const SHAPES = {
    'a run of 10,000 after one letter': (ch: string): string => `a${ch.repeat(10_000)}`,
    '10,000 pairs of a letter and a selector': (ch: string): string => `a${ch}`.repeat(10_000),
  };

  it('breaks 10,000 selectors into exactly the lines, and measures exactly the texts, of the text without them', () => {
    /** The lines, and the texts measured on the way, of a fresh font book. */
    const traced = (value: string): { lines: unknown; measured: string[] } => {
      const fresh = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') }]);
      const face = fresh.face('Inter', 400, false);
      const measured: string[] = [];
      const measure = fresh.measure.bind(fresh);
      vi.spyOn(fresh, 'measure').mockImplementation((f, text, size, features) => {
        measured.push(text);
        return measure(f, text, size, features);
      });
      const lines = breakLines([run(value, { face })], 475, options({ book: fresh, fallback: { face, size: 10 } }));
      return { lines: lines.map((line) => ({ texts: line.runs.map((r) => r.text), width: line.width, end: line.end })), measured };
    };
    for (const make of Object.values(SHAPES)) {
      const plain = traced(make(''));
      for (const selector of ['\ufe0f', '\ufe0e']) expect(traced(make(selector))).toEqual(plain);
    }
  });

  it('renders 10,000 selectors as the same bytes as the text without them', async () => {
    const documentOf = (value: string): Parameters<typeof render>[0] => ({
      meta: { title: 'Kosten', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
      style: { font: 'Inter', size: 10 },
      content: [paragraph([value])],
    });
    const fonts = [{ family: 'Inter', weight: 400 as const, style: 'normal' as const, data: loadFont('Inter-Regular.ttf') }];
    for (const make of Object.values(SHAPES)) {
      const plain = await render(documentOf(make('')), { fonts });
      for (const selector of ['\ufe0f', '\ufe0e']) expect((await render(documentOf(make(selector)), { fonts })).sha256).toBe(plain.sha256);
    }
  });

  it('removes selectors in time linear in the text', { timeout: 60_000 }, () => {
    const value = 'a\ufe0f'.repeat(1_000_000);
    const started = performance.now();
    expect(book.cleanText(value)).toBe('a'.repeat(1_000_000));
    // About 100 ms when this was written. Cleaning is one pass that calls nothing it could count, so the bound is a
    // fixed time, far above a machine ten times slower and under load: a pass that went over the rest of the text
    // for each selector would take hours for these two million characters.
    expect(performance.now() - started).toBeLessThan(10_000);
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

describe('remembered widths, least recently used first out', () => {
  it('keeps the widths in use and forgets the others once the keys pass the bound', () => {
    const small = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') }], {
      remember: 200,
    });
    const face = small.face('Inter', 400, false);
    const font = face._font as { layout: (text: string) => unknown };
    const layout = vi.spyOn(font, 'layout');
    small.measure(face, 'Abrechnung', 10);
    small.measure(face, 'Nebenkosten', 10);
    // Hundreds of other texts, far past the bound; 'Abrechnung' is used again all along.
    for (let i = 0; i < 300; i += 1) {
      small.measure(face, `Text ${i}`, 10);
      small.measure(face, 'Abrechnung', 10);
    }
    expect(layout).toHaveBeenCalledTimes(302);
    small.measure(face, 'Abrechnung', 10);
    expect(layout).toHaveBeenCalledTimes(302);
    // 'Nebenkosten' was not used again: it is shaped again.
    small.measure(face, 'Nebenkosten', 10);
    expect(layout).toHaveBeenCalledTimes(303);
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

  // A line 475 pt wide at 10 pt holds about 90 characters. Each distinct word is shaped once; each line is
  // shaped about twice, once as it stands and once with the next piece that no longer fits.
  it('shapes a 5,000-word paragraph about twice per line', { timeout: 40_000 }, () => {
    const count = countShaping();
    const lines = breakLines([run(randomWords(5000, random(1)))], 475, options());
    expect(lines.length).toBeGreaterThan(300);
    expect(count.calls).toBeLessThanOrEqual(2.5 * lines.length);
    expect(count.chars).toBeLessThanOrEqual(16 * 5000);
  });

  it('cuts a 2,000-character token with a number of shapings per line logarithmic in its length', () => {
    const count = countShaping();
    const next = random(2);
    const token = Array.from({ length: 2000 }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join('');
    const lines = breakLines([run(token)], 475, options());
    expect(lines.length).toBeGreaterThan(15);
    expect(count.calls).toBeLessThanOrEqual(2 * Math.log2(2000) * lines.length);
    expect(count.chars).toBeLessThanOrEqual(15 * 2000);
  });

  it('shapes a paragraph of 2,000 one-letter words about twice per line', () => {
    const count = countShaping();
    const next = random(3);
    const text = Array.from({ length: 2000 }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join(' ');
    const lines = breakLines([run(text)], 475, options());
    expect(lines.length).toBeGreaterThan(15);
    expect(count.calls).toBeLessThanOrEqual(2.5 * lines.length + 2 * 26);
    expect(count.chars).toBeLessThanOrEqual(6 * 2000);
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

describe('layout memory of the writer', () => {
  /** A font as the memory sees it: `layoutRun` on its prototype, as pdfkit has it, counting its calls. */
  const fakeFont = (result: (text: string) => unknown): { font: { layoutRun: (t: string, f?: string[]) => unknown }; calls: string[] } => {
    const calls: string[] = [];
    const proto = {
      layoutRun(text: string, features?: string[]): unknown {
        calls.push(`${text}|${JSON.stringify(features)}`);
        return result(text);
      },
    };
    return { font: Object.create(proto) as { layoutRun: (t: string, f?: string[]) => unknown }, calls };
  };
  const docWith = (font: unknown): PDFDocumentLike => ({ _font: font }) as unknown as PDFDocumentLike;
  type PDFDocumentLike = Parameters<LayoutMemory['install']>[0];
  const layout = (text: string): unknown => ({ glyphs: [text], positions: [] });

  it('gives the same layout again only for the same text and features of the same font', () => {
    const memory = new LayoutMemory();
    const a = fakeFont(layout);
    const b = fakeFont(layout);
    memory.install(docWith(a.font));
    memory.install(docWith(b.font));
    const first = a.font.layoutRun('Summe', ['tnum']);
    expect(a.font.layoutRun('Summe', ['tnum'])).toBe(first);
    expect(a.font.layoutRun('Summe', [])).not.toBe(first);
    expect(a.font.layoutRun('Summe')).not.toBe(first);
    expect(a.font.layoutRun('Summe!', ['tnum'])).not.toBe(first);
    expect(b.font.layoutRun('Summe', ['tnum'])).not.toBe(first);
    expect(a.calls).toEqual(['Summe|["tnum"]', 'Summe|[]', 'Summe|undefined', 'Summe!|["tnum"]']);
    memory.clear();
    // Back as pdfkit made it.
    expect(Object.hasOwn(a.font, 'layoutRun')).toBe(false);
    a.font.layoutRun('Summe!', ['tnum']);
    expect(a.calls).toHaveLength(5);
  });

  it('keeps the layout of a line over the space drawn after it', () => {
    const memory = new LayoutMemory();
    const a = fakeFont(layout);
    memory.install(docWith(a.font));
    const first = a.font.layoutRun('Summe der Kosten', []);
    a.font.layoutRun(' ', []);
    expect(a.font.layoutRun('Summe der Kosten', [])).toBe(first);
    a.font.layoutRun(' ', []);
    expect(a.calls).toEqual(['Summe der Kosten|[]', ' |[]', ' |[]']);
    memory.clear();
  });

  it('installs nothing, and throws nothing, when the font or its layoutRun is missing or unexpected', () => {
    const memory = new LayoutMemory();
    expect(() => memory.install(docWith(undefined))).not.toThrow();
    expect(() => memory.install(docWith(null))).not.toThrow();
    expect(() => memory.install(docWith({}))).not.toThrow();
    expect(() => memory.install(docWith({ layoutRun: 5 }))).not.toThrow();
    // A layout that does not look like fontkit's is never reused.
    const odd = fakeFont(() => 'not a layout');
    memory.install(docWith(odd.font));
    odd.font.layoutRun('a');
    odd.font.layoutRun('a');
    expect(odd.calls).toHaveLength(2);
    memory.clear();
  });
});

describe('writer with and without the layout memory', () => {
  const fonts = fontsOf().slice(0, 3);
  const document = {
    meta: { title: 'Abrechnung', author: 'Muster Verwaltung', lang: 'de', creationDate: '2026-12-01' },
    page: {
      width: 300,
      height: 260,
      margins: { top: 40, right: 20, bottom: 40, left: 20 },
      header: { content: [paragraph(['Abrechnung 2026, Seite ', pageNumber()], { align: 'right' })] },
      footer: { content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { italic: true })] },
    },
    style: { font: 'Inter', size: 9, lineHeight: 12, spaceAfter: 4 },
    content: [
      paragraph(['Sehr geehrte Frau Muster, ', { text: 'die Beträge', weight: 700 }, ' stehen in der Tabelle. ', randomWords(120, random(4))]),
      table({
        columns: [{ auto: true }, { fr: 1 }, { width: 60, align: 'right' }],
        header: [[paragraph(['Posten']), paragraph(['Beschreibung']), paragraph(['Betrag'])]],
        rows: Array.from({ length: 30 }, (_, i) => [
          paragraph([`${i + 1}`]),
          paragraph([randomWords(6, random(10 + i))]),
          paragraph([{ text: `${(i * 13.37).toFixed(2)} EUR`, features: ['tnum'] }]),
        ]),
      }),
      paragraph([{ text: 'Summe 401,10 EUR', weight: 700, features: ['tnum'] }]),
    ],
  };

  it('writes the same bytes with the memory off, and lays out each drawn text once with it on', { timeout: 30_000 }, async () => {
    const write = async (reuseLayouts: boolean): Promise<{ pdf: Uint8Array; layouts: number }> => {
      const fresh = new FontBook(fonts);
      const doc = validateDocument(structuredClone(document));
      const laidOut = paginate(doc, createLayoutContext(doc, fresh));
      const proto = Object.getPrototypeOf(fresh.face('Inter', 400, false)._font) as { layout: (...args: unknown[]) => unknown };
      const original = proto.layout;
      let layouts = 0;
      const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, ...args: unknown[]) {
        layouts += 1;
        return original.apply(this, args);
      });
      const pdf = await new PdfkitWriter({ reuseLayouts }).write(laidOut, { title: 't', author: 'a', lang: 'de', creationDate: '2026-12-01', producer: 'p' });
      spy.mockRestore();
      return { pdf, layouts };
    };
    const on = await write(true);
    const off = await write(false);
    expect(Buffer.from(on.pdf).equals(Buffer.from(off.pdf))).toBe(true);
    // Active on the pinned pdfkit: one layout per drawn text instead of three.
    expect(on.layouts).toBeGreaterThan(0);
    expect(on.layouts * 2).toBeLessThan(off.layouts);
  });

  it('lays out each drawn text once too when every line changes font for a fallback character', { timeout: 15_000 }, async () => {
    // U+2610 is in DejaVu Sans Mono only: each row draws Inter, the fallback face and Inter again.
    const mixed = {
      ...document,
      content: Array.from({ length: 60 }, (_, i) => paragraph([`\u2610 ${randomWords(3, random(40 + i))} \u2610 ${i}`])),
    };
    const write = async (reuseLayouts: boolean): Promise<{ pdf: Uint8Array; layouts: number; texts: number; faces: number }> => {
      const fresh = new FontBook(fontsOf(), { fallbackFonts: ['Mono'] });
      const doc = validateDocument(structuredClone(mixed));
      const laidOut = paginate(doc, createLayoutContext(doc, fresh));
      const items = laidOut.pages.flatMap((page) => page.items).filter((item) => item.kind === 'text');
      const proto = Object.getPrototypeOf(fresh.face('Inter', 400, false)._font) as { layout: (...args: unknown[]) => unknown };
      const original = proto.layout;
      let layouts = 0;
      const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, ...args: unknown[]) {
        layouts += 1;
        return original.apply(this, args);
      });
      const pdf = await new PdfkitWriter({ reuseLayouts }).write(laidOut, { title: 't', author: 'a', lang: 'de', creationDate: '2026-12-01', producer: 'p' });
      spy.mockRestore();
      return { pdf, layouts, texts: items.length, faces: new Set(items.map((item) => item.face.key)).size };
    };
    const on = await write(true);
    const off = await write(false);
    expect(on.faces).toBeGreaterThan(1);
    expect(Buffer.from(on.pdf).equals(Buffer.from(off.pdf))).toBe(true);
    // A change of font between two texts forgets nothing: each font remembers its own last layout.
    expect(on.layouts * 2).toBeLessThan(off.layouts);
    expect(on.layouts).toBeLessThanOrEqual(on.texts * 1.5);
  });
});

describe('the cost of choices', () => {
  const fonts = [
    { family: 'Inter', weight: 400 as const, style: 'normal' as const, data: loadFont('Inter-Regular.ttf') },
    { family: 'Inter', weight: 700 as const, style: 'normal' as const, data: loadFont('Inter-Bold.ttf') },
  ];
  const documentOf = (content: Block[]): DocumentNode => ({
    meta: { title: 'Formular', author: 'Example Author', lang: 'de', creationDate: '2026-12-10' },
    page: { ...A4, height: 14_400, margins: { top: mm(20), right: mm(20), bottom: mm(20), left: mm(20) } },
    style: { font: 'Inter', size: 9 },
    content,
  });
  /**
   * The calls to the shaper (fontkit's `layout`, on the prototype every face shares) in a whole render, and the
   * characters handed to it: in the layout, where text is measured and broken, and in the writer, where it is drawn.
   */
  const shaping = async (document: DocumentNode): Promise<{ calls: number; chars: number }> => {
    const proto = Object.getPrototypeOf(new FontBook(fonts).face('Inter', 400, false)._font) as { layout: (text: string, ...rest: unknown[]) => unknown };
    const layout = proto.layout;
    const count = { calls: 0, chars: 0 };
    const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, text: string, ...rest: unknown[]) {
      count.calls += 1;
      count.chars += text.length;
      return layout.call(this, text, ...rest);
    });
    try {
      await render(document, { fonts, limits: { maxPages: 2_000 }, rememberFonts: false });
    } finally {
      spy.mockRestore();
    }
    return count;
  };

  it('renders a form page of 8 fields with 8 choices each: it shapes at most 1.2 times the characters of the same text as paragraphs, and makes at most 1.2 times the shaping calls of one paragraph per label', { timeout: 120_000 }, async () => {
    const fields = ['Grund der Meldung', 'Betroffener Bereich', 'Schlüssel', 'Haustier', 'Zustand', 'Zählerstand', 'Rauchmelder', 'Rückmeldung'];
    const labels = ['Ja', 'Nein', 'Verloren', 'Gefunden', 'Keller', 'Dachboden', 'Briefkasten', 'Sonstiges'];
    const page = (field: (items: string[], f: number) => Block[]): DocumentNode =>
      documentOf(fields.flatMap((name, f): Block[] => [paragraph([name], { weight: 700 }), ...field(labels.map((label) => `${label} ${f + 1}`), f)]));
    const withChoices = await shaping(page((items, f) => [choices({ items: items.map((label, i) => ({ label: [label], checked: i === f })) })]));
    // The same text, each field's labels in one paragraph: the characters to compare with.
    const joined = await shaping(page((items) => [paragraph([items.join('   ')])]));
    // Each label a paragraph of its own, as one would write the form without choices: the texts to compare with. The
    // joined paragraphs are no measure of the calls, since they shape eight labels in one call.
    const perLabel = await shaping(page((items) => items.map((label) => paragraph([label]))));
    console.log(`a form page, shaped: choices ${JSON.stringify(withChoices)}, joined paragraphs ${JSON.stringify(joined)}, one paragraph per label ${JSON.stringify(perLabel)}`);
    expect(joined.chars).toBeGreaterThan(0);
    expect(withChoices.chars).toBeLessThanOrEqual(joined.chars * 1.2);
    expect(withChoices.calls).toBeLessThanOrEqual(perLabel.calls * 1.2);
  });

  it('renders 100 choices with labels of 200 characters with at most 1.7 times the shaping of the same labels as paragraphs', { timeout: 120_000 }, async () => {
    const next = random(156);
    const words = (): string => {
      let value = WORDS[Math.floor(next() * WORDS.length)]!;
      while (value.length < 200) value += ` ${WORDS[Math.floor(next() * WORDS.length)]!}`;
      return value.slice(0, 200).trim();
    };
    const labels = Array.from({ length: 100 }, words);
    const block = choices({ items: labels.map((label) => ({ label: [label] })) });
    // Each label wraps in the width right of its square, as the paragraphs do in the same width.
    const room = A4.width - mm(40) - mm(4) - mm(2);
    const paragraphs = labels.map((label) => paragraph([label], { spaceAfter: 0 }));
    const withChoices = await shaping(documentOf([block]));
    const plain = await shaping({ ...documentOf(paragraphs), page: { ...documentOf([]).page, width: room + mm(40) } });
    console.log(`100 choices of 200 characters: ${JSON.stringify(withChoices)}, as paragraphs ${JSON.stringify(plain)} shaped`);
    expect(plain.calls).toBeGreaterThan(0);
    // Above the paragraphs, which are only laid out: each label here wraps, so it is measured whole once to
    // find that it does not fit, then laid out in pieces. Before the writer drew the runs the layout shaped,
    // both documents also counted its shaping of the same drawn labels, about 20,000 characters each, which
    // diluted the ratio. In layout-only terms the old bound of 1.5 allowed about 1.8; the measured
    // layout-only ratio is 1.61, so 1.7 is the stricter of the two.
    expect(withChoices.chars).toBeLessThanOrEqual(plain.chars * 1.7);
    expect(withChoices.calls).toBeLessThanOrEqual(plain.calls * 1.5);
  });
});
