// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What a text found in the text memory leaves on the font objects. Such a text is not laid out, so anything a layout
// leaves on an object that outlives it, and a later layout reads, could be left otherwise than by shaping every text.
// The same renders run with the memory and without it, one after the other, on font objects of their own. After each
// text a render measures, its width and the glyphs the font object made are the same in both, and so is the run of
// each text kept for the writer (its glyph ids and positions); after each text laid out in both, the whole state of
// the font object (the object itself, its layout engine with both OpenType processors, its character map processor,
// and the glyphs it made) is the same; and once the render has ended, the whole state of each font object the writer
// laid out with is the same. After a text found in the memory, the state is not compared: the layout that did not
// run left nothing, and what it would have left is what the next layout reads, so it shows in the state after the
// next text laid out. The runs of texts measured but not drawn are held inside the book and let go: not compared.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import { FontBook, fontMemory, textMemory, textMemoryOpen } from '../src/fonts.ts';
import type { Face, FontInput } from '../src/fonts.ts';
import { A4, paragraph, render, text } from '../src/index.ts';
import type { Block, DocumentNode, RenderOptions } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';
import { withScriptList, withScriptsRenamed } from './support/font-tables.ts';

/**
 * Own fields left out, by the class of the object that has them. Three are caches of what a function of the font
 * file alone gives, made when first needed, which a layout reads only to get that same value: the tables read so far,
 * the metrics of a glyph, and the glyphs of a mark filtering set. The faster lookups keep their tables outside the
 * font objects, by the file and by the language system, and are not reached from them.
 */
const CACHES: Readonly<Record<string, readonly string[]>> = {
  // The tables read from the file so far, shared by every font object of a kept file.
  TTFFont: ['_tables'],
  // A glyph's metrics, read from the file the first time its advance is asked for.
  TTFGlyph: ['_metrics', '_defaultMetrics'],
  // The glyphs of a mark filtering set, as a set, by its coverage table. And two fields no later layout reads as an
  // earlier one left them: the counter of ligatures (see `stateOf`), and the feature of the lookup being applied,
  // which fontkit sets for each lookup before applying it and reads only while applying one, so that a layout that
  // applies none (a text of digits, say) leaves the one before.
  GSUBProcessor: ['_coverageSetCache', 'ligatureID', 'currentFeature'],
  GPOSProcessor: ['_coverageSetCache', 'currentFeature'],
};

/** The most lines of one state, and the depth followed: past either the test fails, so that nothing is cut short unseen. */
const MAX_LINES = 200_000;
const MAX_DEPTH = 12;

/** A name for each object of a table a font object has read, by where it is in it (`GPOS.scriptList[2].script`). */
const names = new WeakMap<object, string>();
const nameTable = (table: unknown, path: string, depth: number): void => {
  if (typeof table !== 'object' || table === null || names.has(table)) return;
  names.set(table, path);
  const proto: unknown = Object.getPrototypeOf(table);
  // Only what is read at once: arrays and plain objects, not a lazily read array, a stream or bytes.
  if (depth === 0 || ArrayBuffer.isView(table) || (proto !== Object.prototype && proto !== Array.prototype && proto !== null)) return;
  if (Array.isArray(table)) {
    if (table.length <= 4096) table.forEach((item, i) => nameTable(item, `${path}[${i}]`, depth - 1));
  } else {
    for (const [key, value] of Object.entries(table)) nameTable(value, `${path}.${key}`, depth - 1);
  }
};

/** The value of the own property `name` of `owner` once made, else `undefined`. */
const own = (owner: object, name: string): unknown => Object.getOwnPropertyDescriptor(owner, name)?.value;

/**
 * The state of a font object, as lines of `path = value`: numbers, strings and the like by value, an object of the
 * file's tables by its name, any other object by its class and its own enumerable fields (but `CACHES`) the first
 * time it is met, and by the path it was first met at after that. `glyphs`: only the glyphs it made, as the order of
 * its caches, their ids, code points and fields.
 *
 * fontkit numbers the ligatures it makes with a counter of the GSUB processor that starts at 1 and only goes up, and
 * puts the number on the glyphs of the run (each layout makes them anew, without one); it reads those numbers only as
 * equality between glyphs of one run and as truthiness. A text found in the memory makes no ligature, so the counter
 * is left out, and the numbers on the glyphs are given in the order they first appear in the state.
 */
const stateOf = (font: object, glyphs = false): string => {
  const tables = (font as { _tables: Record<string, unknown> })._tables;
  for (const [tag, table] of Object.entries(tables)) nameTable(table, tag, 8);
  const lines: string[] = [];
  const seen = new Map<object, string>();
  const ligatures = new Map<unknown, number>();
  const ligature = (id: unknown): string => {
    if (!ligatures.has(id)) ligatures.set(id, ligatures.size + 1);
    return `ligature ${ligatures.get(id)}`;
  };
  const write = (value: unknown, path: string, depth: number): void => {
    if (lines.length > MAX_LINES) throw new Error(`more than ${MAX_LINES} lines at ${path}`);
    if (typeof value === 'function') return;
    if (typeof value !== 'object' || value === null) {
      lines.push(`${path} = ${typeof value === 'string' ? JSON.stringify(value) : Object.is(value, -0) ? '-0' : String(value)}`);
      return;
    }
    const known = seen.get(value) ?? names.get(value);
    if (known !== undefined) {
      lines.push(`${path} is ${known}`);
      return;
    }
    if (depth === 0) throw new Error(`deeper than ${MAX_DEPTH} at ${path}`);
    seen.set(value, path);
    if (ArrayBuffer.isView(value)) {
      lines.push(`${path} = ${value.constructor.name} ${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')}`);
    } else if (value instanceof Map || value instanceof Set) {
      lines.push(`${path} = ${value.constructor.name} of ${value.size}`);
      let i = 0;
      for (const [key, item] of value instanceof Map ? value : [...value].map((item: unknown) => [item, item])) {
        write(key, `${path}{${i}}`, depth - 1);
        write(item, `${path}{${i}}=`, depth - 1);
        i += 1;
      }
    } else if (Array.isArray(value)) {
      lines.push(`${path} = [${value.length}]`);
      value.forEach((item, i) => write(item, `${path}[${i}]`, depth - 1));
    } else {
      const kind = (value.constructor as { name?: string } | undefined)?.name ?? 'null';
      lines.push(`${path} = ${kind}`);
      const skipped = CACHES[kind] ?? [];
      for (const key of Object.keys(value)) {
        if (skipped.includes(key)) continue;
        const field = (value as Record<string, unknown>)[key];
        write(kind === 'GlyphInfo' && key === 'ligatureID' && typeof field === 'number' ? ligature(field) : field, `${path}.${key}`, depth - 1);
      }
    }
  };
  seen.set(font, 'font');
  seen.set((font as { stream: object }).stream, 'font.stream');
  seen.set((font as { directory: object }).directory, 'font.directory');
  if (glyphs) {
    for (const name of ['_glyphs', '_glyphsByCharacters']) write((font as Record<string, unknown>)[name], `font.${name}`, MAX_DEPTH);
  } else {
    seen.delete(font);
    write(font, 'font', MAX_DEPTH);
    // Kept by fontkit as properties it does not list: the layout engine and the character map processor.
    write(own(font, '_layoutEngine'), 'font._layoutEngine', MAX_DEPTH);
    write(own(font, '_cmapProcessor'), 'font._cmapProcessor', MAX_DEPTH);
  }
  return lines.join('\n');
};

const FILES: [string, FontInput['weight'], FontInput['style'], string][] = [
  ['Inter', 400, 'normal', 'Inter-Regular.ttf'],
  ['Inter', 700, 'normal', 'Inter-Bold.ttf'],
  ['Inter', 400, 'italic', 'Inter-Italic.ttf'],
  ['Mono', 400, 'normal', 'DejaVuSansMono.ttf'],
  ['Noto Sans Hebrew', 400, 'normal', 'NotoSansHebrew-Regular.ttf'],
  ['Noto Sans Arabic', 400, 'normal', 'NotoSansArabic-Regular.ttf'],
];
const DATA = new Map(FILES.map(([, , , file]) => [file, loadFont(file)]));
/**
 * The test fonts as they are, and with their layout tables changed: in each, DFLT and latn renamed in GSUB and GPOS;
 * in the Inter faces, GSUB listing cyrl alone (and a renamed latn), or GPOS without DFLT and latn, or GSUB and GPOS
 * without script lists or with empty ones. `kept`: whether the texts of all the faces are kept.
 */
const VARIANTS: { name: string; kept: boolean; change?: (data: Uint8Array, file: string) => Uint8Array }[] = [
  { name: 'the test fonts', kept: true },
  { name: 'the test fonts with DFLT and latn renamed', kept: false, change: (data) => withScriptsRenamed(data, { DFLT: 'zz00', latn: 'zz01' }) },
  { name: "Inter's GSUB listing cyrl alone", kept: false, change: (data, file) => (file.startsWith('Inter') ? withScriptsRenamed(data, { DFLT: 'cyrl', latn: 'zz01' }, ['GSUB']) : data) },
  { name: "Inter's GPOS without DFLT and latn", kept: false, change: (data, file) => (file.startsWith('Inter') ? withScriptsRenamed(data, { DFLT: 'zz00', latn: 'zz03' }, ['GPOS']) : data) },
  { name: 'Inter without script lists', kept: true, change: (data, file) => (file.startsWith('Inter') ? withScriptList(data, 'absent') : data) },
  { name: 'Inter with empty script lists', kept: true, change: (data, file) => (file.startsWith('Inter') ? withScriptList(data, 'empty') : data) },
];
const fonts = (variant: (typeof VARIANTS)[number]): FontInput[] =>
  FILES.map(([family, weight, style, file]) => {
    const data = new Uint8Array(DATA.get(file)!);
    return { family, weight, style, data: variant.change ? variant.change(data, file) : data };
  });

const TEXTS = {
  greek: 'Αθήνα 2026, καλημέρα',
  // With a ligature in Inter (the arrow).
  latin: 'AVATAR WAVE To office -> affiliate',
  cyrillic: 'Москва 2026, привет',
  hebrew: 'שלום עולם',
  arabic: 'مرحبا السلام',
};
type Script = keyof typeof TEXTS;
const ORDERS: Script[][] = [
  ['greek', 'latin', 'cyrillic', 'hebrew', 'arabic'],
  ['arabic', 'hebrew', 'cyrillic', 'latin', 'greek'],
  ['latin', 'greek', 'arabic', 'cyrillic', 'hebrew'],
  ['cyrillic', 'arabic', 'greek', 'hebrew', 'latin'],
];

/**
 * Letter `n` of the texts in `order`, in Inter (the right-to-left ones from the fallback fonts), in bold, and in
 * Mono, each followed by a number no other letter has: a text found in the memory is followed by one laid out.
 */
const letterOf = (order: Script[], n: number): DocumentNode => {
  const content: Block[] = [];
  const own = (k: number): string => ` ${n * 100 + k}`;
  order.forEach((script, k) => content.push(paragraph([`${TEXTS[script]}${own(k)}`])));
  content.push(paragraph(order.map((script, k) => text(`${TEXTS[script]}${own(10 + k)} `, { weight: 700 }))));
  [...order].reverse().forEach((script, k) => content.push(paragraph([text(`${TEXTS[script]}${own(20 + k)}`, { font: 'Mono' })])));
  return {
    meta: { title: 'Greetings', author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
    page: { ...A4, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
    style: { font: 'Inter', size: 10 },
    content,
  };
};

/** What `statesOf` gives for one text measured, or for one font object once the render has ended. */
interface State {
  label: string;
  width?: number;
  glyphs?: string;
  laidOut?: boolean;
  state?: string;
  /** For a text kept for the writer: the glyph ids of its run and its positions, or none. */
  run?: string;
  /**
   * For a text measured without a shaping of its own and not answered by the book's own widths: whether it was found
   * in the text memory, looked for and not found, or laid out without being looked for.
   */
  memory?: 'found' | 'not found' | 'not looked for';
}

/** fontkit's font class, whose `layout` the test watches. */
const FONT_CLASS = Object.getPrototypeOf(fontkit.create(DATA.get('Inter-Regular.ttf')!)) as { layout: (...args: unknown[]) => unknown };

/** The font objects that laid a text out since they were last taken out: `FONT_CLASS.layout` watched until `vi.restoreAllMocks`. */
const watchLayouts = (): Set<unknown> => {
  const laid = new Set<unknown>();
  const layout = FONT_CLASS.layout;
  vi.spyOn(FONT_CLASS, 'layout').mockImplementation(function (this: unknown, ...args: unknown[]) {
    laid.add(this);
    return layout.apply(this, args);
  });
  return laid;
};

/** Makes the layout engine and the character map processor of a font object, as its first layout would. */
const makeEngines = (font: unknown): void => {
  if (font === undefined) return;
  void (font as { _layoutEngine: unknown })._layoutEngine;
  void (font as { _cmapProcessor: unknown })._cmapProcessor;
};

/** Measures `text` in `face` of `book` and gives what `State` holds of it (`laid`: from `watchLayouts`). */
const measured = (book: FontBook, laid: Set<unknown>, measure: () => number, face: Face, label: string): State => {
  laid.delete(face._font);
  const width = measure.call(book);
  const laidOut = laid.has(face._font);
  const font = face._font as object;
  return { label: `${face.key} ${label}`, width, glyphs: stateOf(font, true), laidOut, ...(laidOut ? { state: stateOf(font) } : {}) };
};

/**
 * Renders `document` and gives, for each text the render measures, its width and the glyphs of the font object of its
 * face, with the whole state of that object when it laid a text out meanwhile; for each text kept for the writer, the
 * run kept; then, once the render has ended, the whole state of the font object each face's texts were drawn with.
 * Each face's layout engine and character map processor are made before its first text, as its first layout would
 * make them, so that the states compare the same objects whether or not that text is found in the memory.
 */
const statesOf = async (document: DocumentNode, options: RenderOptions): Promise<State[]> => {
  const states: State[] = [];
  const faces = new Set<Face>();
  const laid = watchLayouts();
  const measure = FontBook.prototype.measure;
  vi.spyOn(FontBook.prototype, 'measure').mockImplementation(function (this: FontBook, face, ...rest) {
    if (!faces.has(face)) {
      faces.add(face);
      makeEngines(face._font);
      makeEngines(face._draw);
    }
    let width = 0;
    const [hits, misses] = [textMemory.hits, textMemory.misses];
    const state = measured(this, laid, () => (width = measure.call(this, face, ...rest)), face, JSON.stringify(rest[0]));
    if (rest[3] === undefined) {
      if (textMemory.hits > hits) state.memory = 'found';
      else if (textMemory.misses > misses) state.memory = 'not found';
      else if (state.laidOut) state.memory = 'not looked for';
    }
    states.push(state);
    return width;
  });
  const keep = FontBook.prototype.keepForDrawing;
  vi.spyOn(FontBook.prototype, 'keepForDrawing').mockImplementation(function (this: FontBook, face, text, size, features, script) {
    keep.call(this, face, text, size, features, script);
    const run = this.keptRun(face, text, size, this.ownFeatures(face, features), undefined, script);
    states.push({ label: `${face.key} ${JSON.stringify(text)} kept for the writer`, run: run ? `${run.glyphs.map((glyph) => glyph.id).join(' ')} / ${[...run.positions].join(' ')}` : 'none' });
  });
  try {
    await render(document, options);
  } finally {
    vi.restoreAllMocks();
  }
  for (const face of faces) if (face._draw !== undefined) states.push({ label: `${face.key} drawn`, state: stateOf(face._draw as object) });
  return states;
};

/**
 * Compares the states of the same steps with the memory (`kept`) and without it; gives what was compared: texts found
 * in the memory, whole states, and of those the ones after a text of the same face found in the memory, and runs.
 */
const compare = (kept: State[], shaped: State[], where: string): { found: number; states: number; afterFound: number; runs: number } => {
  expect(kept.map(({ label }) => label)).toEqual(shaped.map(({ label }) => label));
  const counts = { found: 0, states: 0, afterFound: 0, runs: 0 };
  const lastFound = new Set<string>();
  for (const [i, one] of kept.entries()) {
    const other = shaped[i]!;
    const at = `${where}, ${i}: ${one.label}`;
    const face = one.label.slice(0, one.label.indexOf(' '));
    expect([at, one.width, one.run], 'width and run').toEqual([at, other.width, other.run]);
    if (one.glyphs !== other.glyphs) expect(`${at}\n${one.glyphs}`).toBe(`${at}\n${other.glyphs}`);
    if (one.run !== undefined && one.run !== 'none') counts.runs += 1;
    if (one.laidOut === false && other.laidOut === true) {
      counts.found += 1;
      lastFound.add(face);
    }
    // A text laid out without the memory may be found in it: then only the next one laid out in both tells.
    if (one.state === undefined || other.state === undefined) continue;
    if (one.state !== other.state) expect(`${at}\n${one.state}`).toBe(`${at}\n${other.state}`);
    counts.states += 1;
    if (lastFound.delete(face)) counts.afterFound += 1;
  }
  return counts;
};

// The memory keeps and finds texts in these tests: fontkit's layout code is the published one (`textMemoryOpen`),
// read once for the file before any test watches a function of fontkit's.
beforeAll(() => {
  expect(textMemoryOpen()).toBe(true);
});

beforeEach(() => {
  fontMemory.clear();
  textMemory.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the font objects after texts found in the memory', () => {
  for (const variant of VARIANTS) {
    it(`are as after shaping every text, in renders, in ${variant.name}`, { timeout: 120_000 }, async () => {
      const total = { found: 0, states: 0, afterFound: 0, runs: 0 };
      // Twice over, so that the second time round every text was kept by an earlier render, if it can be.
      for (const [n, order] of [...ORDERS, ...ORDERS].entries()) {
        const document = letterOf(order, n);
        const options = { fonts: fonts(variant), fallbackFonts: ['Mono', 'Noto Sans Hebrew', 'Noto Sans Arabic'] };
        const kept = await statesOf(document, { ...options, rememberText: true });
        const counts = compare(kept, await statesOf(document, options), order.join(' '));
        for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += counts[key];
      }
      expect(total.states).toBeGreaterThan(100);
      expect(total.runs).toBeGreaterThan(40);
      if (variant.kept) {
        expect(total.found).toBeGreaterThan(100);
        // A text of a face found in the memory, then one of the same face laid out, in the same render.
        expect(total.afterFound).toBeGreaterThan(20);
      }
    });

    // Only where every face keeps its texts: elsewhere a render keeps too little to stop using the memory.
    if (variant.kept) it(`are as after shaping every text, before and after a render stops using the memory, and in the next render, in ${variant.name}`, { timeout: 120_000 }, async () => {
      // A bound small enough that each render keeps half of it without finding a text before it ends, and then looks
      // up and keeps no more: its later texts are laid out without the memory, and the next render finds what it kept.
      const memory = textMemory as unknown as { maxBytes: number };
      const bound = memory.maxBytes;
      memory.maxBytes = 12_000;
      try {
        const total = { found: 0, states: 0, afterFound: 0, runs: 0 };
        const looked = { found: 0, 'not found': 0, 'not looked for': 0 };
        for (const [n, order] of [...ORDERS, ...ORDERS].entries()) {
          const document = letterOf(order, n);
          const options = { fonts: fonts(variant), fallbackFonts: ['Mono', 'Noto Sans Hebrew', 'Noto Sans Arabic'] };
          const kept = await statesOf(document, { ...options, rememberText: true });
          const counts = compare(kept, await statesOf(document, options), order.join(' '));
          for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += counts[key];
          for (const { memory: how } of kept) if (how !== undefined) looked[how] += 1;
        }
        expect(total.states).toBeGreaterThan(100);
        // Texts found, texts looked for before the render stopped using the memory, and texts laid out after it.
        expect(looked.found).toBeGreaterThan(20);
        expect(looked['not found']).toBeGreaterThan(20);
        expect(looked['not looked for']).toBeGreaterThan(20);
        expect(total.afterFound).toBeGreaterThan(5);
      } finally {
        memory.maxBytes = bound;
      }
    });

    it(`are as after shaping every text, measured one by one in a book, in ${variant.name}`, () => {
      // Without a render's own look-ups of each character, which make most of the glyphs a text is shaped from.
      const total = { found: 0, states: 0, afterFound: 0, runs: 0 };
      for (const [n, order] of [...ORDERS, ...ORDERS].entries()) {
        const steps: State[][] = [];
        for (const withMemory of [true, false]) {
          const book = new FontBook(fonts(variant), { memory: fontMemory, ...(withMemory ? { textMemory } : {}) });
          const faces = ['Inter', 'Mono'].map((family) => book.face(family, 400, false));
          for (const face of faces) makeEngines(face._font);
          const laid = watchLayouts();
          const states: State[] = [];
          order.forEach((script, k) => {
            for (const word of [...TEXTS[script].split(' '), String(n * 100 + k)]) {
              for (const face of faces) states.push(measured(book, laid, () => book.measure(face, word, 10), face, JSON.stringify(word)));
            }
          });
          vi.restoreAllMocks();
          steps.push(states);
        }
        const counts = compare(steps[0]!, steps[1]!, order.join(' '));
        for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += counts[key];
      }
      expect(total.states).toBeGreaterThan(100);
      if (variant.kept) {
        expect(total.found).toBeGreaterThan(50);
        expect(total.afterFound).toBeGreaterThan(20);
      }
    });
  }
});
