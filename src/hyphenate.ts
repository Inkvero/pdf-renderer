// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import createHyphenator from 'hyphen/hyphen.js';
import de from 'hyphen/patterns/de-1996.js';
import enUs from 'hyphen/patterns/en-us.js';
import hr from 'hyphen/patterns/hr.js';
import tr from 'hyphen/patterns/tr.js';

/** Inserted by the hyphenator at each point; a private-use character that real words do not contain. */
const MARK = '';

const make = (patterns: unknown): ((text: string) => string) =>
  createHyphenator(patterns, { hyphenChar: MARK, html: false });

const hyphenators = new Map<string, (text: string) => string>([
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
