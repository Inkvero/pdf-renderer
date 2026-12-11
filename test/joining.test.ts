// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The joining type the shaper gives every letter and mark of the Hebrew and Arabic blocks, entry by entry against
// Unicode 13's (test/fixtures/unicode/joining-13.txt, written by scripts/make-joining-table.mjs from ArabicShaping.txt
// and DerivedGeneralCategory.txt of the Unicode Character Database 13.0.0). In a paragraph with right-to-left text a
// letter is accepted only where the two agree; every other letter is refused. No mark may differ.

import { readFileSync } from 'node:fs';
import { ArabicShaper } from 'fontkit/shapers/ArabicShaper';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { acceptedRightToLeft, checkRightToLeft } from '../src/text/faces.ts';

const source = readFileSync(new URL('./fixtures/unicode/joining-13.txt', import.meta.url), 'utf8');
const table = source
  .split('\n')
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((line) => {
    const [codePoint, category, joining] = line.split(';') as [string, string, string];
    return { c: Number.parseInt(codePoint, 16), category, joining };
  });
const hex = (c: number): string => `U+${c.toString(16).toUpperCase().padStart(4, '0')}`;

/** The shaper's joining type of a code point, from the forms it assigns between two dual-joining U+0628: D (or C), R, L, U, T. */
const font = { hasGlyphForCodePoint: () => true, glyphForCodePoint: () => ({ id: 0 }) };
const shaperJoining = (c: number): string => {
  const glyphs = [0x0628, c, 0x0628].map((codePoint) => ({ codePoints: [codePoint], features: {} as Record<string, boolean> }));
  ArabicShaper.assignFeatures({ font }, glyphs);
  const [before, at, after] = glyphs.map((glyph) => glyph.features) as [Record<string, boolean>, Record<string, boolean>, Record<string, boolean>];
  if (at.medi) return 'D';
  if (at.fina) return 'R';
  if (at.init) return 'L';
  return before.init && after.fina ? 'T' : 'U';
};
/** Join_Causing (C: tatweel) joins as a dual-joining letter does. */
const same = (unicode: string, shaper: string): boolean => (unicode === 'C' ? 'D' : unicode) === shaper;

/** The reason a paragraph with right-to-left text refuses a character for, or undefined when it is accepted. */
const refusal = (c: number): string | undefined => {
  try {
    checkRightToLeft(`ד ${String.fromCodePoint(c)}`, 'content[0]');
    return undefined;
  } catch (error) {
    if (error instanceof RenderError) return (error.details as { reason?: string }).reason ?? error.code;
    throw error;
  }
};

describe('joining types against Unicode 13', () => {
  it('holds every accepted letter and mark of the Hebrew and Arabic blocks, from the named Unicode 13.0.0 files', () => {
    expect(source).toContain('ArabicShaping-13.0.0.txt          sha256 ce96627d4fc91b4fd886c409caeb9b76cf7bd345e12f05c6701add7f233f6437');
    expect(source).toContain('DerivedGeneralCategory-13.0.0.txt sha256 4502f0969e4e6558c4b4c6ca4c23dad70b863d61dd3d5eed1a62a6c3c99fd570');
    expect(table.filter((row) => row.category.startsWith('L'))).toHaveLength(271);
    expect(table.filter((row) => row.category.startsWith('M'))).toHaveLength(147);
    const listed = new Set(table.map((row) => row.c));
    const accepted: number[] = [];
    for (let c = 0x0590; c <= 0x08ff; c += 1) {
      const ch = String.fromCodePoint(c);
      if (/[\p{L}\p{M}]/u.test(ch) && (acceptedRightToLeft(ch) || refusal(c) === 'joining not supported')) accepted.push(c);
    }
    expect(accepted.map(hex)).toEqual([...listed].map(hex));
  });

  it("accepts a letter only where the shaper's joining type is Unicode 13's, and no mark differs", () => {
    const wrong: string[] = [];
    for (const row of table) {
      const shaper = shaperJoining(row.c);
      const agrees = same(row.joining, shaper);
      const reason = refusal(row.c);
      if (row.category.startsWith('M')) {
        if (!agrees) wrong.push(`mark ${hex(row.c)}: Unicode 13 ${row.joining}, shaper ${shaper}`);
        if (reason !== undefined) wrong.push(`mark ${hex(row.c)} refused (${reason})`);
      } else if (agrees ? reason !== undefined : reason !== 'joining not supported') {
        wrong.push(`letter ${hex(row.c)}: Unicode 13 ${row.joining}, shaper ${shaper}, ${reason === undefined ? 'accepted' : `refused (${reason})`}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
