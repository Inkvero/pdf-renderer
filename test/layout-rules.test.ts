// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The bounds of text layout on fonts whose layout tables are built here, each at its bound and one past it: how deep
// lists of lookups may be nested, how many glyphs a run may have for its characters, and how often the tables of a
// font may refer to the same data.

import { afterEach, describe, expect, it } from 'vitest';
import { FontBook, fontMemory } from '../src/fonts.ts';
import { RenderError, clearMemory, paragraph, render } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { glyphOf, gposOfManyReads, gsubTable } from './support/font-build.ts';
import type { GsubLookup } from './support/font-build.ts';
import { withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');
const A = glyphOf(INTER, 0x61);
const B = glyphOf(INTER, 0x62);

const measured = (data: Uint8Array, text: string): number => {
  const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data }], { memory: fontMemory });
  return book.measure(book.face('Inter', 400, false), text, 10);
};

const refusal = (work: () => unknown): RenderError => {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected the layout to be refused');
};

/** Lookup 0 calls lookup 1, which calls lookup 2, ...: `levels` lists of lookups inside one another, the last a substitution. */
const nested = (levels: number): Uint8Array => {
  const lookups: GsubLookup[] = Array.from({ length: levels }, (_, i) => ({ chain: { glyph: A, call: i + 1 } }));
  lookups.push({ single: { glyph: A, to: B } });
  return withTable(INTER, 'GSUB', gsubTable(lookups));
};

/** Each `a` becomes `count` glyphs. */
const multiplied = (count: number): Uint8Array => withTable(INTER, 'GSUB', gsubTable([{ multiple: { glyph: A, into: Array.from({ length: count }, () => B) } }]));

afterEach(() => clearMemory());

describe('lookups that call lookups', () => {
  it('are laid out 16 lists deep', () => {
    // The substitution at the bottom is made: `a` is laid out as `b`.
    expect(measured(nested(16), 'a')).toBe(measured(INTER, 'b'));
  });

  it('are refused 17 lists deep', () => {
    expect(refusal(() => measured(nested(17), 'a')).message).toContain('its layout rules are nested more than 16 deep');
  });
});

describe('the glyphs a run is laid out in', () => {
  // Four characters: at most 16 x 4 + 64 = 128 glyphs.
  it('are 16 a character and 64 more', () => {
    expect(measured(multiplied(32), 'aaaa')).toBeCloseTo(measured(INTER, 'b'.repeat(128)), 6);
  });

  it('are refused one glyph past that', () => {
    expect(refusal(() => measured(multiplied(33), 'aaaa')).message).toContain('its layout rules make too many glyphs of a text');
  });
});

describe('the reads of the layout tables of a font', () => {
  const document: DocumentNode = {
    meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 10 },
    content: [paragraph(['Seeds and bulbs.'])],
  };

  it('are refused past the limit on reads of a table, and laid out within it', async () => {
    const font = (references: number): Uint8Array => withTable(INTER, 'GPOS', gposOfManyReads(references, 30_000));
    await render(document, { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: font(1) }] });
    const error = await render(document, { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: font(2_000) }] }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).message).toContain('its tables refer to the same data too often');
  });
});
