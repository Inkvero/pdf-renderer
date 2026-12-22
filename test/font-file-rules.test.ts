// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The form a font file must have before the font library reads it, each rule at its bound (passes) and one past it
// (refused): the kinds of file, the table directory, the tables read, the sizes the tables give each other, and the
// unpacked size of a WOFF file. The files are built here from the repository's Inter.

import { Inflate } from 'pako';
import { describe, expect, it, vi } from 'vitest';
import { COLOUR_REFUSED, FontRefusal, readContainer, WOFF2_REFUSED } from '../src/font-file.ts';
import { RenderError, clearMemory, paragraph, render, text } from '../src/index.ts';
import type { DocumentNode, FontInput } from '../src/index.ts';
import { glyphCount, glyphOffsets, withTables, woff, zeros } from './support/font-build.ts';
import { tableOf, withTable, withTablesRenamed } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');

class TooLarge extends Error {}

/** What `readContainer` says of the file: the tags it keeps, or why it refuses it. */
const read = (data: Uint8Array, room = Number.MAX_SAFE_INTEGER): string[] | string => {
  try {
    return [...readContainer(data, room, () => new TooLarge('too large'), () => {}).kept].sort();
  } catch (error) {
    if (error instanceof TooLarge) return 'too large';
    if (error instanceof FontRefusal) return error.message;
    throw error;
  }
};

const refused = (data: Uint8Array, room?: number): string => {
  const found = read(data, room);
  expect(typeof found).toBe('string');
  return found as string;
};

const signed = (tag: string, data = INTER): Uint8Array => {
  const out = new Uint8Array(data);
  for (let i = 0; i < 4; i += 1) out[i] = tag.charCodeAt(i);
  return out;
};

/** Inter with tables of tags no render reads added until it has `count` tables. */
const withTableCount = (count: number): Uint8Array => {
  const now = new DataView(INTER.buffer, INTER.byteOffset).getUint16(4);
  const extra: Record<string, Uint8Array> = {};
  for (let i = 0; i < count - now; i += 1) extra[`z${String(i).padStart(3, '0')}`] = zeros(4);
  return withTables(INTER, extra);
};

/** The font with `bytes` written into its table `tag` at `at`. */
const patched = (font: Uint8Array, tag: string, at: number, bytes: number[]): Uint8Array => {
  const table = tableOf(font, tag);
  table.set(bytes, at);
  return withTable(font, tag, table);
};

const u16 = (value: number): number[] => [(value >> 8) & 0xff, value & 0xff];

describe('the kind of a font file', () => {
  it('is TrueType (00010000 or true), OpenType (OTTO) or WOFF', () => {
    for (const data of [INTER, signed('true'), woff(INTER)]) expect(read(data)).toContain('glyf');
    // The signature alone says nothing of the outlines: they are checked on their own.
    expect(read(signed('OTTO'))).toContain('glyf');
  });

  it('is nothing else: no collection, no WOFF2, no other kind', () => {
    expect(refused(signed('ttcf'))).toBe('font collection');
    expect(refused(signed('wOF2'))).toBe(WOFF2_REFUSED);
    expect(refused(signed('abcd'))).toContain('not a TrueType or OpenType file');
    expect(refused(INTER.subarray(0, 11))).toContain('too short');
  });
});

describe('the table directory', () => {
  it('lists at most 64 tables', () => {
    expect(read(withTableCount(64))).toContain('glyf');
    expect(refused(withTableCount(65))).toBe('more than 64 tables');
  });

  it('lists each table once, inside the file, with no two kept tables overlapping', () => {
    const data = new Uint8Array(INTER);
    const view = new DataView(data.buffer);
    const count = view.getUint16(4);
    const entry = (tag: string): number => {
      for (let at = 12; at < 12 + 16 * count; at += 16) if (String.fromCharCode(...data.subarray(at, at + 4)) === tag) return at;
      throw new Error(tag);
    };
    const past = new Uint8Array(data);
    new DataView(past.buffer).setUint32(entry('glyf') + 12, data.length);
    expect(refused(past)).toBe('the table "glyf" passes the end of the file');
    const overlapping = new Uint8Array(data);
    new DataView(overlapping.buffer).setUint32(entry('hmtx') + 8, view.getUint32(entry('glyf') + 8));
    expect(refused(overlapping)).toContain('overlaps another');
    const twice = new Uint8Array(data);
    twice.set(data.subarray(entry('glyf'), entry('glyf') + 4), entry('hmtx'));
    expect(refused(twice)).toBe('a table is listed twice');
  });

  it('keeps the tables a render reads and leaves the others out', () => {
    const kept = read(withTables(INTER, { zzzz: zeros(8), sbix: zeros(8), CPAL: zeros(8), COLR: zeros(0) })) as string[];
    expect(kept.filter((tag) => ['zzzz', 'sbix', 'COLR', 'CPAL'].includes(tag))).toEqual([]);
  });

  it('has no colour glyphs (COLR and CPAL together): a colour font is refused, in a WOFF file too', () => {
    const coloured = withTables(INTER, { COLR: zeros(14), CPAL: zeros(12) });
    expect(refused(coloured)).toBe(COLOUR_REFUSED);
    expect(refused(woff(coloured))).toBe(COLOUR_REFUSED);
  });

  it('reads a font with one of the colour tables alone, and leaves that table out', () => {
    const alone: Record<string, Uint8Array>[] = [{ COLR: zeros(14) }, { CPAL: zeros(12) }, { COLR: zeros(14), CPAL: zeros(0) }];
    for (const tables of alone) {
      const kept = read(withTables(INTER, tables)) as string[];
      expect(kept).toContain('glyf');
      expect(kept.filter((tag) => ['COLR', 'CPAL'].includes(tag))).toEqual([]);
    }
  });

  it('has outlines in one form that is read', () => {
    expect(refused(withTable(INTER, 'CFF ', zeros(8)))).toBe('it has outlines in two forms');
    expect(refused(withTablesRenamed(INTER, ['glyf']))).toBe('it has no outlines that are read');
    expect(refused(withTable(INTER, 'CFF2', zeros(8)))).toBe('the outlines are in a form that is not read (CFF2)');
  });
});

describe('the sizes the tables give each other', () => {
  it('have a grid of at least 1 unit', () => {
    expect(read(patched(INTER, 'head', 18, u16(1)))).toContain('glyf');
    expect(refused(patched(INTER, 'head', 18, u16(0)))).toBe('the units of its grid are 0');
  });

  it('have head of 54 bytes, hhea of 36 and maxp of 32 (6 for CFF outlines)', () => {
    for (const [tag, length] of [
      ['head', 54],
      ['hhea', 36],
      ['maxp', 32],
    ] as const) {
      expect(read(withTable(INTER, tag, tableOf(INTER, tag).subarray(0, length)))).toContain('glyf');
      expect(refused(withTable(INTER, tag, tableOf(INTER, tag).subarray(0, length - 1)))).toBe(`the table "${tag}" is missing or too short`);
    }
  });

  it('give at most as many widths as glyphs', () => {
    const glyphs = glyphCount(INTER);
    expect(read(patched(INTER, 'hhea', 34, u16(glyphs)))).toContain('glyf');
    expect(refused(patched(INTER, 'hhea', 34, u16(glyphs + 1)))).toBe('it has more widths than glyphs');
  });

  it('give glyph offsets that ascend and end inside the outlines', () => {
    const offsets = glyphOffsets(INTER);
    const long = tableOf(INTER, 'head').readInt16BE(50) === 1;
    const loca = tableOf(INTER, 'loca');
    const write = (table: Buffer, index: number, value: number): void => void (long ? table.writeUInt32BE(value, 4 * index) : table.writeUInt16BE(value / 2, 2 * index));
    const glyf = tableOf(INTER, 'glyf').length;
    const ending = (value: number): Uint8Array => {
      const table = Buffer.from(loca);
      write(table, offsets.length - 1, value);
      return withTable(INTER, 'loca', table);
    };
    expect(offsets.at(-1)).toBeLessThanOrEqual(glyf);
    expect(read(ending(glyf - (glyf % 2)))).toContain('glyf');
    expect(refused(ending(glyf + 2))).toBe('its glyph offsets pass the end of the outlines');
    const falling = Buffer.from(loca);
    write(falling, 2, offsets[1]! - 2);
    expect(refused(withTable(INTER, 'loca', falling))).toBe('its glyph offsets do not ascend');
  });
});

describe('a WOFF file', () => {
  const file = woff(INTER);
  const unpacked = (): number => {
    const data = readContainer(file, Number.MAX_SAFE_INTEGER, () => new Error('too large'), () => {}).data;
    return data.length;
  };

  it('unpacks within the room the input has left, and not a byte past it', () => {
    const size = unpacked();
    expect(read(file, size)).toContain('glyf');
    expect(read(file, size - 1)).toBe('too large');
  });

  it('has tables whose packed size is at most their size', () => {
    const data = new Uint8Array(file);
    const view = new DataView(data.buffer);
    // The first table's packed size made larger than its size.
    view.setUint32(44 + 8, view.getUint32(44 + 12) + 1);
    expect(refused(data)).toMatch(/has the wrong size|passes the end of the file/);
  });

  /** The file with the directory entry of its table `tag` given to `change`, and the entry's place in the file. */
  const withEntry = (tag: string, change: (view: DataView, entry: number, data: Uint8Array) => void): Uint8Array => {
    const data = new Uint8Array(file);
    const view = new DataView(data.buffer);
    for (let i = 0; i < view.getUint16(12); i += 1) {
      const entry = 44 + 20 * i;
      if (String.fromCharCode(...data.subarray(entry, entry + 4)) === tag) change(view, entry, data);
    }
    return data;
  };

  it('has deflated tables that unpack to exactly their size, and not a byte more', () => {
    // glyf is deflated in the file: its size given 4 bytes short of what it unpacks to.
    const short = withEntry('glyf', (view, entry) => {
      expect(view.getUint32(entry + 8)).toBeLessThan(view.getUint32(entry + 12));
      view.setUint32(entry + 12, view.getUint32(entry + 12) - 4);
    });
    expect(refused(short)).toBe('the table "glyf" has the wrong size');
  });

  it('has each stored table inside the file, to its last byte', () => {
    // head is stored as it is (its packed size is its size): placed so that it ends one byte past the file, and at its end.
    const placed = (past: number): Uint8Array =>
      withEntry('head', (view, entry, data) => {
        expect(view.getUint32(entry + 8)).toBe(view.getUint32(entry + 12));
        view.setUint32(entry + 4, data.length - view.getUint32(entry + 8) + past);
      });
    expect(refused(placed(1))).toBe('the table "head" passes the end of the file');
    expect(read(placed(0))).not.toBe('the table "head" passes the end of the file');
  });

  const note: DocumentNode = {
    meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 10 },
    content: [paragraph(['Seeds and ', text('bulbs', { weight: 700 }), '.'])],
  };
  /** The outcome of a render of the note: its page count, or the code and details it rejects with. */
  const outcome = async (fonts: FontInput[], maxInputBytes: number, rememberFonts = true): Promise<unknown> =>
    render(fonts.length > 1 ? note : { ...note, content: [paragraph(['Seeds.'])] }, { fonts, limits: { maxInputBytes }, rememberFonts }).then(
      (done) => done.pageCount,
      (error: unknown) => (error instanceof RenderError ? [error.code, error.details] : error),
    );

  it('counts against maxInputBytes by its size as passed', async () => {
    const fonts: FontInput[] = [{ family: 'Inter', weight: 400, style: 'normal', data: file }];
    expect(await outcome(fonts, unpacked() - 1)).toBe(1);
    expect(file.length * 2).toBeLessThan(unpacked());
  });

  describe('with the other WOFF files of the render', () => {
    // Inter whose outlines end in 4,000,000 bytes no glyph reaches: they pack to little, and unpack to their size.
    const padded = new Uint8Array(tableOf(INTER, 'glyf').length + 4_000_000);
    padded.set(tableOf(INTER, 'glyf'));
    const large = woff(withTable(INTER, 'glyf', padded));
    const size = readContainer(large, Number.MAX_SAFE_INTEGER, () => new Error('too large'), () => {}).data.length;
    const faces = (data: Uint8Array): FontInput[] => [
      { family: 'Inter', weight: 400, style: 'normal', data },
      { family: 'Inter', weight: 700, style: 'normal', data },
    ];

    for (const rememberFonts of [true, false]) {
      it(`unpacks to at most 4 times maxInputBytes, all together (${rememberFonts ? 'kept across renders' : 'read in each render'})`, async () => {
        // Two faces of the same file: it unpacks to twice its size in the render.
        expect(size % 2).toBe(0);
        expect(large.length * 2).toBeLessThan(size / 2);
        expect(await outcome(faces(large), size / 2, rememberFonts)).toBe(1);
        clearMemory();
        const [code, details] = (await outcome(faces(large), size / 2 - 1, rememberFonts)) as [string, { limit: string; value: number }];
        expect([code, details.limit]).toEqual(['LIMIT_EXCEEDED', 'maxFontTables']);
        // The value is the bound passed: 4 times maxInputBytes.
        expect(details.value).toBe(4 * (size / 2 - 1));
        clearMemory();
      });
    }

    it('unpacks within that bound before anything is unpacked', async () => {
      // One face: 4 times maxInputBytes is 4 bytes short of what its tables declare.
      const inflated = vi.spyOn(Inflate.prototype, 'push');
      const [code, details] = (await outcome(faces(large).slice(0, 1), size / 4 - 1, false)) as [string, { limit: string }];
      expect([code, details.limit]).toEqual(['LIMIT_EXCEEDED', 'maxFontTables']);
      expect(inflated).not.toHaveBeenCalled();
      inflated.mockRestore();
    });

    it('unpacks a further file only within what the files before it left of that bound', async () => {
      const inflated = vi.spyOn(Inflate.prototype, 'push');
      expect(await outcome(faces(large).slice(0, 1), size / 2, false)).toBe(1);
      const once = inflated.mock.calls.length;
      expect(once).toBeGreaterThan(0);
      inflated.mockClear();
      // The second file's tables declare 4 bytes more than the first left: it is refused before it is unpacked.
      const [code, details] = (await outcome(faces(large), size / 2 - 1, false)) as [string, { limit: string }];
      expect([code, details.limit]).toEqual(['LIMIT_EXCEEDED', 'maxFontTables']);
      expect(inflated.mock.calls.length).toBe(once);
      inflated.mockRestore();
    });
  });
});
