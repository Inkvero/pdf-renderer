// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fonts made at run time with a layout table (GPOS or GSUB) of the test's own, for the tests of the bounds on the
// lookup tables a font file may make: as many lookups, as wide coverages, as many class ranges and as many features as
// a test needs. A positioning lookup adds to the advance of the glyphs it covers, so that a lookup that is skipped
// shows in the output.

import { loadFont } from './fixtures.ts';
import { withTable } from './font-tables.ts';

/** The glyphs a coverage holds: a list of glyph numbers, or ranges of them (first and last, both included). */
export type CoverageSpec = { glyphs: readonly number[] } | { ranges: readonly (readonly [number, number])[] };

/** A single adjustment (GPOS lookup type 1, format 1): `xAdvance` font units more for every glyph of `coverage`. */
export interface SingleSpec {
  coverage: CoverageSpec;
  xAdvance: number;
}

/**
 * A pair adjustment by classes (GPOS lookup type 2, format 2): for a glyph of `coverage` followed by any glyph,
 * `xAdvance[c]` font units more for the first, `c` being its class by `classes` (ranges of first glyph, last glyph and
 * class, in this order; a glyph in none has class 0). The second glyph's class definition has no range.
 */
export interface PairClassSpec {
  pair: { coverage: CoverageSpec; classes: readonly (readonly [number, number, number])[]; xAdvance: readonly number[] };
}

/**
 * A chaining context of format 3 (GSUB lookup type 6): `backtrack` coverages (null for a missing one, an offset of
 * 0), `input` coverages, no lookahead and no lookups to apply.
 */
export interface ChainSpec {
  chain: { backtrack: readonly (CoverageSpec | null)[]; input: readonly CoverageSpec[] };
}

/**
 * Single substitutions (GSUB lookup type 1, format 1), one subtable each, in order: the glyph `delta` further for every
 * glyph of its coverage. A coverage may also be damaged: `{ offset }` points where the test says (outside the table,
 * say), `{ format }` is a coverage of a format that does not exist.
 */
export interface SubstSpec {
  subst: readonly { coverage: CoverageSpec | { offset: number } | { format: number }; delta: number }[];
}

export type LookupSpec = SingleSpec | PairClassSpec | ChainSpec | SubstSpec;

class Writer {
  readonly bytes: number[] = [];
  get at(): number {
    return this.bytes.length;
  }
  u16(value: number): void {
    this.bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  tag(value: string): void {
    for (let i = 0; i < 4; i += 1) this.bytes.push(value.charCodeAt(i));
  }
  /** Two bytes for an offset written later; returns where. */
  later(): number {
    const at = this.at;
    this.u16(0);
    return at;
  }
  /** Writes at `where` the offset of here from `base`, which must fit in 16 bits. */
  point(where: number, base: number): void {
    const offset = this.at - base;
    if (offset < 0 || offset > 0xffff) throw new Error(`an offset of ${offset} does not fit`);
    this.bytes[where] = offset >> 8;
    this.bytes[where + 1] = offset & 0xff;
  }
  coverage(coverage: CoverageSpec): void {
    if ('glyphs' in coverage) {
      this.u16(1);
      this.u16(coverage.glyphs.length);
      for (const id of coverage.glyphs) this.u16(id);
      return;
    }
    this.u16(2);
    this.u16(coverage.ranges.length);
    let index = 0;
    for (const [start, end] of coverage.ranges) {
      this.u16(start);
      this.u16(end);
      this.u16(index & 0xffff);
      index += end - start + 1;
    }
  }
  /** A class definition of format 2. */
  classes(ranges: readonly (readonly [number, number, number])[]): void {
    this.u16(2);
    this.u16(ranges.length);
    for (const [start, end, value] of ranges) {
      this.u16(start);
      this.u16(end);
      this.u16(value);
    }
  }
}

/** The lookup type of a spec in its table. */
const typeOf = (lookup: LookupSpec): number => ('pair' in lookup ? 2 : 'chain' in lookup ? 6 : 1);

/** The subtables of a lookup: one for each substitution of `subst`, else the lookup itself. */
const subtablesOf = (lookup: LookupSpec): LookupSpec[] =>
  'subst' in lookup ? lookup.subst.map((one) => ({ subst: [one] })) : [lookup];

/** One subtable: written here, its offsets from its own start. */
function subtable(w: Writer, lookup: LookupSpec): void {
  const start = w.at;
  if ('subst' in lookup) {
    const { coverage, delta } = lookup.subst[0]!;
    w.u16(1);
    if ('offset' in coverage) {
      w.u16(coverage.offset);
      w.u16(delta & 0xffff);
      return;
    }
    const coverageOffset = w.later();
    w.u16(delta & 0xffff);
    w.point(coverageOffset, start);
    if ('format' in coverage) {
      w.u16(coverage.format);
      w.u16(0);
    } else w.coverage(coverage);
    return;
  }
  if ('chain' in lookup) {
    const { backtrack, input } = lookup.chain;
    w.u16(3);
    w.u16(backtrack.length);
    const backtrackOffsets = backtrack.map(() => w.later());
    w.u16(input.length);
    const inputOffsets = input.map(() => w.later());
    w.u16(0);
    w.u16(0);
    backtrack.forEach((coverage, i) => {
      if (coverage === null) return;
      w.point(backtrackOffsets[i]!, start);
      w.coverage(coverage);
    });
    input.forEach((coverage, i) => {
      w.point(inputOffsets[i]!, start);
      w.coverage(coverage);
    });
    return;
  }
  if ('pair' in lookup) {
    const { coverage, classes, xAdvance } = lookup.pair;
    w.u16(2);
    const coverageOffset = w.later();
    // The value formats: an x advance for the first glyph, nothing for the second.
    w.u16(0x0004);
    w.u16(0);
    const first = w.later();
    const second = w.later();
    w.u16(xAdvance.length);
    w.u16(1);
    for (const value of xAdvance) w.u16(value & 0xffff);
    w.point(coverageOffset, start);
    w.coverage(coverage);
    w.point(first, start);
    w.classes(classes);
    w.point(second, start);
    w.classes([]);
    return;
  }
  w.u16(1);
  const coverageOffset = w.later();
  // The value format: an x advance only.
  w.u16(0x0004);
  w.u16(lookup.xAdvance & 0xffff);
  w.point(coverageOffset, start);
  w.coverage(lookup.coverage);
}

/**
 * A GPOS or GSUB table with the scripts `DFLT` and `latn`, each with every feature in its default language system, the
 * features in the order given (each naming lookups by their index), and the lookups, one subtable each.
 */
export function layoutTable(features: readonly { tag: string; lookups: readonly number[] }[], lookups: readonly LookupSpec[]): Uint8Array {
  const w = new Writer();
  w.u16(1);
  w.u16(0);
  const scriptList = w.later();
  const featureList = w.later();
  const lookupList = w.later();

  w.point(scriptList, 0);
  const scripts = w.at;
  w.u16(2);
  const records = ['DFLT', 'latn'].map((tag) => {
    w.tag(tag);
    return w.later();
  });
  for (const record of records) {
    w.point(record, scripts);
    const script = w.at;
    const defaultLangSys = w.later();
    w.u16(0);
    w.point(defaultLangSys, script);
    w.u16(0);
    w.u16(0xffff);
    w.u16(features.length);
    features.forEach((_, i) => w.u16(i));
  }

  w.point(featureList, 0);
  const featureStart = w.at;
  w.u16(features.length);
  const featureRecords = features.map(({ tag }) => {
    w.tag(tag);
    return w.later();
  });
  features.forEach(({ lookups: indexes }, i) => {
    w.point(featureRecords[i]!, featureStart);
    w.u16(0);
    w.u16(indexes.length);
    for (const index of indexes) w.u16(index);
  });

  w.point(lookupList, 0);
  const lookupStart = w.at;
  w.u16(lookups.length);
  const lookupRecords = lookups.map(() => w.later());
  lookups.forEach((lookup, i) => {
    w.point(lookupRecords[i]!, lookupStart);
    const start = w.at;
    const subtables = subtablesOf(lookup);
    w.u16(typeOf(lookup));
    w.u16(0);
    w.u16(subtables.length);
    const subtableOffsets = subtables.map(() => w.later());
    subtables.forEach((one, k) => {
      w.point(subtableOffsets[k]!, start);
      subtable(w, one);
    });
  });
  return new Uint8Array(w.bytes);
}

/** A GPOS table of single adjustments and pair adjustments (see `layoutTable`). */
export const gposTable = (features: readonly { tag: string; lookups: readonly number[] }[], lookups: readonly (SingleSpec | PairClassSpec)[]): Uint8Array =>
  layoutTable(features, lookups);

/** Inter Regular with the GPOS table given in place of its own (and so without its own kerning). */
export const interWithGpos = (features: readonly { tag: string; lookups: readonly number[] }[], lookups: readonly (SingleSpec | PairClassSpec)[]): Uint8Array =>
  withTable(loadFont('Inter-Regular.ttf'), 'GPOS', gposTable(features, lookups));

/** Inter Regular with the GSUB table given in place of its own (and so without its own ligatures and alternates). */
export const interWithGsub = (features: readonly { tag: string; lookups: readonly number[] }[], lookups: readonly (ChainSpec | SubstSpec)[]): Uint8Array =>
  withTable(loadFont('Inter-Regular.ttf'), 'GSUB', layoutTable(features, lookups));

/**
 * `count` different files of one font: the same tables, each with one more table of its own that no reader uses
 * (`Xnnn`), so that each is a file of its own to a font memory and to the lookup tables.
 */
export const copiesOf = (file: string, count: number): Uint8Array[] =>
  Array.from({ length: count }, (_, i) => withTable(loadFont(file), `X${String(i).padStart(3, '0')}`, new Uint8Array([i & 0xff, i >> 8, 0, 0])));
