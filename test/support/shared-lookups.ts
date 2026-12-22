// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fonts made at run time with a GPOS (or GSUB) table whose one feature lists one lookup many times over, by as many
// entries of the lookup list, all naming that one lookup: a font library decodes each entry on its own. The lookup leaves
// the glyphs given as they are: it positions them with no value at all (value formats 0), sets each to itself, or names
// no lookup of its own.

import { loadFont } from './fixtures.ts';
import { withTable } from './font-tables.ts';

/**
 * The kind of the one subtable: single adjustment of one value for all glyphs (format 1) or of a value for each
 * (format 2), pair adjustment by glyph pairs (format 1) or by classes (format 2), a mark on a base (the last glyph the
 * mark), a context or a chained context by coverage (format 3) naming no lookup, a single adjustment for each glyph
 * behind an extension; in GSUB, a multiple or an alternate substitution of each glyph by itself.
 */
export type SharedKind = 'one' | 'single' | 'pairs' | 'classes' | 'markBase' | 'context' | 'chain' | 'extension' | 'multiple' | 'alternate';

/** The kinds that are GSUB lookups; the others are GPOS lookups. */
const SUBSTITUTIONS: ReadonlySet<SharedKind> = new Set(['multiple', 'alternate']);
/** The lookup type of each kind. */
const LOOKUP_TYPE: Readonly<Record<SharedKind, number>> = { one: 1, single: 1, pairs: 2, classes: 2, markBase: 4, context: 7, chain: 8, extension: 1, multiple: 2, alternate: 3 };

const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const tag = (value: string): number[] => [...value].map((character) => character.charCodeAt(0));
/** A coverage of format 1 over `glyphs`, ascending. */
const coverage = (glyphs: readonly number[]): number[] => u16(1, glyphs.length, ...glyphs);

/** The subtable of `kind` over `glyphs` (ascending), its offsets from its own start. */
function subtable(kind: SharedKind, glyphs: readonly number[]): number[] {
  if (kind === 'one') return [...u16(1, 6, 0), ...coverage(glyphs)];
  if (kind === 'multiple' || kind === 'alternate') {
    // Format 1: for each glyph a sequence (or a set of alternates) of itself alone.
    const head = 6 + 2 * glyphs.length;
    const offsets = glyphs.map((_, i) => head + 4 * i);
    return [...u16(1, head + 4 * glyphs.length, glyphs.length, ...offsets), ...glyphs.flatMap((id) => u16(1, id)), ...coverage(glyphs)];
  }
  if (kind === 'context') return [...u16(3, 1, 0, 8), ...coverage(glyphs)];
  if (kind === 'chain') return [...u16(3, 0, 1, 12, 0, 0), ...coverage(glyphs)];
  if (kind === 'markBase') {
    // The last glyph a mark of class 0, the others bases; every anchor at 0, 0.
    const marks = glyphs.slice(-1);
    const bases = glyphs.slice(0, -1);
    const anchor = u16(1, 0, 0);
    const markCoverage = 12;
    const baseCoverage = markCoverage + coverage(marks).length;
    const markArray = baseCoverage + coverage(bases).length;
    const baseArray = markArray + 4 + 2 + anchor.length;
    const baseOffsets = bases.map((_, i) => 2 + 2 * bases.length + anchor.length * i);
    return [
      ...u16(1, markCoverage, baseCoverage, 1, markArray, baseArray),
      ...coverage(marks),
      ...coverage(bases),
      ...u16(1, 0, 6),
      ...anchor,
      ...u16(bases.length, ...baseOffsets),
      ...bases.flatMap(() => anchor),
    ];
  }
  if (kind === 'single' || kind === 'extension') {
    // Format 2, value format 0, a record for each glyph: records of no bytes.
    const head = 8;
    return [...u16(2, head, 0, glyphs.length), ...coverage(glyphs)];
  }
  if (kind === 'pairs') {
    // Format 1, value formats 0 and 0: for each glyph a pair set of every glyph after it.
    const head = 10 + 2 * glyphs.length;
    const sets: number[][] = glyphs.map(() => u16(glyphs.length, ...glyphs));
    const coverageAt = head + sets.reduce((sum, set) => sum + set.length, 0);
    const offsets: number[] = [];
    let at = head;
    for (const set of sets) {
      offsets.push(at);
      at += set.length;
    }
    return [...u16(1, coverageAt, 0, 0, glyphs.length, ...offsets), ...sets.flat(), ...coverage(glyphs)];
  }
  // Format 2, value formats 0 and 0: each glyph a class of its own on both sides, records of no bytes.
  const classes = glyphs.length + 1;
  const head = 16;
  const classDef = [...u16(2, glyphs.length), ...glyphs.flatMap((id, i) => u16(id, id, i + 1))];
  const coverageAt = head;
  const classAt = coverageAt + coverage(glyphs).length;
  return [...u16(2, coverageAt, 0, 0, classAt, classAt, classes, classes), ...coverage(glyphs), ...classDef];
}

/**
 * A GPOS table (GSUB for a substitution): scripts DFLT and latn, the feature `kern` (`ccmp`) listing `entries` lookups,
 * each entry naming the one lookup; with `extension`, or for that kind, a lookup of the extension type that points to the
 * subtable.
 */
export function sharedLookupGpos(entries: number, kind: SharedKind, glyphs: readonly number[], extension = false): Uint8Array {
  const sorted = [...new Set(glyphs)].sort((a, b) => a - b);
  // Header, then the script list, the feature list and the lookup list.
  const langSys = u16(0, 0xffff, 1, 0);
  const script = [...u16(4, 0), ...langSys];
  const scriptList = [...u16(2), ...tag('DFLT'), ...u16(14), ...tag('latn'), ...u16(14 + script.length), ...script, ...script];
  const feature = u16(0, entries, ...Array.from({ length: entries }, (_, i) => i));
  const featureList = [...u16(1), ...tag(SUBSTITUTIONS.has(kind) ? 'ccmp' : 'kern'), ...u16(8), ...feature];
  const lookupAt = 2 + 2 * entries;
  if (lookupAt > 0xffff) throw new Error(`${entries} entries do not fit`);
  const type = LOOKUP_TYPE[kind];
  // An extension subtable: format 1, the type, and a 32-bit offset from its own start.
  const extended = extension || kind === 'extension';
  const lookup = extended ? [...u16(SUBSTITUTIONS.has(kind) ? 7 : 9, 0, 1, 8, 1, type, 0, 8), ...subtable(kind, sorted)] : [...u16(type, 0, 1, 8), ...subtable(kind, sorted)];
  const lookupList = [...u16(entries), ...Array.from({ length: entries }, () => u16(lookupAt)).flat(), ...lookup];
  const header = 10;
  return new Uint8Array([...u16(1, 0, header, header + scriptList.length, header + scriptList.length + featureList.length), ...scriptList, ...featureList, ...lookupList]);
}

/** Inter Regular with that table in place of its own. */
export const interWithSharedLookup = (entries: number, kind: SharedKind, glyphs: readonly number[], extension = false): Uint8Array =>
  withTable(loadFont('Inter-Regular.ttf'), SUBSTITUTIONS.has(kind) ? 'GSUB' : 'GPOS', sharedLookupGpos(entries, kind, glyphs, extension));
