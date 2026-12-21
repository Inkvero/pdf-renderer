// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The counted reader against the font library's own: every table of the fonts in `test/fonts` reads the same through
// both. The private members of the font library the reader and the glyph checks stand on are pinned. Fonts shared by
// renders count against the clock of the render that uses them: one render's time limit never stops another's, cold
// or warm.

import { afterEach, describe, expect, it } from 'vitest';
import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { FontBook, KNOWN_FONT_FIELDS, fontMemory } from '../src/fonts.ts';
import { RenderError, clearMemory, paragraph, render } from '../src/index.ts';
import type { DocumentNode, FontInput } from '../src/index.ts';
import { gposOfManyReads } from './support/font-build.ts';
import { withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const FILES = ['Inter-Regular.ttf', 'Inter-Bold.ttf', 'DejaVuSansMono.ttf'];

/** The value as plain data: lazily read arrays read out, typed arrays as arrays, the readers and functions left out. */
const plain = (value: unknown, seen = new Set<unknown>()): unknown => {
  if (value === null || typeof value !== 'object') return typeof value === 'function' ? undefined : value;
  if (seen.has(value)) return '[seen]';
  seen.add(value);
  try {
    if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>);
    const lazy = value as { toArray?: () => unknown[] };
    if (typeof lazy.toArray === 'function') return lazy.toArray().map((item) => plain(item, seen));
    if (Array.isArray(value)) return value.map((item) => plain(item, seen));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === 'stream' || key === 'parent' || key === '_font') continue;
      out[key] = plain(item, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
};

const input = (file: string): FontInput => ({ family: 'Test', weight: 400, style: 'normal', data: loadFont(file) });

afterEach(() => clearMemory());

describe('the counted reader', () => {
  for (const file of FILES) {
    it(`reads every table of ${file} as the font library does`, () => {
      const book = new FontBook([input(file)], { memory: fontMemory });
      const guarded = book.face('Test', 400, false)._font as Font & Record<string, unknown>;
      const library = fontkit.create(Buffer.from(loadFont(file))) as Font & Record<string, unknown>;
      const tags = Object.keys((guarded as unknown as { directory: { tables: object } }).directory.tables);
      expect(tags.length).toBeGreaterThan(8);
      for (const tag of tags) expect(plain(guarded[tag]), tag).toEqual(plain(library[tag]));
      expect(plain(guarded.head)).toHaveProperty('unitsPerEm', library.head && (library.head as { unitsPerEm: number }).unitsPerEm);
      expect(JSON.stringify(plain(guarded.cmap)).length).toBeGreaterThan(1_000);
      if (tags.includes('GSUB')) expect((plain(guarded.GSUB) as { lookupList: unknown[] }).lookupList.length).toBeGreaterThan(0);
    });
  }
});

describe('the members of the font library the guard stands on', () => {
  it('are where fontkit 3.0.0 has them', () => {
    const font = fontkit.create(Buffer.from(loadFont('Inter-Regular.ttf'))) as unknown as Record<string, unknown>;
    const prototype = Object.getPrototypeOf(font) as Record<string, unknown>;
    for (const method of ['_getTableStream', '_decodeTable', '_getBaseGlyph', '_getGlyphForCharacters', 'getGlyph', 'layout', 'glyphForCodePoint']) {
      expect(typeof prototype[method], method).toBe('function');
      expect(Object.hasOwn(font, method), method).toBe(false);
    }
    expect(Object.keys(font).sort()).toEqual([...KNOWN_FONT_FIELDS].sort());
    expect(font.stream).toHaveProperty('buffer');
    expect(font.directory).toHaveProperty('tables');
    for (const cache of ['_glyphs', '_glyphsByCharacters', '_tables']) expect(font[cache]).toEqual({});
  });
});

describe('two renders on one font with different time limits', () => {
  const document = (lines: number): DocumentNode => ({
    meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 10 },
    content: Array.from({ length: lines }, (_, i) => paragraph([`Line ${i}: seeds, bulbs and tools, ready to plant in spring.`])),
  });
  const fonts: FontInput[] = [{ family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') }];

  for (const warm of [false, true]) {
    it(`stop only the render whose limit passed (${warm ? 'warm' : 'cold'})`, { timeout: 60_000 }, async () => {
      if (warm) await render(document(1), { fonts });
      const alone = await render(document(200), { fonts, rememberFonts: false });
      const [short, long] = await Promise.allSettled([render(document(2_000), { fonts, timeoutMs: 1, limits: { maxPages: 1_000, maxItems: 100_000 } }), render(document(200), { fonts })]);
      expect(short.status).toBe('rejected');
      expect(((short as PromiseRejectedResult).reason as RenderError).code).toBe('TIMEOUT');
      expect(long.status).toBe('fulfilled');
      expect((long as PromiseFulfilledResult<{ sha256: string }>).value.sha256).toBe(alone.sha256);
      // And the font still serves a render after the one that was stopped.
      expect((await render(document(200), { fonts })).sha256).toBe(alone.sha256);
    });
  }
});

describe('a table refused when it is read outside a render', () => {
  it('is refused to whoever reads it, and again by the next render', async () => {
    const data = withTable(loadFont('Inter-Regular.ttf'), 'GPOS', gposOfManyReads(40, 1_000));
    const font: FontInput = { family: 'Inter', weight: 400, style: 'normal', data };
    const book = new FontBook([font], { memory: fontMemory });
    const outside = book.face('Inter', 400, false)._font as unknown as { directory: { tables: Record<string, unknown> }; _decodeTable: (table: unknown) => unknown };
    // The refusal reaches whoever reads the table, and nothing is kept of it as an answer.
    const read = (): unknown => outside._decodeTable(outside.directory.tables.GPOS);
    expect(read).toThrow(RenderError);
    expect(read).toThrow('its tables refer to the same data too often');
    const document: DocumentNode = {
      meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
      page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
      style: { font: 'Inter', size: 10 },
      content: [paragraph(['Seeds and bulbs.'])],
    };
    const error = await render(document, { fonts: [font] }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).message).toContain('its tables refer to the same data too often');
  });
});
