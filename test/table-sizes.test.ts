// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The sizes what a table holds is counted by (`TABLE_SIZES`), against what the engine running the tests holds for each
// kind of object: never less, within 2 %, and never more than 1.3 times, so that no size is raised to hide another.

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as r from 'restructure';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHARGES, TABLE_SIZES as S } from '../src/font-limits.ts';
import { FontOwner, TableReader } from '../src/font-reader.ts';
import { FontBook } from '../src/fonts.ts';
import { clearMemory } from '../src/index.ts';
import * as fontkit from 'fontkit';
import { walk } from '../src/table-memory.ts';
import { countLists } from '../src/text/shaping-meter.ts';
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

/** An item of one small number, at the same place whatever its index. */
class Place {
  size(): number {
    return 0;
  }
  decode(): number {
    return 1;
  }
}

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
      // Starting far up, and close enough together to be kept as a store all the same.
      [120, 1, 1_100],
      [86, 1, 1_100],
      [2_800, 1, 20_000],
      [5_500, 1, 60_000],
    ] as const) {
      const make = (): object => {
        const made: Record<number, number> = {};
        for (let i = 0; i < count; i += 1) made[from + i * step] = i;
        return made;
      };
      sized(walk(make(), undefined, undefined).bytes, measured(make, count > 2_000 ? 100 : FEWER), `object of ${count} items ${step} apart from ${from}`);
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
    const store = (at: number): number => S.array - S.cache + (at < S.cacheGap ? S.cache + S.slot * (Math.floor(1.5 * (at + 1)) + 16) : S.dictionary + S.fieldDictionarySlot * 4);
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

  it('counts the cache of a lazy list as the engine holds it, whichever of its items are asked for, and in which order', () => {
    const up = (from: number, count: number, step = 1): number[] => Array.from({ length: count }, (_, i) => from + i * step);
    const { NaN: none } = Number;
    const list = new r.LazyArray(new Place(), 1_000_000);
    const rows: [name: string, asked: (copy: number) => readonly number[], upper: boolean][] = [
      ...[1, 10, 22, 43, 60, 85, 86, 87, 120, 400].map((count): [string, () => readonly number[], boolean] => [`${count} from 1,100 up`, () => up(1_100, count), true]),
      ...[86, 120, 400].map((count): [string, () => readonly number[], boolean] => [`${count} from 1,100 up, the last first`, () => up(1_100, count).reverse(), true]),
      ['86 of every 7th from 3,000 up', () => up(3_000, 86, 7), true],
      ['400 of every 7th from 3,000 up', () => up(3_000, 400, 7), true],
      ['2,800 from 20,000 up', () => up(20_000, 2_800), true],
      ['100, then 1 and 20 from 1,500 up', () => [...up(0, 100), 1_500], true],
      ['100, then 20 from 1,500 up', () => [...up(0, 100), ...up(1_500, 20)], true],
      // Kept either way, by the age of the list: counted as the larger.
      ['600 of every 20th', () => up(0, 600, 20), false],
      ['400 of every 12th', () => up(0, 400, 12), false],
      ['10 of every 1,000th', () => up(999, 10, 1_000), false],
      ['an index that is none', () => [none], false],
      ['30 between two items', (copy) => up(40 * copy + 0.5, 30), true],
      ['5 between two items', (copy) => up(40 * copy + 0.5, 5), true],
    ];
    for (const [name, asked, upper] of rows) {
      const owner = new FontOwner();
      const reader = new TableReader(owner, 'GSUB', new Uint8Array(64));
      const make = (copy: number): unknown => {
        const met = list.decode(reader);
        walk({ met }, undefined, reader);
        for (const index of asked(copy)) met.get(index);
        return met;
      };
      const before = owner.charge;
      make(0);
      const model = owner.charge - before + S.lazyList;
      const count = asked(0).length;
      const held = measured(make, count > 1_000 ? 60 : count > 100 ? 500 : FEWER);
      if (upper) sized(model, held, name);
      else expect(model, `${name}: ${model} for ${held.toFixed(1)} held`).toBeGreaterThanOrEqual(Math.min(held * 0.98, held - 4));
    }
  }, LONG);

  it('counts what a list of other code keeps to know the objects it was counted for, and what counts its work, as the engine holds them', () => {
    const marks: symbol[] = Array.from({ length: 4 }, (_, i) => Symbol(`mark ${i}`));
    const met = Symbol('met');
    for (const count of [1, 6, 22, 86, 342]) {
      const objects = Array.from({ length: count }, (_, i) => ({ i }));
      const list = (): Record<symbol, unknown> => Object.assign({ a: 1, b: 2, c: 3, d: 4, e: 5 }, Object.fromEntries(marks.map((mark) => [mark, 1])));
      const copies = count > 100 ? 500 : FEWER;
      const bare = measured(list, copies);
      const held = measured(() => {
        const made = list();
        const set = new WeakSet<object>();
        for (const object of objects) set.add(object);
        made[met] = set;
        return made;
      }, copies);
      sized(S.metItems + S.metItem * count, held - bare, `${count} objects counted`);
    }
    const get = (): null => null;
    const shell = measured(() => ({ stream: null, get }));
    const counted = measured(() => {
      const list = { stream: null, get };
      countLists(list, () => 1);
      return list;
    });
    sized(S.layoutList, counted - shell, 'count of the work of a list');
  }, LONG);

  it('counts the entries of the glyphs a font makes in what is kept by glyph at no less than the engine holds, on both sides of each doubling', () => {
    // A glyph object made is kept in a weak set, and its id in two maps: of the checks of its program, and of its outline.
    const glyphs = Array.from({ length: 4_097 }, (_, id) => ({ id }));
    const outline = { commands: 1 };
    for (const count of [1, 2, 3, 4, 5, 8, 9, 16, 17, 32, 33, 64, 65, 128, 129, 256, 257, 512, 513, 1_024, 1_025, 2_048, 2_049, 4_000, 4_096, 4_097]) {
      const held = measured(() => {
        const seen = new WeakSet<object>();
        const checked = new Map<number, number>();
        const outlines = new Map<number, object>();
        for (let id = 0; id < count; id += 1) {
          seen.add(glyphs[id]!);
          checked.set(id, 3);
          outlines.set(id, outline);
        }
        return [seen, checked, outlines];
      }, count > 1_000 ? 40 : count > 100 ? 400 : FEWER);
      const bare = measured(() => [new WeakSet(), new Map(), new Map()], FEWER);
      expect(CHARGES.glyphEntries * count, `${count} glyphs: ${CHARGES.glyphEntries * count} for ${(held - bare).toFixed(0)} held`).toBeGreaterThanOrEqual(held - bare);
    }
  }, LONG);

  // 224 cases of three measures each, every measure between full collections: about 20 s on a quiet machine, up to
  // four times that on a shared runner.
  it('counts the stores kept by glyph id at no less than the engine holds, whatever the spacing and order of the ids', () => {
    // The checks of the glyphs (an array), the font library's glyphs and the subset's map (objects), by glyph id.
    const filled = (ids: readonly number[]) => (copy: number): unknown => {
      const checks: number[] = [];
      const glyphs: Record<number, object> = {};
      const subset: Record<number, number> = {};
      for (const id of ids) {
        checks[id] = 3;
        glyphs[id] = filled;
        subset[id] = copy;
      }
      return [checks, glyphs, subset];
    };
    const bare = measured(filled([]), FEWER);
    for (const order of ['ascending', 'descending']) {
      for (const spacing of [1, 2, 3, 11, 16, 17, 64, 200, 1_023]) {
        for (const count of [1, 2, 3, 5, 9, 17, 33, 65, 129, 257, 513, 1_025, 2_049, 3_900]) {
          const highest = (count - 1) * spacing;
          if (highest > 65_535) break;
          const ids = Array.from({ length: count }, (_, k) => k * spacing);
          if (order === 'descending') ids.reverse();
          const held = measured(filled(ids), count > 1_000 ? 20 : 200) - bare;
          const counted = CHARGES.glyphIdSlot * (highest + 14);
          expect(counted, `${count} ids ${spacing} apart, ${order}: ${counted} for ${held.toFixed(0)} held`).toBeGreaterThanOrEqual(held);
        }
      }
    }
  }, 5 * LONG);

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
