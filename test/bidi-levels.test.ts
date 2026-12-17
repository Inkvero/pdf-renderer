// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The embedding levels of `src/vendor/bidi-js` beside a plain reference: the rules of UAX #9 one after the
// other, each written out on its own, for left-to-right paragraphs. The overrides LRO and RLO are left out, as in
// `bidi-conformance.test.ts`: they are refused where text enters. The characters that rule X9 removes stay in
// the text and are passed over (section 5.2), so every code unit has a level to compare.

import { describe, expect, it } from 'vitest';
import { vendoredLevels } from '../src/text/bidi-levels.ts';
import { MAX_BIDI_PARAGRAPH } from '../src/text/faces.ts';

/** The characters the texts are made of, by Bidi_Class. The brackets are of class ON. */
const CHARACTERS: Record<string, string> = {
  L: 'ab', R: '\u05d0\u05d1', AL: '\u0627\u0628', EN: '12', ES: '+-', ET: '$%', AN: '\u0661\u0662', CS: ',:',
  NSM: '\u0300\u05b0', BN: '\u00ad\u200b', B: '\n\u2029', S: '\t\u001f', WS: ' \u3000',
  ON: '!&()[]\u2329\u232a\u3008\u3009', LRE: '\u202a', RLE: '\u202b', PDF: '\u202c', LRI: '\u2066', RLI: '\u2067',
  FSI: '\u2068', PDI: '\u2069',
};
const CLASS_OF = new Map(Object.entries(CHARACTERS).flatMap(([name, characters]) => [...characters].map((c) => [c, name] as const)));
const EVERY = [...CLASS_OF.keys()];

/** The closing bracket of each opening one. */
const CLOSING = new Map([['(', ')'], ['[', ']'], ['\u2329', '\u232a'], ['\u3008', '\u3009']]);
const CLOSERS = new Set(CLOSING.values());
/** U+2329 and U+232A are canonically equivalent to U+3008 and U+3009. */
const canonical = (bracket: string): string => (bracket === '\u2329' ? '\u3008' : bracket === '\u232a' ? '\u3009' : bracket);

const oneOf = (...names: string[]): ((name: string | undefined) => boolean) => {
  const set = new Set(names);
  return (name) => name !== undefined && set.has(name);
};
const removed = oneOf('BN', 'LRE', 'RLE', 'PDF');
const initiator = oneOf('LRI', 'RLI', 'FSI');
const neutral = oneOf('B', 'S', 'WS', 'ON', 'LRI', 'RLI', 'FSI', 'PDI');
const trailing = oneOf('S', 'WS', 'B', 'LRI', 'RLI', 'FSI', 'PDI', 'BN', 'LRE', 'RLE', 'PDF');

/** The classes of one isolating run sequence after the rules W1 to W7 and N0 to N2, written into `classes`. */
const resolveSequence = (text: string, classes: string[], at: number[], embedding: 'L' | 'R', sos: 'L' | 'R', eos: 'L' | 'R'): void => {
  const t = at.map((i) => classes[i]!);
  const each = (name: (k: string) => boolean, change: (k: number) => void): void => {
    for (let k = 0; k < t.length; k += 1) if (name(t[k]!)) change(k);
  };
  /** The nearest class before or after `k` that `wanted` accepts. */
  const nearest = (k: number, step: 1 | -1, wanted: (name: string) => boolean): string | undefined => {
    for (let j = k + step; j >= 0 && j < t.length; j += step) if (wanted(t[j]!)) return t[j];
    return undefined;
  };
  const kept = (name: string): boolean => !removed(name);
  /** Gives the class `name` to the neighbours of `k` as far as `wanted` accepts them. */
  const spread = (k: number, name: string, wanted: (name: string) => boolean): void => {
    for (const step of [-1, 1]) for (let j = k + step; j >= 0 && j < t.length && wanted(t[j]!); j += step) t[j] = name;
  };

  // W1 to W7
  each(oneOf('NSM'), (k) => {
    const before = nearest(k, -1, kept) ?? sos;
    t[k] = initiator(before) || before === 'PDI' ? 'ON' : before;
  });
  each(oneOf('EN'), (k) => {
    if (nearest(k, -1, oneOf('L', 'R', 'AL')) === 'AL') t[k] = 'AN';
  });
  each(oneOf('AL'), (k) => {
    t[k] = 'R';
  });
  each(oneOf('ES', 'CS'), (k) => {
    const before = nearest(k, -1, kept);
    if (before !== nearest(k, 1, kept)) return;
    if (before === 'EN' || (before === 'AN' && t[k] === 'CS')) t[k] = before;
  });
  each(oneOf('EN'), (k) => spread(k, 'EN', oneOf('ET', 'BN', 'LRE', 'RLE', 'PDF')));
  each(oneOf('ES', 'CS', 'ET'), (k) => {
    t[k] = 'ON';
    spread(k, 'ON', removed);
  });
  each(oneOf('EN'), (k) => {
    if ((nearest(k, -1, oneOf('L', 'R')) ?? sos) === 'L') t[k] = 'L';
  });

  // BD16 and N0
  const strong = oneOf('L', 'R', 'EN', 'AN');
  const direction = (name: string): 'L' | 'R' => (name === 'L' ? 'L' : 'R');
  const open: number[] = [];
  const pairs: [number, number][] = [];
  for (let k = 0; k < t.length; k += 1) {
    const character = text[at[k]!]!;
    if (CLOSING.has(character)) {
      if (open.length === 63) break;
      open.push(k);
    } else if (CLOSERS.has(character)) {
      for (let j = open.length - 1; j >= 0; j -= 1) {
        if (CLOSING.get(canonical(text[at[open[j]!]!]!)) !== canonical(character)) continue;
        pairs.push([open[j]!, k]);
        open.length = j;
        break;
      }
    }
  }
  for (const pair of pairs.sort((a, b) => a[0] - b[0])) {
    const inside = t.slice(pair[0] + 1, pair[1]).filter(strong).map(direction);
    if (inside.length === 0) continue;
    const before = nearest(pair[0], -1, strong);
    const resolved = inside.includes(embedding) ? embedding : before === undefined ? sos : direction(before);
    for (const k of pair) t[k] = resolved;
    if (resolved === embedding) continue;
    for (const k of pair) {
      let next = k + 1;
      while (next < t.length && removed(t[next])) next += 1;
      if (next < t.length && CLASS_OF.get(text[at[next]!]!) === 'NSM') t[next] = resolved;
    }
  }

  // N1 and N2
  for (let k = 0; k < t.length; k += 1) {
    if (!neutral(t[k])) continue;
    let from = k;
    while (from > 0 && removed(t[from - 1])) from -= 1;
    let to = k + 1;
    while (to < t.length && (neutral(t[to]) || removed(t[to]))) to += 1;
    const before = from === 0 ? sos : direction(t[from - 1]!);
    const after = to === t.length ? eos : direction(t[to]!);
    t.fill(before === after ? before : embedding, from, to);
  }
  at.forEach((i, k) => {
    classes[i] = t[k]!;
  });
};

/** The levels of the paragraph of `text` from `start` up to `end`, written into `levels`. */
const resolveParagraph = (text: string, original: string[], start: number, end: number, levels: number[]): void => {
  const classes = [...original];
  /** The PDI that matches the isolate initiator at `i` (BD9), or `end`. */
  const matching = (i: number): number => {
    let depth = 1;
    for (let j = i + 1; j < end; j += 1) {
      if (initiator(original[j])) depth += 1;
      else if (original[j] === 'PDI' && --depth === 0) return j;
    }
    return end;
  };
  /** Whether the first strong character inside an FSI is right-to-left (P2, P3). */
  const startsRightToLeft = (i: number): boolean => {
    const close = matching(i);
    for (let j = i + 1; j < close; j += 1) {
      if (initiator(original[j])) j = matching(j);
      else if (original[j] === 'L') return false;
      else if (original[j] === 'R' || original[j] === 'AL') return true;
    }
    return false;
  };

  // X1 to X8
  const stack = [{ level: 0, isolate: -1 }];
  const top = () => stack[stack.length - 1]!;
  const openedBy = new Map<number, number>();
  let overflowIsolates = 0;
  let overflowEmbeddings = 0;
  let isolates = 0;
  for (let i = start; i < end; i += 1) {
    const name = original[i]!;
    levels[i] = top().level;
    if (name === 'LRE' || name === 'RLE' || initiator(name)) {
      const odd = name === 'RLE' || name === 'RLI' || (name === 'FSI' && startsRightToLeft(i));
      const level = top().level + ((top().level % 2 === 1) === odd ? 2 : 1);
      const fits = level <= 125 && overflowIsolates === 0 && overflowEmbeddings === 0;
      if (fits) stack.push({ level, isolate: initiator(name) ? i : -1 });
      if (initiator(name)) {
        if (fits) isolates += 1;
        else overflowIsolates += 1;
      } else if (!fits && overflowIsolates === 0) overflowEmbeddings += 1;
    } else if (name === 'PDI') {
      if (overflowIsolates > 0) overflowIsolates -= 1;
      else if (isolates > 0) {
        overflowEmbeddings = 0;
        while (top().isolate === -1) stack.pop();
        openedBy.set(i, stack.pop()!.isolate);
        isolates -= 1;
      }
      levels[i] = top().level;
    } else if (name === 'PDF' && overflowIsolates === 0) {
      if (overflowEmbeddings > 0) overflowEmbeddings -= 1;
      else if (top().isolate === -1 && stack.length > 1) stack.pop();
      levels[i] = top().level;
    } else if (name === 'B') levels[i] = 0;
  }

  // X9 and X10: the isolating run sequences (BD13)
  const sequences: number[][] = [];
  const sequenceOf = new Map<number, number[]>();
  const keptIndices: number[] = [];
  for (let i = start; i < end; i += 1) if (!removed(original[i])) keptIndices.push(i);
  keptIndices.forEach((i, k) => {
    const last = keptIndices[k - 1];
    let sequence: number[];
    if (last !== undefined && levels[last] === levels[i]) {
      sequence = sequenceOf.get(last)!;
      for (let j = last + 1; j < i; j += 1) sequence.push(j);
    } else if (openedBy.has(i)) sequence = sequenceOf.get(openedBy.get(i)!)!;
    else sequences.push((sequence = []));
    sequence.push(i);
    sequenceOf.set(i, sequence);
  });
  const explicit = [...levels];
  const side = (a: number, b: number): 'L' | 'R' => (Math.max(a, b) % 2 === 1 ? 'R' : 'L');
  for (const sequence of sequences) {
    const first = sequence[0]!;
    const last = sequence[sequence.length - 1]!;
    const level = explicit[first]!;
    const before = keptIndices[keptIndices.indexOf(first) - 1];
    const after = initiator(original[last]) ? undefined : keptIndices[keptIndices.indexOf(last) + 1];
    const sos = side(level, before === undefined ? 0 : explicit[before]!);
    const eos = side(level, after === undefined ? 0 : explicit[after]!);
    resolveSequence(text, classes, sequence, level % 2 === 1 ? 'R' : 'L', sos, eos);
  }

  // I1, I2 and L1
  for (let i = start; i < end; i += 1) {
    const name = classes[i]!;
    if (removed(name)) levels[i] = i === start ? 0 : levels[i - 1]!;
    else if (levels[i]! % 2 === 1) levels[i]! += name === 'R' ? 0 : 1;
    else levels[i]! += name === 'R' ? 1 : name === 'L' ? 0 : 2;
    if (i === end - 1 || original[i] === 'S' || original[i] === 'B') {
      for (let j = i; j >= start && trailing(original[j]); j -= 1) levels[j] = 0;
    }
  }
};

const referenceLevels = (text: string): number[] => {
  const classes = [...text].map((character) => CLASS_OF.get(character)!);
  const levels: number[] = [];
  for (let start = 0; start < text.length; ) {
    const separator = classes.indexOf('B', start);
    const end = separator === -1 ? text.length : separator + 1;
    resolveParagraph(text, classes, start, end, levels);
    start = end;
  }
  return levels;
};

const levelsOf = (text: string): Uint8Array => vendoredLevels.levels(text, () => {}) as Uint8Array;

/** Null when the levels are those of the reference, otherwise the text with both. */
const difference = (text: string): string | null => {
  const levels = levelsOf(text);
  const expected = referenceLevels(text);
  if (levels.length === expected.length && expected.every((level, i) => level === levels[i])) return null;
  return `${JSON.stringify(text).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}: ${levels.join(' ')}, not ${expected.join(' ')}`;
};

/** A seeded generator (mulberry32). */
const seeded = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
};

describe('the embedding levels of left-to-right paragraphs', () => {
  it('are those of the reference for every short text', { timeout: 60_000 }, () => {
    const alphabet = [...Object.values(CHARACTERS).map((characters) => characters[0]!), '(', ')'];
    const failures: string[] = [];
    const extend = (text: string, length: number): void => {
      for (const character of alphabet) {
        const longer = text + character;
        const why = difference(longer);
        if (why !== null) failures.push(why);
        if (length > 1) extend(longer, length - 1);
      }
    };
    extend('', 4);
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it('are those of the reference for generated texts of one and of several paragraphs', { timeout: 60_000 }, () => {
    const random = seeded(9);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const failures: string[] = [];
    let several = 0;
    for (let n = 0; n < 20_000; n += 1) {
      // Half of the texts draw from all characters, half from a few of them.
      const from = random() < 0.5 ? EVERY : Array.from({ length: 2 + Math.floor(random() * 5) }, () => pick(EVERY));
      const text = Array.from({ length: 1 + Math.floor(random() * 30) }, () => pick(from)).join('');
      if (/[\n\u2029]./su.test(text)) several += 1;
      const why = difference(text);
      if (why !== null) failures.push(why);
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(several).toBeGreaterThan(5_000);
  });

  it('are those of the reference for brackets and their canonical equivalents', { timeout: 60_000 }, () => {
    const failures: string[] = [];
    const brackets = [...CLOSING.keys(), ...CLOSERS];
    for (const open of brackets) {
      for (const close of brackets) {
        for (const inside of ['a', '\u05d0', '1', '\u05d0a', '[\u05d0', '\u05d0]']) {
          for (const text of [`\u05d0${open}${inside}${close}`, `\u202b${open}${inside}${close}\u0300\u202c!`, `a${open}${open}${inside}${close}1${close}\u05d0`]) {
            const why = difference(text);
            if (why !== null) failures.push(why);
          }
        }
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it('are computed for a long paragraph of every class', { timeout: 60_000 }, () => {
    for (const [name, characters] of Object.entries(CHARACTERS)) {
      // A paragraph of isolate initiators only is refused where text enters (`MAX_BIDI_NESTING`).
      if (initiator(name)) continue;
      const text = `\u05d0${characters}`.padEnd(MAX_BIDI_PARAGRAPH, characters);
      const started = performance.now();
      const levels = levelsOf(text);
      expect(performance.now() - started, name).toBeLessThan(1_500);
      expect(levels).toHaveLength(text.length);
    }
  });
});
