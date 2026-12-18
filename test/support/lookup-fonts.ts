// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fonts made at run time with a positioning table (GPOS) of the test's own, for the tests of the bounds on the lookup
// tables a font file may make: as many lookups, as wide coverages and as many features as a test needs, each lookup
// adding to the advance of the glyphs it covers, so that a lookup that is skipped shows in the output.

import { loadFont } from './fixtures.ts';
import { withTable } from './font-tables.ts';

/** The glyphs a coverage holds: a list of glyph numbers, or ranges of them (first and last, both included). */
export type CoverageSpec = { glyphs: readonly number[] } | { ranges: readonly (readonly [number, number])[] };

/** A single adjustment (GPOS lookup type 1, format 1): `xAdvance` font units more for every glyph of `coverage`. */
export interface LookupSpec {
  coverage: CoverageSpec;
  xAdvance: number;
}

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
}

/**
 * A GPOS table with the scripts `DFLT` and `latn`, each with every feature in its default language system, the
 * features in the order given (each naming lookups by their index), and the lookups.
 */
export function gposTable(features: readonly { tag: string; lookups: readonly number[] }[], lookups: readonly LookupSpec[]): Uint8Array {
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
  lookups.forEach(({ coverage, xAdvance }, i) => {
    w.point(lookupRecords[i]!, lookupStart);
    const lookup = w.at;
    w.u16(1);
    w.u16(0);
    w.u16(1);
    const subtableOffset = w.later();
    w.point(subtableOffset, lookup);
    const subtable = w.at;
    w.u16(1);
    const coverageOffset = w.later();
    // The value format: an x advance only.
    w.u16(0x0004);
    w.u16(xAdvance & 0xffff);
    w.point(coverageOffset, subtable);
    if ('glyphs' in coverage) {
      w.u16(1);
      w.u16(coverage.glyphs.length);
      for (const id of coverage.glyphs) w.u16(id);
    } else {
      w.u16(2);
      w.u16(coverage.ranges.length);
      let index = 0;
      for (const [start, end] of coverage.ranges) {
        w.u16(start);
        w.u16(end);
        w.u16(index & 0xffff);
        index += end - start + 1;
      }
    }
  });
  return new Uint8Array(w.bytes);
}

/** Inter Regular with the GPOS table given in place of its own (and so without its own kerning). */
export const interWithGpos = (features: readonly { tag: string; lookups: readonly number[] }[], lookups: readonly LookupSpec[]): Uint8Array =>
  withTable(loadFont('Inter-Regular.ttf'), 'GPOS', gposTable(features, lookups));

/**
 * `count` different files of one font: the same tables, each with one more table of its own that no reader uses
 * (`Xnnn`), so that each is a file of its own to a font memory and to the lookup tables.
 */
export const copiesOf = (file: string, count: number): Uint8Array[] =>
  Array.from({ length: count }, (_, i) => withTable(loadFont(file), `X${String(i).padStart(3, '0')}`, new Uint8Array([i & 0xff, i >> 8, 0, 0])));
