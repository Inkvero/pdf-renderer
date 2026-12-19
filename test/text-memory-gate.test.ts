// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The text memory (`rememberText`) keeps and finds texts only when fontkit's layout code is the code of the version
// this package depends on, exactly as it is published: each fingerprint `FONTKIT_LAYOUT_CODE` lists is that of
// fontkit 3.0.0's source text; any listed function, or any the faster lookups check, with other code or not where
// that version has it, or a shaper chosen for a script other than the one that version chooses, shuts the memory for
// the process, and renders with `rememberText: true` then keep nothing, find nothing, put nothing on the font objects
// and give the bytes of `rememberText: false`; so does fontkit's script selection or glyph cache behaving otherwise
// than that version's (its default scripts changed, a cached glyph given for other code points, a call of `getGlyph`
// made again giving a new glyph or writing to a glyph cache), and any error while the code is checked; the scripts and
// shapers the package takes for that version's are read again from the installed fontkit; the answer is read once per
// process, on the first render that asks for the memory, and never without one.

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import { DefaultShaper, choose, forCodePoints, fromOpenType } from 'fontkit/shapers/DefaultShaper';
import type { ShaperClass } from 'fontkit/shapers/DefaultShaper';
import { FONTKIT_LAYOUT_CODE, FONTKIT_LOOKUP_CODE, FONTKIT_SCRIPTS, SHAPER_SCRIPTS, fasterLookups, textMemoryGate, textMemoryOpen } from '../src/fonts.ts';
import { A4, paragraph } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { loadFonts } from '../examples/files.ts';
import { letter } from '../examples/letter.ts';
import { loadFont } from './support/fixtures.ts';
import { withScriptsRenamed, withTable, withTablesRenamed } from './support/font-tables.ts';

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

/** fontkit's `registerShaper`, which gives a script another shaper for every later layout in the process. */
const registerShaper = (fontkit as unknown as { registerShaper(shaper: unknown, scripts?: string[]): void }).registerShaper;

/** The shapers fontkit 3.0.0 registers, each found by a script it is registered for. */
const SHAPER_TAGS: Readonly<Record<string, string>> = {
  DefaultShaper: 'latn',
  UniversalShaper: 'bali',
  ArabicShaper: 'arab',
  IndicShaper: 'deva',
  HangulShaper: 'hang',
  HebrewShaper: 'hebr',
  MyanmarShaper: 'mym2',
  ThaiShaper: 'thai',
};

/** The plan and the first glyph fontkit's default shaper is handed while Inter lays out a word. */
const shaping = ((): { plan: object; glyph: object } => {
  const plan = DefaultShaper.plan;
  let seen: { plan: object; glyph: object } | undefined;
  (DefaultShaper as { plan: ShaperClass['plan'] }).plan = function (this: unknown, ...args: Parameters<ShaperClass['plan']>) {
    seen ??= { plan: args[0], glyph: args[1][0]! };
    return plan.apply(this, args);
  };
  try {
    (fontOf(INTER).layout as (text: string) => unknown)('office');
  } finally {
    (DefaultShaper as { plan: ShaperClass['plan'] }).plan = plan;
  }
  return seen!;
})();

/**
 * fontkit's classes, reached from font objects of the test's own fonts, not from the small fonts the package checks
 * with: a TrueType font, the same with an `sbix` table, with `COLR` and `CPAL` tables, and with a `CFF ` table in
 * place of its `glyf` table, so that `getGlyph` makes a glyph of each class; the shapers as fontkit chooses them; and
 * the plan and the glyph a layout hands a shaper.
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
  ...Object.fromEntries(Object.entries(SHAPER_TAGS).map(([name, tag]) => [name, choose(tag) as unknown as Made])),
  ShapingPlan: classOf(shaping.plan),
  GlyphInfo: classOf(shaping.glyph),
};
/** The classes of the processors' methods, by the prefixes the tables name them with. */
const PREFIXES: Readonly<Record<string, string>> = { GSUB: 'GSUBProcessor', GPOS: 'GPOSProcessor' };

/** The functions the shaper `name` adds to a plan for Inter as stages, by their names. */
const stagesOf = (name: string): Map<string, unknown> => {
  const plan = new (CLASSES.ShapingPlan as unknown as new (font: unknown, script: string, direction: string) => { stages: unknown[] })(trueType, SHAPER_TAGS[name]!, 'ltr');
  (CLASSES[name] as unknown as { planFeatures(plan: object): void }).planFeatures(plan);
  return new Map(plan.stages.filter((stage) => typeof stage === 'function').map((stage) => [(stage as { name: string }).name, stage]));
};

/**
 * The function a name of the table stands for: a class, or a method or getter its class has (`Class.name`); for a
 * shaper, which fontkit uses by its static methods, the static method, and a function its `planFeatures` adds to a
 * plan as a stage (`Shaper:name`).
 */
const functionOf = (name: string): unknown => {
  const colon = name.indexOf(':');
  if (colon > 0) return stagesOf(name.slice(0, colon)).get(name.slice(colon + 1));
  const dot = name.indexOf('.');
  if (dot < 0) return CLASSES[name];
  const ownerName = PREFIXES[name.slice(0, dot)] ?? name.slice(0, dot);
  const owner = CLASSES[ownerName];
  const members = ownerName in SHAPER_TAGS ? owner : owner?.prototype;
  const property = members === undefined ? undefined : Object.getOwnPropertyDescriptor(members, name.slice(dot + 1));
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

/**
 * fontkit's own list of the default scripts (`DEFAULT_SCRIPTS` of its module): the array `selectScript` hands
 * `findScript` when a layout table lacks the script asked for, caught once from Inter's GSUB processor.
 */
const defaultScripts = ((): string[] => {
  const prototype = CLASSES.OTProcessor!.prototype;
  const findScript = prototype.findScript as (this: unknown, script: unknown) => unknown;
  let seen: string[] | undefined;
  prototype.findScript = function (this: unknown, script: unknown) {
    if (Array.isArray(script)) seen ??= script as string[];
    return findScript.call(this, script);
  };
  try {
    (engine.GSUBProcessor as { selectScript(script: string): unknown }).selectScript('zzzz');
  } finally {
    prototype.findScript = findScript;
  }
  return seen!;
})();

/** fontkit with `tag` taken out of its default scripts in place: no text of its functions changes. */
const withoutDefault = (tag: string): (() => void) => {
  const saved = [...defaultScripts];
  defaultScripts.splice(defaultScripts.indexOf(tag), 1);
  return () => {
    defaultScripts.splice(0, defaultScripts.length, ...saved);
  };
};

/**
 * fontkit whose second glyph cache finds a glyph by its id alone, for each font object fontkit makes: `getGlyph` then
 * gives a call with code points a glyph made for other code points of the same id, and no text of its functions
 * changes. A font object the font memory copies gets a plain cache, as it always does.
 */
const glyphCacheByIdAlone = (): (() => void) => {
  const prototype = CLASSES.TTFFont!.prototype;
  Object.defineProperty(prototype, '_glyphsByCharacters', {
    configurable: true,
    set(this: object, cache: Record<string, unknown>) {
      const byId = new Proxy(cache, {
        get: (target, key) => (typeof key === 'string' ? Object.entries(target).find(([known]) => known.split(':')[0] === key.split(':')[0])?.[1] : undefined),
      });
      Object.defineProperty(this, '_glyphsByCharacters', { value: byId, writable: true, enumerable: true, configurable: true });
    },
  });
  return () => {
    delete prototype._glyphsByCharacters;
  };
};

/**
 * fontkit whose second glyph cache is what `make` makes of the plain one, for each font object fontkit makes; no text
 * of its functions changes. A font object the font memory copies gets a plain cache, as it always does.
 */
const withGlyphCache = (make: (cache: Record<string, unknown>) => object): (() => void) => {
  const prototype = CLASSES.TTFFont!.prototype;
  Object.defineProperty(prototype, '_glyphsByCharacters', {
    configurable: true,
    set(this: object, cache: Record<string, unknown>) {
      Object.defineProperty(this, '_glyphsByCharacters', { value: make(cache), writable: true, enumerable: true, configurable: true });
    },
  });
  return () => {
    delete prototype._glyphsByCharacters;
  };
};

/**
 * fontkit whose second glyph cache gives each glyph it keeps once, then forgets it: a call of `getGlyph` made again
 * for code points other than those of the id's glyph makes a new glyph of the same id and code points, and the caches
 * hold after it what they held before, none of those glyphs.
 */
const glyphCacheGivingEachOnce = (): (() => void) =>
  withGlyphCache(
    (cache) =>
      new Proxy(cache, {
        get: (target, key) => {
          const glyph: unknown = Reflect.get(target, key);
          if (typeof key === 'string') delete target[key];
          return glyph;
        },
      }),
  );

/**
 * fontkit whose second glyph cache counts, in an entry of its own, each read that gives the glyph the read before it
 * gave: fontkit reads a glyph it finds kept twice in a row, to see that it has one and to give it, and a glyph it has
 * just made once, after writing it. A call of `getGlyph` made again then gives the glyph it gave the first time, and
 * writes to the cache.
 */
const glyphCacheCountingRepeats = (): (() => void) =>
  withGlyphCache((cache) => {
    let last: unknown;
    return new Proxy(cache, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key);
        if (value !== undefined && value === last) target.repeats = ((target.repeats as number | undefined) ?? 0) + 1;
        last = value;
        return value;
      },
    });
  });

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
    // Every static method of each shaper is listed, and nothing else of it; so is every stage it adds, in order.
    for (const name of Object.keys(SHAPER_TAGS)) {
      const own = Object.entries(Object.getOwnPropertyDescriptors(CLASSES[name]!)).filter(([, property]) => typeof property.value === 'function');
      const listed = Object.keys(FONTKIT_LAYOUT_CODE).filter((key) => key.startsWith(`${name}.`));
      expect(listed.map((key) => key.slice(name.length + 1)).sort()).toEqual(own.map(([key]) => key).sort());
      const stages = Object.keys(FONTKIT_LAYOUT_CODE).filter((key) => key.startsWith(`${name}:`));
      expect(stages.map((key) => key.slice(name.length + 1))).toEqual([...stagesOf(name).keys()]);
    }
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

describe('the scripts fontkit chooses a shaper for', () => {
  it("are the values of fontkit 3.0.0's Unicode script map, in its order, read again from the installed source", () => {
    const source = readFileSync(new URL('../node_modules/fontkit/dist/node/shapers/DefaultShaper.js', import.meta.url), 'utf8');
    const start = source.indexOf('const UNICODE_SCRIPTS = {');
    const map = source.slice(start, source.indexOf('\n};', start));
    const values = [...map.matchAll(/^\t\w+: (\[[^\]\n]*\]|"[^"\n]*"),?$/gm)].map((match) => JSON.parse(match[1]!) as string | string[]);
    expect(values.length).toBe(map.split('\n').length - 1);
    expect(values).toEqual(FONTKIT_SCRIPTS);
    for (const tag of FONTKIT_SCRIPTS.flat()) expect([tag, typeof fromOpenType(tag)]).toEqual([tag, 'string']);
    // What the shaper takes from a text: the value of its first character with a script of its own, or none.
    const given = new Set(FONTKIT_SCRIPTS.map((value) => JSON.stringify(value)));
    const seen = new Set<string>();
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint === 0xd800) codePoint = 0xe000;
      const value = forCodePoints([codePoint]);
      if (value !== undefined) seen.add(JSON.stringify(value));
    }
    expect([...seen].filter((value) => !given.has(value))).toEqual([]);
    // The scripts the renderer hands fontkit itself.
    for (const script of ['latn', 'grek', 'cyrl', 'hebr', 'arab']) expect(FONTKIT_SCRIPTS).toContain(script);
  });

  it('are given each shaper fontkit 3.0.0 registers as that version registers them', () => {
    expect(Object.keys(SHAPER_SCRIPTS).sort()).toEqual(Object.keys(SHAPER_TAGS).sort());
    for (const [name, tags] of Object.entries(SHAPER_SCRIPTS)) {
      const shaper = CLASSES[name] as unknown as ShaperClass;
      expect([name, shaper.name, [...shaper.scripts]]).toEqual([name, name, tags]);
      for (const tag of tags) expect([tag, choose(tag).name]).toEqual([tag, name]);
    }
    // Any other tag gets the default shaper.
    const registered = new Set(Object.values(SHAPER_SCRIPTS).flat());
    for (const tag of [...FONTKIT_SCRIPTS.flat(), 'dflt']) if (!registered.has(tag)) expect([tag, choose(tag).name]).toEqual([tag, 'DefaultShaper']);
  });

  it('shut the text memory when a script gets another shaper than fontkit 3.0.0 gives it', { timeout: 60_000 }, async () => {
    const indic = choose('deva');
    const thai = choose('thai');
    for (const [tag, shaper] of [['grek', indic], ['mymr', thai], ['deva', DefaultShaper], ['latn', thai], ['dflt', thai]] as const) {
      const before = choose(tag);
      registerShaper(shaper, [tag]);
      try {
        const { fonts } = await fresh();
        expect([tag, fonts.textMemoryOpen()]).toEqual([tag, false]);
      } finally {
        registerShaper(before, [tag]);
      }
    }
    const { fonts } = await fresh();
    expect(fonts.textMemoryOpen()).toBe(true);
  });
});

describe('what fontkit does where no checked text holds it', () => {
  it("shut the text memory when the script selection's default scripts lack DFLT, dflt or latn", { timeout: 60_000 }, async () => {
    expect(defaultScripts).toEqual(['DFLT', 'dflt', 'latn']);
    for (const tag of ['DFLT', 'dflt', 'latn']) {
      const undo = withoutDefault(tag);
      try {
        const { entry, fonts } = await fresh();
        expect([tag, entry.fontLookups().fast, fonts.textMemoryOpen()]).toEqual([tag, true, false]);
      } finally {
        undo();
      }
    }
    expect(defaultScripts).toEqual(['DFLT', 'dflt', 'latn']);
  });

  it('shut it when a cached glyph is given for other code points of the same id', { timeout: 60_000 }, async () => {
    const undo = glyphCacheByIdAlone();
    try {
      const { entry, fonts } = await fresh();
      expect([entry.fontLookups().fast, fonts.textMemoryOpen()]).toEqual([true, false]);
    } finally {
      undo();
    }
  });

  it('shut it when a call of getGlyph made again gives a new glyph of the same id and code points', { timeout: 60_000 }, async () => {
    // Each glyph a first call gives is fontkit 3.0.0's, and the caches are the same before and after the calls made
    // again: only the glyph a call made again gives is not the one it gave before.
    const undo = glyphCacheGivingEachOnce();
    try {
      const { entry, fonts } = await fresh();
      expect([entry.fontLookups().fast, fonts.textMemoryOpen()]).toEqual([true, false]);
      const off = await entry.render(document, options);
      const cold = await entry.render(document, { ...options, rememberText: true });
      const warm = await entry.render(document, { ...options, rememberText: true });
      expect([fonts.textMemory.size, fonts.textMemory.hits, fonts.textMemory.misses]).toEqual([0, 0, 0]);
      expect([cold.sha256, warm.sha256]).toEqual([off.sha256, off.sha256]);
    } finally {
      undo();
    }
  });

  it('shut it when a call of getGlyph made again gives the glyph it gave but writes to a glyph cache', { timeout: 60_000 }, async () => {
    // Each glyph a call gives, first or again, is fontkit 3.0.0's: only the entry the calls made again write differs.
    const undo = glyphCacheCountingRepeats();
    try {
      const { entry, fonts } = await fresh();
      expect([entry.fontLookups().fast, fonts.textMemoryOpen()]).toEqual([true, false]);
      const off = await entry.render(document, options);
      const cold = await entry.render(document, { ...options, rememberText: true });
      const warm = await entry.render(document, { ...options, rememberText: true });
      expect([fonts.textMemory.size, fonts.textMemory.hits, fonts.textMemory.misses]).toEqual([0, 0, 0]);
      expect([cold.sha256, warm.sha256]).toEqual([off.sha256, off.sha256]);
    } finally {
      undo();
    }
  });

  it('shut it on an error while the code is checked', { timeout: 60_000 }, async () => {
    // A font object without GDEF reads it from the class, where a getter that throws is put: none of the checked
    // functions' texts changes, and the faster lookups' checks read no GDEF.
    const prototype = CLASSES.TTFFont!.prototype;
    Object.defineProperty(prototype, 'GDEF', {
      configurable: true,
      get() {
        throw new Error('GDEF cannot be read');
      },
    });
    try {
      const { entry, fonts } = await fresh();
      expect([entry.fontLookups().fast, fonts.textMemoryOpen()]).toEqual([true, false]);
    } finally {
      delete prototype.GDEF;
    }
  });

  it("shut it when a shaper's static method is taken away or one is added", { timeout: 60_000 }, async () => {
    for (const [name, method] of [['IndicShaper', 'planFeatures'], ['HebrewShaper', 'planFeatures'], ['DefaultShaper', 'reorderMarks']] as const) {
      const shaper = CLASSES[name] as unknown as Members;
      const property = Object.getOwnPropertyDescriptor(shaper, method);
      if (property === undefined) Object.defineProperty(shaper, method, { value: (CLASSES.DefaultShaper as unknown as Members)[method], writable: true, configurable: true });
      else delete shaper[method];
      try {
        const { fonts } = await fresh();
        expect([name, method, fonts.textMemoryOpen()]).toEqual([name, method, false]);
      } finally {
        if (property === undefined) delete shaper[method];
        else Object.defineProperty(shaper, method, property);
      }
    }
    const { fonts } = await fresh();
    expect(fonts.textMemoryOpen()).toBe(true);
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
  { name: 'a cached glyph is given for other code points of the same id', fake: glyphCacheByIdAlone },
  {
    name: "a shaper registered by the caller (a copy of fontkit's default shaper, for latn)",
    fake: () => {
      registerShaper(class extends (DefaultShaper as unknown as new () => object) {}, ['latn']);
      return () => registerShaper(DefaultShaper, ['latn']);
    },
  },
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

  /** A note in Inter with one of its default scripts renamed in GSUB and GPOS, as one render keeps or finds it. */
  const note = (texts: string[]): DocumentNode => ({
    meta: { title: 'Note', author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
    page: { ...A4, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
    style: { font: 'Inter', size: 10 },
    content: texts.map((value) => paragraph([value])),
  });
  for (const [taken, renamed] of [['latn', 'DFLT'], ['DFLT', 'latn']] as const) {
    it(`when fontkit's default scripts lack ${taken}, for a font that lists ${taken} alone: keep nothing and give the bytes of rememberText: false`, { timeout: 60_000 }, async () => {
      const data = withScriptsRenamed(loadFont('Inter-Regular.ttf'), { [renamed]: 'zz00' });
      const with_ = (rememberText: boolean): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(data) }], rememberText });
      const undo = withoutDefault(taken);
      try {
        const { entry, fonts } = await fresh();
        const off = await entry.render(note(['office', 'Αθήνα -> Ρώμη', 'office']), with_(false));
        await entry.render(note(['Αθήνα -> Ρώμη']), with_(true));
        const on = await entry.render(note(['office', 'Αθήνα -> Ρώμη', 'office']), with_(true));
        expect([fonts.textMemory.size, fonts.textMemory.hits]).toEqual([0, 0]);
        expect(on.sha256).toBe(off.sha256);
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
