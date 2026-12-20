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

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

const COPIES = 10_000;

/** What the engine holds for one object `make` returns, from 10,000 kept at once: the least of three tries, as anything else the process allocates meanwhile only adds. */
const measured = (make: (copy: number) => unknown): number => Math.min(once(make), once(make), once(make));
const once = (make: (copy: number) => unknown): number => {
  const kept: unknown[] = Array.from({ length: COPIES }, () => undefined);
  collect();
  collect();
  const before = process.memoryUsage().heapUsed;
  for (let copy = 0; copy < COPIES; copy += 1) kept[copy] = make(copy);
  collect();
  collect();
  const held = (process.memoryUsage().heapUsed - before) / COPIES;
  expect(kept.length).toBe(COPIES);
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
      sized(walk(type.decode(new r.DecodeStream(table)), type as never, undefined).bytes, measured(make), `struct of ${plain} fields and ${lazy} lazy pointers`);
    }
  });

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
      });
      // Its defaults are shared by every CFF table, and counted with each: no bound above.
      expect(walk(make(), undefined, undefined).bytes).toBeGreaterThanOrEqual(held);
    }
  });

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
