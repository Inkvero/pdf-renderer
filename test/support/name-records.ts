// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Name tables made at run time: `count` records of one name, each in a language of its own (Unicode platform, so that
// the font library names each language by its numbers), or each a name of its own from 256 on (named features).

import { loadFont } from './fixtures.ts';
import { withTable } from './font-tables.ts';

const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);

/** A name table of format 0: records of `languages`, one each, or of names from 256 on; every string the same two characters. */
export function nameTable(count: number, kind: 'languages' | 'names'): Uint8Array {
  const records = Array.from({ length: count }, (_, i) => (kind === 'languages' ? u16(0, 3, i + 1, 1, 4, 0) : u16(3, 1, 0x409, 256 + i, 4, 0)));
  const stringsAt = 6 + 12 * count;
  return new Uint8Array([...u16(0, count, stringsAt), ...records.flat(), ...u16(0x41, 0x42)]);
}

/** Inter Regular with that name table in place of its own. */
export const interWithNames = (count: number, kind: 'languages' | 'names'): Uint8Array => withTable(loadFont('Inter-Regular.ttf'), 'name', nameTable(count, kind));
