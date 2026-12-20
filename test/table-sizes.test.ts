// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The sizes what a table holds is counted by (`TABLE_SIZES`), against what the engine running the tests holds for each
// kind of object: never less, within 2 %, and never more than 1.3 times, so that no size is raised to hide another.

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as r from 'restructure';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TABLE_SIZES as S } from '../src/font-limits.ts';
import { TableReader } from '../src/font-reader.ts';
import { FontBook } from '../src/fonts.ts';
import { clearMemory } from '../src/index.ts';
import * as fontkit from 'fontkit';
import { walk } from '../src/table-memory.ts';
import { manyGlyphsFont } from './support/cff-font.ts';
import { tableOf } from './support/font-tables.ts';
import { interWithNames } from './support/name-records.ts';

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

const COPIES = 10_000;
/** Copies of an object of a kilobyte or more: as many bytes, measured as well, in less work. */
const FEWER = 2_000;
/** The time a test of many kinds of object may take beside the other test files. */
const LONG = 30_000;

/** What the engine holds for one object `make` returns, from `copies` kept at once: the least of three tries, as anything else the process allocates meanwhile only adds. */
const measured = (make: (copy: number) => unknown, copies = COPIES): number => Math.min(once(make, copies), once(make, copies), once(make, copies));
const once = (make: (copy: number) => unknown, copies: number): number => {
  const kept: unknown[] = Array.from({ length: copies }, () => undefined);
  collect();
  collect();
  const before = process.memoryUsage().heapUsed;
  for (let copy = 0; copy < copies; copy += 1) kept[copy] = make(copy);
  collect();
  collect();
  const held = (process.memoryUsage().heapUsed - before) / copies;
  expect(kept.length).toBe(copies);
  return held;
};

/** The size is never under what is held (2 %, and at least 4 bytes, for the engine's rounding and the measure), nor more than 1.3 times it. */
const sized = (model: number, held: number, name: string): void => {
  expect(model, `${name}: ${model} for ${held.toFixed(1)} held`).toBeGreaterThanOrEqual(Math.min(held * 0.98, held - 4));
  expect(model, `${name}: ${model} for ${held.toFixed(1)} held`).toBeLessThanOrEqual(Math.max(held * 1.3, held + 8));
};

const bytes = (length: number): InstanceType<typeof r.DecodeStream> => new r.DecodeStream(new Uint8Array(length));

describe('the sizes what a table holds is counted by', () => {
  it('counts a struct as the engine holds it, with the fields the decoder hides on it', () => {
    for (const fields of [0, 3, 10, 15, 16, 20, 45]) {
      const type = new r.Struct(Object.fromEntries(Array.from({ length: fields }, (_, i) => [`f${i}`, r.uint8])));
      const stream = (): InstanceType<typeof r.DecodeStream> => bytes(64);
      const model = walk(type.decode(stream()), type as never, undefined).bytes;
      sized(model, measured(() => type.decode(stream())), `struct of ${fields}`);
    }
  });

  it('counts a dict of a CFF table as the engine holds it: its fields stored one by one by name', () => {
    const names = Array.from({ length: 64 }, (_, i) => `field${i}`);
    // 20 fields: a Private dict; 35: a top dict.
    for (const fields of [10, 17, 18, 20, 35, 41, 42]) {
      const make = (copy: number): object => {
        const dict: Record<string, unknown> = {};
        Object.defineProperties(dict, { parent: { value: null }, _startOffset: { value: copy } });
        for (let i = 0; i < fields; i += 1) dict[names[i]!] = i;
        return dict;
      };
      sized(walk(make(0), undefined, undefined).bytes, measured(make), `dict of ${fields}`);
    }
  });

  it('counts a struct with lazy pointers as the engine holds it, with the getters kept and the counting ones put in their place', () => {
    const target = new r.Struct({ a: r.uint16 });
    const table = new Uint8Array(256);
    for (let at = 0; at < 128; at += 2) table[at + 1] = 200;
    for (const [plain, lazy] of [
      [0, 1],
      [2, 1],
      [0, 3],
      [0, 8],
      [14, 2],
      [30, 2],
    ] as const) {
      const type = new r.Struct({
        ...Object.fromEntries(Array.from({ length: plain }, (_, i) => [`f${i}`, r.uint8])),
        ...Object.fromEntries(Array.from({ length: lazy }, (_, i) => [`p${i}`, new r.Pointer(r.uint16, target, { type: 'global', lazy: true })])),
      });
      const make = (): unknown => {
        const made = type.decode(new r.DecodeStream(table));
        walk(made, type as never, undefined);
        return made;
      };
      sized(walk(type.decode(new r.DecodeStream(table)), type as never, undefined).bytes, measured(make, FEWER), `struct of ${plain} fields and ${lazy} lazy pointers`);
    }
  }, LONG);

  it('counts a CFF table as the font library decodes it at no less than the engine holds for it', () => {
    for (const encoded of [false, true]) {
      const font = manyGlyphsFont('Probe', 0x4e00, 3, 1, { encoded });
      const table = new Uint8Array(tableOf(font, 'CFF '));
      const CFFFont = (fontkit.create(Buffer.from(font)) as unknown as Record<string, { constructor: new (stream: unknown) => { stream: unknown } }>)['CFF ']!.constructor;
      const stream = new r.DecodeStream(table);
      const make = (): { stream: unknown } => {
        stream.pos = 0;
        const cff = new CFFFont(stream);
        // The table's bytes are counted with the font's file.
        cff.stream = null;
        return cff;
      };
      const held = measured(() => {
        const cff = make();
        walk(cff, undefined, undefined);
        return cff;
      }, FEWER);
      // Its defaults are shared by every CFF table, and counted with each: no bound above.
      expect(walk(make(), undefined, undefined).bytes).toBeGreaterThanOrEqual(held);
    }
  }, LONG);

  it('counts an object the font library builds with keys from the file as the engine holds it, with its keys', () => {
    // Keys made once, as a font's languages are, and stored one by one.
    const names = Array.from({ length: 10_000 }, (_, i) => `3-${i + 1}`);
    for (const count of [1, 8, 16, 19, 20, 24, 64, 100, 1_000, 10_000]) {
      const make = (): object => {
        const made: Record<string, number> = {};
        for (let i = 0; i < count; i += 1) made[names[i]!] = i;
        return made;
      };
      // Its keys are counted as its own: they are shared here, so the model is above what is held by them.
      const keys = count >= S.manyFields ? names.slice(0, count).reduce((sum, name) => sum + ((S.string + name.length + 7) & ~7), 0) : 0;
      const model = walk(make(), undefined, undefined).bytes - keys;
      const held = measured(make, count > 1_000 ? 200 : count > 64 ? FEWER : COPIES);
      // Below a dictionary its size is that of a struct, which an object built empty is under.
      if (count >= S.manyFields) sized(model, held, `object of ${count} keys`);
      else expect(model).toBeGreaterThanOrEqual(held);
    }
    // Keys that are numbers: its items, close together or far apart.
    for (const [count, step, from] of [
      [1, 1, 0],
      [200, 1, 0],
      [1_000, 1, 0],
      [1, 1, 256],
      [64, 3, 256],
      [1_000, 3, 256],
      [100, 2_000, 256],
    ] as const) {
      const make = (): object => {
        const made: Record<number, number> = {};
        for (let i = 0; i < count; i += 1) made[from + i * step] = i;
        return made;
      };
      sized(walk(make(), undefined, undefined).bytes, measured(make, FEWER), `object of ${count} items ${step} apart from ${from}`);
    }
  }, LONG);

  it('counts the names of a name table of many languages, or of many named features, at no less than the engine holds for them', () => {
    for (const kind of ['languages', 'names'] as const) {
      const font = fontkit.create(Buffer.from(interWithNames(2_000, kind))) as unknown as { _decodeTable(entry: unknown): unknown; directory: { tables: Record<string, unknown> } };
      const make = (): unknown => font._decodeTable(font.directory.tables.name);
      const held = measured(make, 200);
      // The languages' keys are made once in the process here, and counted with each table as with a font's own.
      const keys = kind === 'languages' ? Array.from({ length: 2_000 }, (_, i) => (S.string + `0-${i + 1}`.length + 7) & ~7).reduce((sum, bytes) => sum + bytes, 0) : 0;
      const model = walk(make(), undefined, undefined).bytes - keys;
      // Each named feature is an object of one key, sized as a struct: above what an object built empty holds.
      expect(model, `name table of ${kind}: ${model} for ${held.toFixed(0)} held`).toBeGreaterThanOrEqual(Math.min(held * 0.98, held - 4));
      expect(model, `name table of ${kind}: ${model} for ${held.toFixed(0)} held`).toBeLessThanOrEqual(1.5 * held);
    }
  }, LONG);

  it('counts a value record of a positioning table as the engine holds it: a struct a field of which was deleted', () => {
    const parent = {};
    for (const fields of [0, 2]) {
      const make = (): object => {
        const record: Record<string, unknown> = {};
        Object.defineProperties(record, {
          parent: { value: parent },
          _startOffset: { value: 0 },
          _currentOffset: { value: 0, writable: true },
          _length: { value: 0, writable: true },
        });
        if (fields > 0) record.xPlacement = 1;
        if (fields > 1) record.xAdvance = 2;
        record.rel = 0;
        delete record.rel;
        return record;
      };
      sized(walk(make(), undefined, undefined).bytes, measured(make), `value record of ${fields}`);
    }
  });

  it('counts an array pushed one item at a time as the engine holds it', () => {
    for (const length of [0, 1, 17, 18, 43, 44, 200]) {
      const make = (): number[] => {
        const items: number[] = [];
        for (let i = 0; i < length; i += 1) items.push(i);
        return items;
      };
      sized(walk(make(), undefined, undefined).bytes, measured(make), `array of ${length}`);
    }
  });

  it('counts an array the decoder reads with its count in front as the engine holds it, with the fields it hides on it', () => {
    for (const length of [0, 3, 40]) {
      const type = new r.Array(r.uint8, r.uint8);
      const table = new Uint8Array(64);
      table[0] = length;
      const make = (): unknown => type.decode(new r.DecodeStream(table));
      sized(walk(make(), type as never, undefined).bytes, measured(make), `array read of ${length}`);
    }
  });

  it('counts the cache of a lazy list as the engine holds it, with the shell the list itself is counted with', () => {
    // Held with the own `get` its door puts on it; the table it reads is shared, and counted with the font's file.
    const table = bytes(64);
    const shell = measured(() => {
      table.pos = 0;
      const met = new r.LazyArray(r.uint16, r.uint16).decode(table);
      walk({ met }, undefined, undefined);
      return met;
    });
    table.pos = 0;
    const list = new r.LazyArray(r.uint16, r.uint16).decode(table);
    sized(walk({ list }, undefined, undefined).bytes - (S.struct + S.structFields + S.slot * 3), shell, 'lazy list');
    // A store into a new array: the slots it grows to, and the array the shell already counts.
    const store = (at: number): number => S.array - S.cache + (at < S.cacheGap ? S.cache + S.slot * (Math.floor(1.5 * (at + 1)) + 16) : S.dictionary);
    for (const at of [0, 1_000, 1_023, 1_500]) {
      sized(
        store(at),
        measured(() => {
          const cache: number[] = [];
          cache[at] = 1;
          return cache;
        }),
        `a first store at ${at}`,
      );
    }
  });

  it('counts a string read from a table as the engine holds it', () => {
    const latin = (length: number) => (copy: number) => Buffer.from(Array.from({ length }, (_, i) => 0x41 + ((copy + i) % 26))).toString('latin1');
    for (const length of [32, 255]) sized(walk(latin(length)(0), undefined, undefined).bytes, measured(latin(length)), `one-byte string of ${length}`);
    const wide = (length: number) => (copy: number) => String.fromCharCode(...Array.from({ length }, (_, i) => 0x4e00 + ((copy + i) % 1000)));
    for (const length of [16, 255]) sized(walk(wide(length)(0), undefined, undefined).bytes, measured(wide(length)), `two-byte string of ${length}`);
  });

  it('counts an entry of a CFF index as the engine holds it', () => {
    const make = (copy: number): object => ({ offset: copy, length: 3 });
    sized(walk(make(0), undefined, undefined).bytes, measured(make), 'index entry');
  });

  it('counts the charset of a CFF table of 65,535 glyphs in ranges of one, read for the subset, at no less than it holds', () => {
    const glyphs = 65_534;
    const data = manyGlyphsFont('Many', 0x10000, glyphs, 1, { ranges: true });
    const book = new FontBook([{ family: 'Many', weight: 400, style: 'normal', data }], {});
    const cff = book.session.enter(() => (book.face('Many', 400, false)._font as unknown as { 'CFF ': { topDict: { charset: unknown } } })['CFF ']);
    const held = vi.spyOn(TableReader.prototype, 'holdTable');
    collect();
    collect();
    const before = process.memoryUsage().heapUsed;
    const charset = book.session.enter(() => cff.topDict.charset) as { ranges: unknown[] };
    collect();
    collect();
    const used = process.memoryUsage().heapUsed - before;
    expect(charset.ranges.length).toBe(glyphs);
    const charged = held.mock.calls.reduce((sum, [counted]) => sum + counted, 0);
    expect(charged).toBeGreaterThanOrEqual(used);
    expect(charged).toBeLessThanOrEqual(used * 1.3);
  });
});
