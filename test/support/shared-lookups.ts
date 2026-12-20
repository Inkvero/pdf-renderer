// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fonts made at run time with a GPOS table whose kerning feature lists one lookup many times over, by as many entries of
// the lookup list, all naming that one lookup: a font library decodes each entry on its own. The lookup positions the
// glyphs given with no value at all (value formats 0), in one of three kinds of subtable.

import { loadFont } from './fixtures.ts';
import { withTable } from './font-tables.ts';

/**
 * The kind of the one subtable: single adjustment of one value for all glyphs (format 1) or of a value for each
 * (format 2), pair adjustment by glyph pairs (format 1) or by classes (format 2).
 */
export type SharedKind = 'one' | 'single' | 'pairs' | 'classes';

const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const tag = (value: string): number[] => [...value].map((character) => character.charCodeAt(0));
/** A coverage of format 1 over `glyphs`, ascending. */
const coverage = (glyphs: readonly number[]): number[] => u16(1, glyphs.length, ...glyphs);

/** The subtable of `kind` over `glyphs` (ascending), its offsets from its own start. */
function subtable(kind: SharedKind, glyphs: readonly number[]): number[] {
  if (kind === 'one') return [...u16(1, 6, 0), ...coverage(glyphs)];
  if (kind === 'single') {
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
 * A GPOS table: scripts DFLT and latn, the feature `kern` listing `entries` lookups, each entry naming the one lookup;
 * with `extension`, a lookup of type 9 that points to the subtable.
 */
export function sharedLookupGpos(entries: number, kind: SharedKind, glyphs: readonly number[], extension = false): Uint8Array {
  const sorted = [...new Set(glyphs)].sort((a, b) => a - b);
  // Header, then the script list, the feature list and the lookup list.
  const langSys = u16(0, 0xffff, 1, 0);
  const script = [...u16(4, 0), ...langSys];
  const scriptList = [...u16(2), ...tag('DFLT'), ...u16(14), ...tag('latn'), ...u16(14 + script.length), ...script, ...script];
  const feature = u16(0, entries, ...Array.from({ length: entries }, (_, i) => i));
  const featureList = [...u16(1), ...tag('kern'), ...u16(8), ...feature];
  const lookupAt = 2 + 2 * entries;
  if (lookupAt > 0xffff) throw new Error(`${entries} entries do not fit`);
  const type = kind === 'one' || kind === 'single' ? 1 : 2;
  // An extension subtable: format 1, the type, and a 32-bit offset from its own start.
  const lookup = extension ? [...u16(9, 0, 1, 8, 1, type, 0, 8), ...subtable(kind, sorted)] : [...u16(type, 0, 1, 8), ...subtable(kind, sorted)];
  const lookupList = [...u16(entries), ...Array.from({ length: entries }, () => u16(lookupAt)).flat(), ...lookup];
  const header = 10;
  return new Uint8Array([...u16(1, 0, header, header + scriptList.length, header + scriptList.length + featureList.length), ...scriptList, ...featureList, ...lookupList]);
}

/** Inter Regular with that GPOS table in place of its own. */
export const interWithSharedLookup = (entries: number, kind: SharedKind, glyphs: readonly number[], extension = false): Uint8Array =>
  withTable(loadFont('Inter-Regular.ttf'), 'GPOS', sharedLookupGpos(entries, kind, glyphs, extension));
