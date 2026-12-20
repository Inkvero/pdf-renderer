// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every place the font library decodes something later than the table it belongs to is one of the four places what a
// table holds is counted at (`table-memory.ts`). This test reads the sources of the font library and of its decoder, and
// fails when one of them has another such place, or one less: each count below is a place that was looked at.

import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as fontkit from 'fontkit';
import { describe, expect, it } from 'vitest';
import { manyGlyphsFont } from './support/cff-font.ts';
import { loadFont } from './support/fixtures.ts';

const require = createRequire(import.meta.url);
const packageOf = (name: string): string => {
  let at = dirname(require.resolve(name));
  while (!readdirSync(at).includes('package.json')) at = dirname(at);
  return at;
};
const FONTKIT = packageOf('fontkit');
const RESTRUCTURE = packageOf('restructure');
const read = (...parts: string[]): string => readFileSync(join(...parts), 'utf8');
const all = (directory: string, ending = '.js'): string =>
  readdirSync(directory)
    .filter((name) => name.endsWith(ending))
    .map((name) => read(directory, name))
    .join('\n');
const count = (text: string, pattern: string | RegExp): number =>
  typeof pattern === 'string' ? text.split(pattern).length - 1 : (text.match(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`)) ?? []).length;

const FIVE = ['new r.LazyArray(', 'lazy: true', 'new UnboundedArray(', 'PropertyDescriptor', 'cache('] as const;

describe('the places the font library decodes something later', () => {
  it('reads the versions the places were counted in', () => {
    expect(JSON.parse(read(FONTKIT, 'package.json')).version).toBe('3.0.0');
    expect(JSON.parse(read(RESTRUCTURE, 'package.json')).version).toBe('3.0.2');
  });

  it('finds each place in the table definitions of the font library, and no other', () => {
    const tables = read(FONTKIT, 'dist/node/formats/TTFFont.js');
    expect({
      lazyLists: count(tables, 'new r.LazyArray('),
      lazyPointers: count(tables, 'lazy: true'),
      unboundedLists: count(tables, 'new UnboundedArray('),
      unboundedAccessors: count(tables, 'new UnboundedArrayAccessor('),
      descriptors: count(tables, 'PropertyDescriptor'),
      ownProperties: count(tables, 'Object.defineProperty(this'),
      kept: count(tables, /^\s*cache\(/m),
    }).toEqual({ lazyLists: 30, lazyPointers: 4, unboundedLists: 10, unboundedAccessors: 1, descriptors: 3, ownProperties: 3, kept: 5 });
  });

  it('finds none in the shapers but the set of marks they keep, nor in the rest of the font library', () => {
    const shapers = all(join(FONTKIT, 'dist/node/shapers'));
    expect(count(shapers, '??=')).toBe(1);
    const chunks = join(FONTKIT, 'dist/node/chunks');
    const rest = [read(FONTKIT, 'dist/node/core.js'), read(FONTKIT, 'dist/node/index.js'), ...(readdirSync(FONTKIT + '/dist/node').includes('chunks') ? [all(chunks)] : [])].join('\n');
    const none = Object.fromEntries(FIVE.map((pattern) => [pattern, 0]));
    for (const text of [shapers, rest]) expect(Object.fromEntries(FIVE.map((pattern) => [pattern, count(text, pattern)]))).toEqual(none);
  });

  it('finds the decoder keeping a decoded item, a lazy pointer and an own property where they were counted', () => {
    const source = join(RESTRUCTURE, 'src');
    expect({
      items: count(read(source, 'LazyArray.js'), 'items['),
      lazy: count(read(source, 'Pointer.js'), 'lazy'),
      descriptors: count(all(source), 'PropertyDescriptor'),
      defined: count(all(source), 'defineProperty'),
    }).toEqual({ items: 3, lazy: 4, descriptors: 3, defined: 1 });
  });

  it('finds the lazy pointers a render reaches as own accessors before their first use: the subtables of the character map, and the charset and encoding of a CFF table', () => {
    const accessors = (root: object): string[] => {
      const found: string[] = [];
      const seen = new Set<object>();
      const stack: unknown[] = [root];
      while (stack.length > 0) {
        const o = stack.pop();
        if (typeof o !== 'object' || o === null || seen.has(o) || ArrayBuffer.isView(o)) continue;
        seen.add(o);
        for (const key of Object.keys(o)) {
          const property = Object.getOwnPropertyDescriptor(o, key)!;
          if (property.get !== undefined) found.push(key);
          else if (key !== 'parent' && key !== 'stream') stack.push(property.value);
        }
      }
      return found.sort();
    };
    const cff = fontkit.create(Buffer.from(manyGlyphsFont('Probe', 0x4e00, 3, 1, { encoded: true }))) as unknown as { cmap: object; 'CFF ': object };
    expect(accessors(cff['CFF '])).toEqual(['Encoding', 'charset']);
    const inter = fontkit.create(Buffer.from(loadFont('Inter-Regular.ttf'))) as unknown as { cmap: { tables: object[] } };
    expect(inter.cmap.tables.length).toBeGreaterThanOrEqual(2);
    expect(accessors(inter.cmap)).toEqual(inter.cmap.tables.map(() => 'table'));
  });
});
