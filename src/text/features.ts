// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Which entries of a style's `features` a font has. The shaper (fontkit) passes over any other entry, so a text is
// shaped with only these and its glyphs are the same.

import type { Font } from 'fontkit';

/**
 * The tags fontkit 3.0.0 takes for a font with Apple layout tables (`morx`), each of which it maps to a setting of
 * those tables: its own list, which it does not export (`OTMapping`). For such a font it reads neither GSUB nor GPOS.
 * @internal
 */
export const APPLE_TAGS: ReadonlySet<string> = new Set([
  ...'rlig clig dlig hlig liga hist smcp pcap frac dnom numr afrc case ccmp cpct valt swsh cswh curs c2pc c2sc'.split(' '),
  ...'init fin2 medi med2 fin3 fina pkna half halt hkna vkna ital lnum onum mgrk calt vrt2 vert tnum pnum sups subs'.split(' '),
  ...'ordn pwid hwid qwid twid fwid palt trad smpl jp78 jp83 jp90 jp04 expt hojo nlck tnam ruby titl zero'.split(' '),
  ...Array.from({ length: 20 }, (_, i) => `ss${String(i + 1).padStart(2, '0')}`),
  ...Array.from({ length: 99 }, (_, i) => `cv${String(i + 1).padStart(2, '0')}`),
]);

/**
 * The feature tags of the font: those its GSUB and GPOS tables list, for whatever script, or `APPLE_TAGS` for a font
 * with Apple layout tables. Reads these tables, as shaping the first text in the font does, and takes the same ones:
 * a table that cannot be read counts as absent for both.
 */
export function tagsOf(font: Font): ReadonlySet<string> {
  if (font.morx) return APPLE_TAGS;
  const tags = new Set<string>();
  for (const table of [font.GSUB, font.GPOS]) {
    for (const { tag } of table?.featureList ?? []) tags.add(tag);
  }
  return tags;
}

/** The entries of `features` that are in `tags`, each once, in their order, as a new list. `checkpoint` may throw to stop. */
export function featuresOf(features: readonly string[], tags: ReadonlySet<string>, checkpoint: () => void): string[] {
  const own = new Set<string>();
  for (const feature of features) {
    checkpoint();
    if (tags.has(feature)) own.add(feature);
  }
  return [...own];
}

/**
 * What each font has of each list of `features` in one render. A list that is given is not changed. `of` is called only
 * for a font a text is being shaped in, or was: it reads the font's layout tables, as shaping does.
 */
export class FontFeatures {
  readonly #tags = new WeakMap<Font, ReadonlySet<string>>();
  readonly #own = new WeakMap<readonly string[], Map<Font, string[]>>();
  readonly #checkpoint: () => void;

  constructor(checkpoint: () => void = () => {}) {
    this.#checkpoint = checkpoint;
  }

  /** Whether the tags of the font are known. */
  knows(font: Font): boolean {
    return this.#tags.has(font);
  }

  /** The entries of `features` that the font has (see `featuresOf`). */
  of(font: Font, features: readonly string[]): string[] {
    if (features.length === 0) return [];
    let byFont = this.#own.get(features);
    if (byFont === undefined) {
      byFont = new Map();
      this.#own.set(features, byFont);
    }
    let own = byFont.get(font);
    if (own === undefined) {
      let tags = this.#tags.get(font);
      if (tags === undefined) {
        tags = tagsOf(font);
        this.#tags.set(font, tags);
      }
      own = featuresOf(features, tags, this.#checkpoint);
      byFont.set(font, own);
    }
    return own;
  }
}
