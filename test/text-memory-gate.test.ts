// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The text memory (`rememberText`) keeps and finds texts only when fontkit's layout code is the code of the version
// this package depends on, exactly as it is published: each fingerprint `FONTKIT_LAYOUT_CODE` lists is that of
// fontkit 3.0.0's source text; any listed function, or any the faster lookups check, with other code or not where
// that version has it shuts the memory for the process, and renders with `rememberText: true` then keep nothing,
// find nothing, put nothing on the font objects and give the bytes of `rememberText: false`; the answer is read once
// per process, on the first render that asks for the memory, and never without one.

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import { FONTKIT_LAYOUT_CODE, FONTKIT_LOOKUP_CODE, fasterLookups, textMemoryGate, textMemoryOpen } from '../src/fonts.ts';
import { loadFonts } from '../examples/files.ts';
import { letter } from '../examples/letter.ts';
import { loadFont } from './support/fixtures.ts';
import { withTable, withTablesRenamed } from './support/font-tables.ts';

type Entry = typeof import('../src/index.ts');
type Fonts = typeof import('../src/fonts.ts');
type Inner = Record<string, unknown>;
type Members = Record<string, unknown>;
type Made = (new (...args: never[]) => unknown) & { prototype: Members };

/** The package's entry and its font module, loaded afresh, as in a new process: nothing checked or kept before. */
const fresh = async (): Promise<{ entry: Entry; fonts: Fonts }> => {
  vi.resetModules();
  const entry = await import('../src/index.ts');
  const fonts = await import('../src/fonts.ts');
  return { entry, fonts };
};

const INTER = loadFont('Inter-Regular.ttf');
const EMPTY = new Uint8Array(0);
const fontOf = (data: Uint8Array): Inner => fontkit.create(data) as unknown as Inner;
const classOf = (value: unknown): Made => (value as { constructor: Made }).constructor;
const glyphOf = (font: Inner): unknown => (font.getGlyph as (id: number, codePoints: number[]) => unknown).call(font, 1, [0x41]);

/**
 * fontkit's classes, reached from font objects of the test's own fonts, not from the small fonts the package checks
 * with: a TrueType font, the same with an `sbix` table, with `COLR` and `CPAL` tables, and with a `CFF ` table in
 * place of its `glyf` table, so that `getGlyph` makes a glyph of each class.
 */
const trueType = fontOf(INTER);
const layoutEngine = trueType._layoutEngine as Inner;
const engine = layoutEngine.engine as Inner;
const gsubClass = classOf(engine.GSUBProcessor);
const ttfGlyphClass = classOf(glyphOf(trueType));
const CLASSES: Readonly<Record<string, Made>> = {
  TTFFont: classOf(trueType),
  LayoutEngine: classOf(layoutEngine),
  OTLayoutEngine: classOf(engine),
  OTProcessor: classOf(Object.getPrototypeOf(gsubClass.prototype)),
  GSUBProcessor: gsubClass,
  GPOSProcessor: classOf(engine.GPOSProcessor),
  Glyph: classOf(Object.getPrototypeOf(ttfGlyphClass.prototype)),
  TTFGlyph: ttfGlyphClass,
  SBIXGlyph: classOf(glyphOf(fontOf(withTable(INTER, 'sbix', EMPTY)))),
  COLRGlyph: classOf(glyphOf(fontOf(withTable(withTable(INTER, 'COLR', EMPTY), 'CPAL', EMPTY)))),
  CFFGlyph: classOf(glyphOf(fontOf(withTable(withTablesRenamed(INTER, ['glyf']), 'CFF ', EMPTY)))),
};
/** The classes of the processors' methods, by the prefixes the tables name them with. */
const PREFIXES: Readonly<Record<string, string>> = { GSUB: 'GSUBProcessor', GPOS: 'GPOSProcessor' };

/** The function a name of the table stands for: a class, or a method or getter its class has (`Class.name`). */
const functionOf = (name: string): unknown => {
  const dot = name.indexOf('.');
  if (dot < 0) return CLASSES[name];
  const owner = CLASSES[PREFIXES[name.slice(0, dot)] ?? name.slice(0, dot)];
  const property = owner === undefined ? undefined : Object.getOwnPropertyDescriptor(owner.prototype, name.slice(dot + 1));
  return property?.get ?? property?.value;
};

/** The fingerprint the package keeps of a function's source text: its 53-bit cyrb53 hash in hex, and its length. */
const fingerprintOf = (fn: unknown): string => {
  const text = Function.prototype.toString.call(fn);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ unit, 2654435761);
    h2 = Math.imul(h2 ^ unit, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')}:${text.length}`;
};

/** fontkit's code changed in the process: the method `name` of a class replaced by a wrapper that calls it. */
const changed = (owner: Members, name: string): (() => void) => {
  const original = owner[name] as (...args: unknown[]) => unknown;
  owner[name] = function (this: unknown, ...args: unknown[]) {
    return original.apply(this, args);
  };
  return () => {
    owner[name] = original;
  };
};

/** fontkit's code changed in the process: the getter `name` of a class replaced by one that calls it. */
const changedGetter = (owner: Members, name: string): (() => void) => {
  const property = Object.getOwnPropertyDescriptor(owner, name)!;
  Object.defineProperty(owner, name, {
    ...property,
    get(this: unknown) {
      return property.get!.call(this);
    },
  });
  return () => {
    Object.defineProperty(owner, name, property);
  };
};

/**
 * fontkit's code as published, laid out otherwise: each layout engine fontkit makes gets fontkit's own `layout` as a
 * property of its own (when its constructor sets `font`), instead of finding it on its class.
 */
const layoutOnTheEngine = (): (() => void) => {
  const prototype = CLASSES.LayoutEngine!.prototype;
  const layout = prototype.layout;
  Object.defineProperty(prototype, 'font', {
    configurable: true,
    set(this: object, value: unknown) {
      Object.defineProperty(this, 'font', { value, writable: true, enumerable: true, configurable: true });
      Object.defineProperty(this, 'layout', { value: layout, writable: true, enumerable: false, configurable: true });
    },
  });
  return () => {
    delete prototype.font;
  };
};

afterEach(() => {
  textMemoryGate.expected = FONTKIT_LAYOUT_CODE;
  textMemoryGate.open = undefined;
  fasterLookups.expected = FONTKIT_LOOKUP_CODE;
  vi.restoreAllMocks();
});

describe('the fingerprints of the layout code the text memory needs', () => {
  it("are those of fontkit 3.0.0's source text, each function reached from fontkit's objects of other fonts", () => {
    const installed = JSON.parse(readFileSync(new URL('../node_modules/fontkit/package.json', import.meta.url), 'utf8')) as { version: string };
    expect(installed.version).toBe('3.0.0');
    for (const name of Object.keys(FONTKIT_LAYOUT_CODE)) expect(typeof functionOf(name), name).toBe('function');
    const found = Object.fromEntries(Object.keys(FONTKIT_LAYOUT_CODE).map((name) => [name, fingerprintOf(functionOf(name))]));
    expect(found).toEqual(FONTKIT_LAYOUT_CODE);
  });

  it('open the text memory with fontkit as it is published', () => {
    expect(textMemoryOpen()).toBe(true);
    expect(textMemoryGate.open).toBe(true);
  });

  it('shut it when any one of them is not the function fontkit 3.0.0 has', () => {
    for (const name of Object.keys(FONTKIT_LAYOUT_CODE)) {
      textMemoryGate.expected = { ...FONTKIT_LAYOUT_CODE, [name]: '00000000000000:0' };
      textMemoryGate.open = undefined;
      expect([name, textMemoryOpen()]).toEqual([name, false]);
    }
    textMemoryGate.expected = FONTKIT_LAYOUT_CODE;
    textMemoryGate.open = undefined;
    expect(textMemoryOpen()).toBe(true);
  });

  it('shut it when any one function the faster lookups check is not the one fontkit 3.0.0 has', { timeout: 60_000 }, async () => {
    // In modules loaded afresh for each: the faster lookups keep fontkit's glyph iterator once they have checked it.
    for (const name of Object.keys(FONTKIT_LOOKUP_CODE)) {
      const { fonts } = await fresh();
      fonts.fasterLookups.expected = { ...FONTKIT_LOOKUP_CODE, [name]: '00000000000000:0' };
      expect([name, fonts.textMemoryOpen()]).toEqual([name, false]);
    }
  });
});

const { document, assets } = letter();
const options = { fonts: loadFonts(), assets };

/** The font objects the renders of a book measure with, and draw with, from now on. */
const watchFonts = (fonts: Fonts): Set<object> => {
  const made = new Set<object>();
  const measure = fonts.FontBook.prototype.measure;
  vi.spyOn(fonts.FontBook.prototype, 'measure').mockImplementation(function (this: InstanceType<Fonts['FontBook']>, face, ...rest) {
    made.add(face._font as object);
    if (face._draw !== undefined) made.add(face._draw as object);
    return measure.call(this, face, ...rest);
  });
  return made;
};

const FAKES: { name: string; fake: () => () => void }[] = [
  { name: "a function the faster lookups check too has other code (the script selection)", fake: () => changed(CLASSES.OTProcessor!.prototype, 'selectScript') },
  { name: "a function is not where fontkit 3.0.0 has it (the layout engine's layout, on each engine)", fake: layoutOnTheEngine },
  { name: 'a function only the text memory checks has other code (getGlyph)', fake: () => changed(CLASSES.TTFFont!.prototype, 'getGlyph') },
  { name: "a getter only the text memory checks has other code (a glyph's advance)", fake: () => changedGetter(CLASSES.Glyph!.prototype, 'advanceWidth') },
];

describe('renders with rememberText: true', () => {
  it('keep and find texts with fontkit as it is published (the documents the cases below render)', { timeout: 60_000 }, async () => {
    const { entry, fonts } = await fresh();
    const made = watchFonts(fonts);
    const off = await entry.render(document, options);
    const cold = await entry.render(document, { ...options, rememberText: true });
    expect(fonts.textMemory.size).toBeGreaterThan(0);
    const warm = await entry.render(document, { ...options, rememberText: true });
    expect(fonts.textMemory.hits).toBeGreaterThan(0);
    expect([...made].some((font) => Object.hasOwn(font, 'getGlyph'))).toBe(true);
    expect([cold.sha256, warm.sha256]).toEqual([off.sha256, off.sha256]);
  });

  for (const { name, fake } of FAKES) {
    it(`when ${name}: keep nothing, find nothing, put no getGlyph on a font object, and give the bytes of rememberText: false`, { timeout: 60_000 }, async () => {
      const undo = fake();
      try {
        const { entry, fonts } = await fresh();
        const made = watchFonts(fonts);
        const off = await entry.render(document, options);
        const cold = await entry.render(document, { ...options, rememberText: true });
        const warm = await entry.render(document, { ...options, rememberText: true });
        expect(made.size).toBeGreaterThan(4);
        expect([fonts.textMemory.size, fonts.textMemory.hits, fonts.textMemory.misses]).toEqual([0, 0, 0]);
        expect([...made].filter((font) => Object.hasOwn(font, 'getGlyph'))).toEqual([]);
        expect([cold.sha256, warm.sha256]).toEqual([off.sha256, off.sha256]);
      } finally {
        undo();
      }
    });
  }

  it('read the answer once per process, on the first render that asks for the memory, and never without one', { timeout: 60_000 }, async () => {
    const { entry, fonts } = await fresh();
    await entry.render(document, options);
    await entry.render(document, { ...options, rememberText: false });
    await entry.render(document, { ...options, rememberText: true, rememberFonts: false });
    expect(fonts.textMemoryGate.open).toBe(undefined);
    await entry.render(document, { ...options, rememberText: true });
    expect(fonts.textMemoryGate.open).toBe(true);
    // Not read again: a later render keeps and finds texts by the first answer.
    fonts.textMemoryGate.expected = {};
    const misses = fonts.textMemory.misses;
    await entry.render(document, { ...options, rememberText: true });
    expect(fonts.textMemory.hits).toBeGreaterThan(0);
    expect(fonts.textMemory.misses).toBeGreaterThanOrEqual(misses);
    expect(fonts.textMemoryGate.open).toBe(true);
  });
});
