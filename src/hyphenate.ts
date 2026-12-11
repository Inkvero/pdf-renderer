// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import createHyphenator from 'hyphen/hyphen.js';
import de from 'hyphen/patterns/de-1996.js';
import enUs from 'hyphen/patterns/en-us.js';
import hr from 'hyphen/patterns/hr.js';
import tr from 'hyphen/patterns/tr.js';

// The hyphenators below are made once per process and shared by every render, including renders that run
// at the same time. That cannot change a result: each call is synchronous and complete, the points of a
// word depend only on the word and the patterns, and what a hyphenator remembers (its cache of words, made
// anew after `RENEW_AFTER` code units, with a private copy of the exceptions) only saves work.

/**
 * Inserted by the hyphenator at each point; a private-use character that real words do not contain. Text that
 * holds it is refused only when it is drawn, after its lines are broken, so a word with it can still reach
 * `hyphenationPoints`, which gives it no points.
 */
const MARK = '';

/**
 * Code units of words a hyphenator is given before it is made anew. The package remembers every word it has
 * hyphenated, and its markers, for as long as the hyphenator lives; making a hyphenator takes microseconds,
 * so starting afresh keeps that memory to a few hundred kilobytes per language.
 */
const RENEW_AFTER = 20_000;

/** Pattern data as the package ships it: levels, a trie, and optional exceptions (markers by word). */
type Patterns = [unknown, unknown, Record<string, number[]>?];

/**
 * A hyphenator for `patterns` that is made anew after `RENEW_AFTER` code units of words. Each hyphenator
 * gets its own copy of the exceptions, taken when this module loads: the package adds every word it
 * hyphenates to the exceptions object it is given, which would otherwise be the shared pattern data.
 */
const make = (patterns: unknown): ((word: string) => string) => {
  const [levels, trie, exceptions] = patterns as Patterns;
  const original = exceptions ? { ...exceptions } : undefined;
  const create = (): ((text: string) => string) =>
    createHyphenator([levels, trie, original ? { ...original } : undefined], { hyphenChar: MARK, html: false });
  let hyphenate = create();
  let given = 0;
  return (word) => {
    given += word.length;
    if (given > RENEW_AFTER) {
      hyphenate = create();
      given = word.length;
    }
    return hyphenate(word);
  };
};

const hyphenators = new Map<string, (word: string) => string>([
  ['de', make(de)],
  ['en', make(enUs)],
  ['tr', make(tr)],
  // The hyphen package has no Bosnian patterns; Bosnian uses the Croatian ones.
  ['bs', make(hr)],
]);

/**
 * Lower case that keeps every UTF-16 offset in place. The hyphenator lower-cases words itself, and a
 * character whose lower case is longer (U+0130 becomes `i` plus a combining dot) would shift its points.
 */
const lowerInPlace = (word: string, lang: string): string => {
  let out = '';
  for (const ch of word) {
    const lower = lang === 'tr' ? ch.toLocaleLowerCase('tr') : ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch.toLowerCase().slice(0, ch.length);
  }
  return out;
};

/**
 * Ascending UTF-16 offsets into `word` after which a hyphen may be inserted. The language is matched by
 * its primary subtag (`de-AT` uses `de`); a language without patterns gives `[]`.
 */
export function hyphenationPoints(word: string, lang: string): number[] {
  const primary = lang.split('-')[0]!.toLowerCase();
  const hyphenate = hyphenators.get(primary);
  if (!hyphenate || word === '' || word.includes(MARK)) return [];
  const marked = hyphenate(lowerInPlace(word, primary));
  const points: number[] = [];
  let offset = 0;
  for (let i = 0; i < marked.length; i += 1) {
    if (marked[i] === MARK) {
      if (offset > 0 && offset < word.length) points.push(offset);
    } else {
      offset += 1;
    }
  }
  return points;
}
