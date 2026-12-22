// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The rules a glyph is checked against before it is first used, each at its bound (passes) and one past it (refused):
// the outlines of TrueType glyphs and of glyphs put together from parts, the programs of CFF glyphs, and the number
// of kerning tables. The glyphs are built here, byte by byte.

import { describe, expect, it } from 'vitest';
import { CAPS } from '../src/font-limits.ts';
import { walkCharstring, walkOutline } from '../src/font-program.ts';
import type { CffTable, Outline } from '../src/font-program.ts';
import { RenderError, paragraph, render } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { withTable, withTablesRenamed } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const MORE = 32;

/** A `glyf` table of the glyphs given, each 4-byte aligned, and its offsets. */
const glyf = (glyphs: readonly Uint8Array[]): { bytes: Uint8Array; offsets: number[] } => {
  const offsets = [0];
  for (const glyph of glyphs) offsets.push(offsets.at(-1)! + ((glyph.length + 3) & ~3));
  const bytes = new Uint8Array(offsets.at(-1)!);
  glyphs.forEach((glyph, i) => bytes.set(glyph, offsets[i]!));
  return { bytes, offsets };
};

/** A simple glyph of `contours` contours whose last ends at point `points - 1` (the points themselves left out). */
const simple = (contours: number, points: number): Uint8Array => {
  const out = Buffer.alloc(10 + 2 * contours);
  out.writeInt16BE(contours, 0);
  for (let c = 0; c < contours; c += 1) out.writeUInt16BE(c === contours - 1 ? points - 1 : c, 10 + 2 * c);
  return out;
};

/** A glyph put together from `parts`, each at an offset of bytes. */
const composite = (parts: readonly number[]): Uint8Array => {
  const out = Buffer.alloc(10 + 6 * parts.length);
  out.writeInt16BE(-1, 0);
  parts.forEach((part, i) => {
    out.writeUInt16BE(i < parts.length - 1 ? MORE : 0, 10 + 6 * i);
    out.writeUInt16BE(part, 12 + 6 * i);
  });
  return out;
};

const outline = (glyphs: readonly Uint8Array[], glyph = 0): number | string => {
  const { bytes, offsets } = glyf(glyphs);
  return walkOutline(bytes, offsets, glyphs.length, glyph, new Map<number, Outline | undefined>());
};

/** Glyph 0 put together from glyph 1, itself from glyph 2, and so on: `levels` levels of parts above a simple glyph. */
const nested = (levels: number): Uint8Array[] => [...Array.from({ length: levels }, (_, i) => composite([i + 1])), simple(1, 3)];

describe('a TrueType glyph', () => {
  it('has at most 150,000,000 points times contours', () => {
    expect(CAPS.pointsTimesContours).toBe(150_000_000);
    expect(outline([simple(10_000, 15_000)])).toBe(0);
    expect(outline([simple(10_000, 15_001)])).toBe('a glyph has too many points and contours');
  });

  it('is put together from parts at most 16 levels deep', () => {
    expect(outline(nested(16))).toBe(0);
    expect(outline(nested(17))).toBe('the parts of a glyph are nested more than 16 deep');
  });

  it('is put together from parts with at most 65,535 points together, repeats counted', () => {
    expect(outline([composite([1, 2, 2]), simple(1, 65_533), simple(1, 1)])).toBe(0);
    expect(outline([composite([1, 2, 2, 2]), simple(1, 65_533), simple(1, 1)])).toBe('the parts of a glyph have more than 65535 points together');
  });

  it('is put together from parts that are in the font and do not lead back to it', () => {
    expect(outline([composite([1]), simple(1, 3)])).toBe(0);
    expect(outline([composite([2]), simple(1, 3)])).toBe('a glyph has a part that is not in the font');
    expect(outline([composite([1]), composite([0])])).toBe('the parts of a glyph lead back to it');
  });
});

/** CFF number operands: small integers as one byte. */
const n = (value: number): number[] => {
  if (value < -107 || value > 107) throw new Error('only small numbers');
  return [value + 139];
};

/** A `CFF ` table as the guard sees it: charstrings, global subroutines, all in `bytes`. */
const cff = (programs: readonly number[][], globals: readonly number[][] = []): { table: CffTable; bytes: Uint8Array } => {
  const spans = (list: readonly number[][], from: number): { offset: number; length: number }[] => {
    let at = from;
    return list.map((program) => {
      const span = { offset: at, length: program.length };
      at += program.length;
      return span;
    });
  };
  const all = [...programs, ...globals];
  const bytes = new Uint8Array(all.flat());
  const CharStrings = spans(programs, 0);
  const globalSubrIndex = spans(globals, CharStrings.reduce((sum, span) => sum + span.length, 0));
  return { table: { topDict: { CharStrings }, globalSubrIndex, privateDictForGlyph: () => ({ Subrs: [] }) }, bytes };
};

const program = (code: number[], globals: number[][] = []): number | string => {
  const { table, bytes } = cff([code], globals);
  return walkCharstring(table, bytes, 0);
};

/** Global subroutines each calling the next, `depth` of them; the first is called as number -107 with 107 as the bias. */
const calls = (depth: number): number[][] => Array.from({ length: depth }, (_, i) => (i < depth - 1 ? [...n(i + 1 - 107), 29, 11] : [11]));

describe('a CFF glyph program', () => {
  it('draws, hints, calls, returns and ends, and uses no other operator', () => {
    expect(program([...n(10), ...n(10), 21, ...n(5), ...n(5), 5, 14])).toBe(3);
    expect(program([...n(0), 2, 14])).toBe('a glyph uses an operator that does not draw');
    expect(program([...n(0), 12, 0, 14])).toBe('a glyph uses an operator that does not draw');
  });

  it('holds at most 48 operands at once', () => {
    expect(program([...Array.from({ length: 48 }, () => 139), 14])).toBe(0);
    expect(program([...Array.from({ length: 49 }, () => 139), 14])).toBe('a glyph has more than 48 operands at once');
  });

  it('calls subroutines at most 10 deep', () => {
    expect(program([...n(-107), 29, 14], calls(10))).toBe(0);
    expect(program([...n(-107), 29, 14], calls(11))).toBe('a glyph nests more than 10 subroutines');
  });

  it('runs at most 65,536 operators', () => {
    expect(program([...Array.from({ length: 65_535 }, () => 1), 14])).toBe(0);
    expect(program([...Array.from({ length: 65_536 }, () => 1), 14])).toBe('a glyph has more than 65536 operators');
  });
});

describe('the kerning tables of a font', () => {
  const INTER = loadFont('Inter-Regular.ttf');
  const document: DocumentNode = {
    meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 10 },
    content: [paragraph(['AVATAR WAVE'])],
  };
  /** A `kern` table of `count` empty pair tables. */
  const kern = (count: number): Uint8Array => {
    const out = Buffer.alloc(4 + 14 * count);
    out.writeUInt16BE(count, 2);
    for (let i = 0; i < count; i += 1) {
      out.writeUInt16BE(14, 4 + 14 * i + 2);
      out.writeUInt16BE(1, 4 + 14 * i + 4);
    }
    return out;
  };
  // Without its GPOS table, the font is kerned with its `kern` table.
  const font = (count: number): Uint8Array => withTable(withTablesRenamed(INTER, ['GPOS']), 'kern', kern(count));

  it('are at most 64', async () => {
    await render(document, { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: font(64) }] });
    const error = await render(document, { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: font(65) }] }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).message).toContain('it has more than 64 kerning tables');
  });
});
