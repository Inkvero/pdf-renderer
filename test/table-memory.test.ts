// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What the font library holds of a font's tables, counted where it is made: the four places it is made at (a table as
// decoded, an item of a lazy list, an item of an unbounded list, the value of a lazy pointer), each counted once, by the
// size of what is made; and the last run a font object's layout engine keeps.

import * as fontkit from 'fontkit';
import { OTProcessor } from 'fontkit/shapers/DefaultShaper';
import * as r from 'restructure';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TABLE_SIZES as S } from '../src/font-limits.ts';
import { FontOwner, FontSession, TableReader } from '../src/font-reader.ts';
import { FontBook, fingerprint } from '../src/fonts.ts';
import { RenderError, clearMemory, render } from '../src/index.ts';
import type { DocumentNode, FontInput } from '../src/index.ts';
import { TABLE_CODE, walk } from '../src/table-memory.ts';
import { manyGlyphsFont } from './support/cff-font.ts';
import { glyphOf } from './support/font-build.ts';
import { morxInsertingReordering, morxLigature, morxTable, withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';
import { interWithCmap, interWithVariations } from './support/cmap-records.ts';
import { interWithSharedLookup, type SharedKind } from './support/shared-lookups.ts';

const INTER = loadFont('Inter-Regular.ttf');

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

/** What V8 holds for an array of `n` items pushed one by one, as the model has it. */
const pushed = (n: number): number => {
  let capacity = 0;
  while (capacity < n) capacity = Math.floor(1.5 * (capacity + 1)) + 16;
  return S.array + S.slot * capacity;
};
const structOf = (fields: number): number => S.struct + (fields > 0 ? S.structFields + S.slot * (fields + 2) : 0);

/** A reader of `bytes`, for a font owner of its own, inside a session of its own. */
const readerOf = (bytes: Uint8Array, tag = 'GSUB'): { reader: TableReader; owner: FontOwner; session: FontSession } => {
  const session = new FontSession(8_000_000);
  const owner = new FontOwner();
  session.adopt(owner, 'Test');
  return { reader: new TableReader(owner, tag, bytes), owner, session };
};

/** A lazy list of `length` items of `type` over a reader, met by a walk (which gives it its door), and what each later step charges. */
const lazyList = (
  type: unknown,
  length: number,
  bytes = new Uint8Array(4 * length + 16),
): { list: { get(index: number): unknown; toArray(): unknown[] }; charged: () => number; session: FontSession } => {
  const { reader, owner, session } = readerOf(bytes);
  const list = session.enter(() => new r.LazyArray(type, length).decode(reader));
  session.enter(() => walk({ list }, undefined, reader));
  let before = owner.charge;
  return {
    list,
    session,
    charged: () => {
      const now = owner.charge - before;
      before = owner.charge;
      return now;
    },
  };
};

describe('the four places the font library makes what it holds of a table', () => {
  it('rests on the restructure and fontkit code it was written for', () => {
    const code = (fn: unknown): string => fingerprint(Function.prototype.toString.call(fn));
    const font = fontkit.create(Buffer.from(INTER)) as unknown as { GPOS: { lookupList: object }; cmap: { tables: object[] } };
    const lookupList = font.GPOS.lookupList as { type: object; get: unknown };
    expect(code(lookupList.get)).toBe(TABLE_CODE['LazyArrayValue.get']);
    let struct = Object.getPrototypeOf((lookupList.type as { type: object }).type) as Record<string, unknown> & { constructor: { name: string } };
    if (struct.constructor.name === 'VersionedStruct') {
      expect(code(struct.decode)).toBe(TABLE_CODE['VersionedStruct.decode']);
      struct = Object.getPrototypeOf(struct) as typeof struct;
    }
    expect([code(struct._setup), code(struct._parseFields), code(struct.decode)]).toEqual([TABLE_CODE['Struct._setup'], TABLE_CODE['Struct._parseFields'], TABLE_CODE['Struct.decode']]);
    expect(code(Object.getOwnPropertyDescriptor(font.cmap.tables[0], 'table')!.get)).toBe(TABLE_CODE['Pointer.lazyValue']);
    // A ligature subtable: a state machine, whose tables are unbounded lists.
    const morx = fontkit.create(Buffer.from(withTable(INTER, 'morx', morxLigature(1, 2, 3)))) as unknown as { morx: object };
    const accessor = findObject(morx.morx, (o) => typeof (o as { getItem?: unknown }).getItem === 'function');
    expect(code((accessor as { getItem: unknown }).getItem)).toBe(TABLE_CODE['UnboundedArrayAccessor.getItem']);
  });

  it('reads the clock of the render as it walks a table of many objects, not only once it has walked it', () => {
    const clock: number[] = [];
    const session = new FontSession(8_000_000, () => {
      clock.push(clock.length);
      if (clock.length === 3) throw new Error('time is up');
    });
    const owner = new FontOwner();
    session.adopt(owner, 'Test');
    const reader = new TableReader(owner, 'GSUB', new Uint8Array(16));
    // 100,000 objects of one field: the walk stops at the third reading of the clock, before it is done.
    const table = { items: Array.from({ length: 100_000 }, (_, i) => ({ i })) };
    const counted = vi.spyOn(TableReader.prototype, 'holdTable');
    expect(() => session.enter(() => walk(table, undefined, reader))).toThrow('time is up');
    const walked = counted.mock.calls.reduce((sum, [, steps]) => sum + steps, 0);
    expect(clock).toEqual([0, 1, 2]);
    expect(walked).toBeLessThan(10_000);
  });

  it('reads the clock of the render for the objects a table makes, as for the numbers read of it', () => {
    const clock: number[] = [];
    const session = new FontSession(8_000_000, () => void clock.push(clock.length));
    const owner = new FontOwner();
    session.adopt(owner, 'Test');
    const reader = new TableReader(owner, 'GSUB', new Uint8Array(16));
    session.enter(() => reader.holdTable(100, 1_000));
    expect(clock).toEqual([]);
    session.enter(() => reader.holdTable(100, 1_000));
    expect(clock).toEqual([0]);
  });

  it('counts an item of a lazy list the first time it is decoded, with the slots its cache grows by, and never again', () => {
    const { list, charged } = lazyList(r.uint16, 3000);
    list.get(0);
    expect(charged()).toBe(S.cache + S.slot * 17);
    list.get(0);
    expect(charged()).toBe(0);
    list.get(10);
    expect(charged()).toBe(0);
    // Past the capacity, within the gap: grown to 1.5 times the index and 16 slots.
    list.get(1000);
    expect(charged()).toBe(S.slot * (1517 - 17));
    list.get(1023);
    expect(charged()).toBe(0);
    // A fresh list first asked at 1,000 and at 1,023.
    const other = lazyList(r.uint16, 3000);
    other.list.get(1000);
    expect(other.charged()).toBe(S.cache + S.slot * 1517);
    // Far past its capacity: a dictionary, then an entry an item.
    const far = lazyList(r.uint16, 3000);
    far.list.get(1500);
    expect(far.charged()).toBe(S.dictionary);
    far.list.get(1600);
    expect(far.charged()).toBe(S.dictionaryEntry);
  });

  it('counts each item by the type that made it, and the items `toArray` decodes as `get` does', () => {
    const pair = new r.Struct({ first: r.uint16, second: r.uint16 });
    const { list, charged } = lazyList(pair, 10);
    list.toArray();
    expect(charged()).toBe(S.cache + S.slot * 17 + 10 * structOf(2));
    list.toArray();
    expect(charged()).toBe(0);
  });

  it('counts a table as decoded once, however often it is asked for', () => {
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: INTER }], {});
    const font = book.face('Inter', 400, false)._font as unknown as { hhea: object; _tables: Record<string, unknown> };
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    void book.session.enter(() => font.hhea);
    expect(held).toHaveBeenCalledTimes(1);
    // hhea: a struct of 13 numbers.
    expect(held.mock.calls[0]![0]).toBe(structOf(13));
    void book.session.enter(() => font.hhea);
    expect(held).toHaveBeenCalledTimes(1);
  });

  it('counts an item of an unbounded list (morx) the first time it is decoded, and the state machine of each subtable with the table', () => {
    const data = withTable(INTER, 'morx', morxTable([], glyphOf(INTER, 0x61), glyphOf(INTER, 0x62)));
    const book = new FontBook([{ family: 'M', weight: 400, style: 'normal', data }], {});
    const font = book.face('M', 400, false)._font as unknown as { layout(text: string): { glyphs: unknown[] }; morx: object };
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    book.session.enter(() => font.morx);
    // Walked alone, the table as decoded is its charge less the one subtable's state machine.
    const alone = fontkit.create(Buffer.from(data)) as unknown as { morx: object };
    expect(held.mock.calls[0]![0]).toBe(walk(alone.morx, undefined, undefined).bytes + S.stateMachine);
    held.mockClear();
    book.session.enter(() => font.layout('abab'));
    const first = held.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0);
    expect(first).toBeGreaterThan(0);
    held.mockClear();
    book.session.enter(() => font.layout('abab'));
    expect(held).not.toHaveBeenCalled();
  });

  it('counts an item of an unbounded list once, with the slots its cache grows by, however often it is asked for', () => {
    const data = withTable(INTER, 'morx', morxLigature(glyphOf(INTER, 0x61), glyphOf(INTER, 0x7a), 3));
    const book = new FontBook([{ family: 'M', weight: 400, style: 'normal', data }], {});
    const font = book.face('M', 400, false)._font as unknown as { morx: object };
    const morx = book.session.enter(() => font.morx);
    const list = findObject(morx, (o) => typeof (o as { getItem?: unknown }).getItem === 'function') as { getItem(index: number): unknown };
    expect(Object.prototype.hasOwnProperty.call(list, 'getItem')).toBe(true);
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    book.session.enter(() => list.getItem(0));
    const first = held.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0);
    expect(first).toBeGreaterThanOrEqual(S.cache + S.slot * 17);
    held.mockClear();
    book.session.enter(() => list.getItem(0));
    expect(held).not.toHaveBeenCalled();
  });

  it('counts a value record by its fields, where its type is known as where it is not', () => {
    const font = fontkit.create(Buffer.from(INTER)) as unknown as { GPOS: { lookupList: { length: number; get(index: number): unknown; type: object } } };
    const lookups = font.GPOS.lookupList;
    const type = findObject(lookups.type, (o) => (o as { constructor?: { name?: string } }).constructor?.name === 'ValueRecord');
    expect(type).toBeDefined();
    let record: Record<string, unknown> | undefined;
    for (let i = 0; i < lookups.length && record === undefined; i += 1)
      record = findObject(lookups.get(i), (o) => '_startOffset' in o && Object.keys(o).length > 0 && Object.keys(o).every((key) => key.endsWith('Placement') || key.endsWith('Advance'))) as
        | Record<string, unknown>
        | undefined;
    expect(record).toBeDefined();
    const fields = Object.keys(record!).length;
    expect(walk(record, type as never, undefined).bytes).toBe(S.valueRecord + S.valueRecordField * fields);
    expect(walk(record, undefined, undefined).bytes).toBe(S.valueRecord + S.valueRecordField * fields);
  });

  it('counts a lazy pointer of a struct whose type is known when it is read, and never reads it itself', () => {
    const target = new r.Struct({ a: r.uint16, b: r.uint16 });
    const holder = new r.Struct({ at: r.uint16, value: new r.Pointer(r.uint16, target, { type: 'global', lazy: true }) });
    // Two items, each pointing to the four bytes after them.
    const { list, session } = lazyList(holder, 2, new Uint8Array([0, 0, 0, 8, 0, 0, 0, 8, 0, 1, 0, 2]));
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    const item = session.enter(() => list.get(0)) as { value: unknown };
    // The item, a dictionary for the accessor on it, and its pointer left unread.
    const withPointer = S.accessorDictionary + S.fieldDictionarySlot * S.accessorDictionaryCapacity + S.lazyPointer;
    expect(held.mock.calls.map(([bytes]) => bytes)).toEqual([S.cache + S.slot * 17 + withPointer]);
    held.mockClear();
    session.enter(() => item.value);
    expect(held.mock.calls.map(([bytes]) => bytes)).toEqual([structOf(2)]);
    session.enter(() => item.value);
    expect(held).toHaveBeenCalledTimes(1);
  });

  it('never counts the reader of a table a table keeps', () => {
    const { reader } = readerOf(new Uint8Array(64), 'CFF ');
    expect(walk({ reader }, undefined, undefined).bytes).toBe(structOf(1));
  });
});

/** The first object under `root` (own enumerable values) that `test` accepts. */
function findObject(root: unknown, test: (o: object) => boolean): object | undefined {
  const seen = new Set<object>();
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const o = stack.pop();
    if (typeof o !== 'object' || o === null || seen.has(o)) continue;
    seen.add(o);
    if (test(o)) return o;
    for (const key of Object.keys(o)) stack.push((o as Record<string, unknown>)[key]);
  }
  return undefined;
}

const documentOf = (family: string, text: string): DocumentNode => ({
  meta: { title: 'Table memory', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
  style: { font: family, size: 10 },
  content: [{ type: 'paragraph', content: [text] }],
});

describe('the two ways of laying out text', () => {
  /** What the tables of a font with `entries` lookups of `kind` make in a layout of `text`, on a font object of its own. */
  const counted = (kind: SharedKind, text: string): number => {
    const data = interWithSharedLookup(40, kind, [0x61, 0x62, 0x63].map((code) => glyphOf(INTER, code)));
    const book = new FontBook([{ family: 'S', weight: 400, style: 'normal', data }], {});
    const font = book.face('S', 400, false)._font as unknown as { layout(text: string): unknown };
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    book.session.enter(() => font.layout(text));
    const bytes = held.mock.calls.reduce((sum, [counted]) => sum + counted, 0);
    held.mockRestore();
    return bytes;
  };

  it('counts what the lookups make the same where the font library lays them out itself', () => {
    // Each kind of GPOS lookup beside one that sets a single glyph: the rest of the font (its own GSUB) is read
    // differently by the two ways. A GSUB lookup takes the place of the font's own GSUB: its whole count is the same.
    const positions: SharedKind[] = ['one', 'single', 'pairs', 'classes', 'markBase', 'context', 'chain', 'extension'];
    const substitutions: SharedKind[] = ['multiple', 'alternate'];
    const beside = (counts: number[]): number[] => counts.map((bytes) => bytes - counts[0]!);
    const both = (): [number[], number[]] => [beside(positions.map((kind) => counted(kind, 'abcab cba'))), substitutions.map((kind) => counted(kind, 'abcab cba'))];
    const copied = both();
    const owner = OTProcessor.prototype as unknown as Record<string, unknown>;
    const applyLookups = owner.applyLookups as (...args: unknown[]) => unknown;
    owner.applyLookups = function (this: unknown, ...args: unknown[]) {
      return applyLookups.apply(this, args);
    };
    try {
      expect(both()).toEqual(copied);
    } finally {
      owner.applyLookups = applyLookups;
    }
    // Each kind is read and counted: none counts as the lookup beside which it is taken.
    for (const [i, bytes] of copied[0].entries()) if (i > 0) expect(bytes, positions[i]).not.toBe(0);
  });
});

describe('the lazy pointers of a table (door 4)', () => {
  it('never decodes a subtable of the character map that the font library does not read', () => {
    const data = interWithCmap(50, { damaged: false });
    const book = new FontBook([{ family: 'C', weight: 400, style: 'normal', data }], {});
    const font = book.face('C', 400, false)._font as unknown as { _cmapProcessor: unknown; cmap: { tables: object[] } };
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    book.session.enter(() => font._cmapProcessor);
    // The preferred subtable alone is decoded, once: its struct, of 8 fields, and its 4 lazy lists.
    const counted = held.mock.calls.map(([bytes]) => bytes);
    expect(counted.length).toBeLessThanOrEqual(2);
    expect(Object.getOwnPropertyDescriptor(font.cmap.tables[0]!, 'table')!.get).toBeTypeOf('function');
    // Each unused record keeps its own accessor, never read.
    for (const record of font.cmap.tables.slice(1)) expect(Object.getOwnPropertyDescriptor(record, 'table')!.get).toBeTypeOf('function');
  });

  it('counts each subtable the font library decodes where no preferred one is present: one for each record it reads', () => {
    const data = interWithCmap(50, { preferred: false });
    const book = new FontBook([{ family: 'C', weight: 400, style: 'normal', data }], {});
    const font = book.face('C', 400, false)._font as unknown as { _cmapProcessor: unknown; cmap: object };
    book.session.enter(() => font.cmap);
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    book.session.enter(() => font._cmapProcessor);
    // Format 0: its version, length, language and its lazy list of 256 bytes, for each of the 50 records.
    const each = structOf(4) + S.lazyList;
    expect(held.mock.calls.map(([bytes]) => bytes)).toEqual(Array.from({ length: 50 }, () => each));
  });

  it('draws a font with a damaged subtable of the character map it does not read as it draws it without that subtable', async () => {
    const doc = documentOf('C', 'Seeds and bulbs for the garden.');
    const fonts = (data: Uint8Array): FontInput[] => [{ family: 'C', weight: 400, style: 'normal', data }];
    const sound = await render(doc, { fonts: fonts(interWithCmap(0)) });
    const damaged = await render(doc, { fonts: fonts(interWithCmap(50, { damaged: true })) });
    expect(damaged.sha256).toBe(sound.sha256);
  });

  it('counts the charset of a CFF table when the subset of a document reads it', async () => {
    const glyphs = 500;
    const data = manyGlyphsFont('Many', 0x4e00, glyphs, 1);
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    await render(documentOf('Many', String.fromCodePoint(0x4e00, 0x4e01)), { fonts: [{ family: 'Many', weight: 400, style: 'normal', data }] });
    // Format 0: its version and the SID of each glyph after .notdef, in an array pushed one by one.
    const charset = structOf(2) + pushed(glyphs);
    expect(held.mock.calls.map(([bytes]) => bytes)).toContain(charset);
  });
});

describe('the last run of a font object', () => {
  const font = (): { font: { layout(text: string): { glyphs: unknown[] } }; session: FontSession } => {
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: INTER }], {});
    return { font: book.face('Inter', 400, false)._font as unknown as { layout(text: string): { glyphs: unknown[] } }, session: book.session };
  };

  it('counts the run its layout engine keeps, until the next run of that font object begins: the last run, not the sum of the runs', () => {
    const { font: inter, session } = font();
    session.enter(() => inter.layout('x'));
    const base = session.programs;
    const long = session.enter(() => inter.layout('Seeds and bulbs '.repeat(100))).glyphs.length;
    expect(session.programs - base).toBeGreaterThanOrEqual(S.runGlyph * (long - 1));
    session.enter(() => inter.layout('AB'));
    const short = session.programs;
    session.enter(() => inter.layout('BA'));
    expect(session.programs).toBe(short);
    expect(S.runGlyph).toBe(512);
  });

  it('counts the last run of each font object of its own', () => {
    const one = font();
    const two = font();
    const session = one.session;
    const before = session.programs;
    session.enter(() => one.font.layout('Seeds'));
    session.enter(() => two.font.layout('Bulbs'));
    expect(session.programs - before).toBeGreaterThanOrEqual(S.runGlyph * 10);
  });
});

describe('the font library when it is not the code the sizes rest on', () => {
  it('counts every item of a lazy list each time it is asked for, and every number and place read as before', async () => {
    const data = interWithSharedLookup(40, 'single', [0x61, 0x62, 0x63].map((code) => glyphOf(INTER, code)));
    const charged = async (aside: boolean): Promise<{ charge: number; sha: string }> => {
      vi.resetModules();
      const prototype = Object.getPrototypeOf((fontkit.create(Buffer.from(data)) as unknown as { GPOS: { lookupList: object } }).GPOS.lookupList) as { get: (...args: unknown[]) => unknown };
      const own = prototype.get;
      if (aside)
        prototype.get = function (this: unknown, ...args: unknown[]) {
          return own.apply(this, args);
        };
      try {
        const fonts = await import('../src/fonts.ts');
        const book = new fonts.FontBook([{ family: 'S', weight: 400, style: 'normal', data }], {});
        const face = book.face('S', 400, false)._font as unknown as { layout(text: string): unknown };
        book.session.enter(() => face.layout('abcab'));
        book.session.enter(() => face.layout('abcab'));
        const entry = await import('../src/index.ts');
        const out = await entry.render(documentOf('S', 'abcab cba'), { fonts: [{ family: 'S', weight: 400, style: 'normal', data }] });
        const reading = await import('../src/font-reader.ts');
        expect(reading.tablesAside()).toBe(aside);
        return { charge: book.session.charge, sha: out.sha256 };
      } finally {
        prototype.get = own;
      }
    };
    const pinned = await charged(false);
    const aside = await charged(true);
    expect(aside.charge).toBeGreaterThan(pinned.charge);
    expect(aside.sha).toBe(pinned.sha);
  });
});

/** The error `work` throws. */
const errorOf = (work: () => unknown): RenderError => {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected an error');
};

/** The bytes each call of `holdTable` charged while `work` ran. */
const chargesOf = (work: () => unknown): number[] => {
  const held = vi.spyOn(TableReader.prototype, 'holdTable');
  try {
    work();
    return held.mock.calls.map(([bytes]) => bytes);
  } finally {
    held.mockRestore();
  }
};

describe('what each kind of part is counted for', () => {
  it('counts a number that may not be a small integer, of 32 bits or with a fraction, as an object of its own', () => {
    const type = new r.Struct({ wide: r.uint32, fraction: r.fixed32, narrow: r.uint16 });
    const of = (bytes: number[]): number => walk(type.decode(new r.DecodeStream(new Uint8Array(bytes))), type as never, undefined).bytes;
    // 2^31, 1.5 and 1: two numbers V8 keeps as objects.
    expect(of([0x80, 0, 0, 0, 0, 1, 0x80, 0, 0, 1])).toBe(structOf(3) + 2 * S.heapNumber);
    // 1, 1 and 1: none.
    expect(of([0, 0, 0, 1, 0, 1, 0, 0, 0, 1])).toBe(structOf(3));
  });

  it('counts the shell of an unbounded list (morx) when it is first met', () => {
    const data = withTable(INTER, 'morx', morxLigature(glyphOf(INTER, 0x61), glyphOf(INTER, 0x7a), 3));
    const morx = (fontkit.create(Buffer.from(data)) as unknown as { morx: object }).morx;
    const list = findObject(morx, (o) => typeof (o as { getItem?: unknown }).getItem === 'function')!;
    expect(walk(list, undefined, undefined).bytes).toBe(S.lazyList);
  });

  it('counts the state machine of each subtable of a chain of morx', () => {
    const data = withTable(INTER, 'morx', morxInsertingReordering(glyphOf(INTER, 0x61), glyphOf(INTER, 0x62), glyphOf(INTER, 0x7a), 1));
    const book = new FontBook([{ family: 'M', weight: 400, style: 'normal', data }], {});
    const font = book.face('M', 400, false)._font as unknown as { morx: object };
    const alone = fontkit.create(Buffer.from(data)) as unknown as { morx: object };
    expect(chargesOf(() => book.session.enter(() => font.morx))).toEqual([walk(alone.morx, undefined, undefined).bytes + 2 * S.stateMachine]);
  });

  it('counts what the pointers of an item lead to (the variation sequences of a character map)', () => {
    const book = new FontBook([{ family: 'V', weight: 400, style: 'normal', data: interWithVariations() }], {});
    const font = book.face('V', 400, false)._font as unknown as { cmap: { tables: { platformID: number; table: { varSelectors: { get(index: number): unknown } } }[] } };
    const variations = book.session.enter(() => font.cmap.tables.find((record) => record.platformID === 0)!.table);
    // The item: a struct of three, each pointer to a list of one struct of two read with its count in front.
    const list = S.array + S.slot * 17 + S.arrayFields + structOf(2);
    expect(chargesOf(() => book.session.enter(() => variations.varSelectors.get(0)))).toEqual([S.cache + S.slot * 17 + structOf(3) + 2 * list]);
  });

  it('counts the map of features by tag the font library builds for GSUB and GPOS, its keys taken from the file', () => {
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: INTER }], {});
    const font = book.face('Inter', 400, false)._font as unknown as { GSUB: object };
    const alone = (fontkit.create(Buffer.from(INTER)) as unknown as { GSUB: { featureList: { tag: string }[] } }).GSUB;
    const tags = new Set(alone.featureList.map((record) => record.tag));
    expect(tags.size).toBeGreaterThanOrEqual(S.manyFields);
    let capacity = 4;
    while (capacity < tags.size + (tags.size >> 1)) capacity *= 2;
    const map = S.fieldDictionary + S.fieldDictionarySlot * capacity + [...tags].reduce((sum, tag) => sum + ((S.string + tag.length + 7) & ~7), 0);
    expect(chargesOf(() => book.session.enter(() => font.GSUB))).toEqual([walk(alone, undefined, undefined).bytes + map]);
  });

  it('counts an item of a lazy list that is none for the slot of the cache it takes', () => {
    const target = new r.Struct({ a: r.uint16 });
    const { list, session } = lazyList(new r.Pointer(r.uint16, target), 200);
    // Item 100 points nowhere: the cache grows to 167 slots all the same.
    expect(chargesOf(() => session.enter(() => list.get(100)))).toEqual([S.cache + S.slot * 167]);
    expect(chargesOf(() => session.enter(() => list.get(100)))).toEqual([0]);
  });
});

describe('a table that the budget does not hold', () => {
  /** A session with `room` bytes of its budget left. */
  const leaving = (session: FontSession, room: number): void => session.enter(() => session.hold(session.left - room));

  it('refuses the font at the table as decoded', () => {
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data: INTER }], {});
    const font = book.face('Inter', 400, false)._font as unknown as { hhea: object };
    leaving(book.session, structOf(13) - 1);
    const error = errorOf(() => book.session.enter(() => font.hhea));
    expect([error.code, (error.details as { limit?: string }).limit]).toEqual(['LIMIT_EXCEEDED', 'maxFontTables']);
  });

  it('refuses the font at an item of a lazy list', () => {
    const { list, session } = lazyList(new r.Struct({ a: r.uint16, b: r.uint16 }), 4);
    leaving(session, S.cache + S.slot * 17 + structOf(2) - 1);
    const error = errorOf(() => session.enter(() => list.get(0)));
    expect([error.code, (error.details as { limit?: string }).limit]).toEqual(['LIMIT_EXCEEDED', 'maxFontTables']);
  });

  it('refuses the font at the cache of a lazy list, where the item is a number', () => {
    const { list, session } = lazyList(r.uint8, 2_000);
    leaving(session, S.cache + S.slot * 167 - 1);
    const error = errorOf(() => session.enter(() => list.get(100)));
    expect([error.code, (error.details as { limit?: string }).limit]).toEqual(['LIMIT_EXCEEDED', 'maxFontTables']);
  });
});

describe('each function the sizes rest on, when it is not the pinned code', () => {
  /** Runs `work` with fresh modules of the font library while `method` of `owner` is a function that calls it. */
  const wrapped = async <T>(owner: Record<string, unknown>, method: string, work: (memory: typeof import('../src/table-memory.ts'), reading: typeof import('../src/font-reader.ts')) => T): Promise<T> => {
    const own = owner[method] as (...args: unknown[]) => unknown;
    owner[method] = function (this: unknown, ...args: unknown[]) {
      return own.apply(this, args);
    };
    try {
      vi.resetModules();
      return work(await import('../src/table-memory.ts'), await import('../src/font-reader.ts'));
    } finally {
      owner[method] = own;
      vi.resetModules();
    }
  };

  for (const method of ['_setup', '_parseFields', 'decode'] as const)
    it(`counts the tables high once a struct is set up by another \`${method}\``, async () => {
      const type = new r.Struct({ a: r.uint16 });
      const aside = await wrapped(r.Struct.prototype as unknown as Record<string, unknown>, method, (memory, reading) => {
        memory.walk(type.decode(new r.DecodeStream(new Uint8Array(4))), type as never, undefined);
        return reading.tablesAside();
      });
      expect(aside).toBe(true);
    });

  it('counts the tables high once a versioned struct is decoded by another `decode`', async () => {
    const type = new r.VersionedStruct(r.uint16, { 1: { a: r.uint16 } });
    const aside = await wrapped(r.VersionedStruct.prototype as unknown as Record<string, unknown>, 'decode', (memory, reading) => {
      memory.walk(type.decode(new r.DecodeStream(new Uint8Array([0, 1, 0, 2]))), type as never, undefined);
      return reading.tablesAside();
    });
    expect(aside).toBe(true);
  });

  it('counts the value of a lazy pointer at every read where its getter is not the pinned one', async () => {
    const target = new r.Struct({ a: r.uint16, b: r.uint16 });
    const holder = new r.Struct({ at: r.uint16, value: new r.Pointer(r.uint16, target, { type: 'global', lazy: true }) });
    const counts = await wrapped(r.Pointer.prototype as unknown as Record<string, unknown>, 'decode', (memory, reading) => {
      // The getter the pointer gives is wrapped as well.
      const decode = r.Pointer.prototype.decode as (...args: unknown[]) => unknown;
      r.Pointer.prototype.decode = function (this: unknown, ...args: unknown[]) {
        const made = decode.apply(this, args) as { get?: () => unknown } | null;
        if (made !== null && typeof made === 'object' && typeof made.get === 'function') {
          const get = made.get;
          made.get = function (this: unknown) {
            return get.call(this);
          };
        }
        return made;
      } as never;
      try {
        const session = new reading.FontSession(8_000_000);
        const owner = new reading.FontOwner();
        session.adopt(owner, 'Test');
        const reader = new reading.TableReader(owner, 'GSUB', new Uint8Array([0, 0, 0, 4, 0, 1, 0, 2]));
        const item = session.enter(() => holder.decode(reader)) as { value: unknown };
        session.enter(() => memory.walk(item, holder as never, reader));
        const read = (): number => {
          const before = owner.charge;
          session.enter(() => item.value);
          return owner.charge - before;
        };
        return [read(), read()];
      } finally {
        r.Pointer.prototype.decode = decode as never;
      }
    });
    expect(counts).toEqual([structOf(2), structOf(2)]);
  });

  it('counts the tables high once an unbounded list of other code is met', async () => {
    const data = withTable(INTER, 'morx', morxLigature(glyphOf(INTER, 0x61), glyphOf(INTER, 0x7a), 3));
    const morx = (fontkit.create(Buffer.from(data)) as unknown as { morx: object }).morx;
    const first = findObject(morx, (o) => typeof (o as { getItem?: unknown }).getItem === 'function')!;
    const aside = await wrapped({}, 'none', (memory, reading) => {
      memory.walk({ first }, undefined, undefined);
      const other = { _items: [], getItem: (): unknown => undefined };
      memory.walk({ other }, undefined, undefined);
      return reading.tablesAside();
    });
    expect(aside).toBe(true);
  });

  it('counts the tables high once a lazy list of other code is met', async () => {
    const aside = await wrapped({}, 'none', (memory, reading) => {
      const first = new r.LazyArray(r.uint16, 2).decode(new r.DecodeStream(new Uint8Array(8)));
      memory.walk({ first }, undefined, undefined);
      const other = { items: [], base: 0, get: (): unknown => undefined };
      memory.walk({ other }, undefined, undefined);
      return reading.tablesAside();
    });
    expect(aside).toBe(true);
  });
});
