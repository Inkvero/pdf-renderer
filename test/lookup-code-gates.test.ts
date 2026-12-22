// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The faster lookups and the text memory with the font checks built in: both stay open on the pinned fontkit; every
// fontkit function the copied lookup code replaces or calls is one whose code the gate checks; a text kept by one
// render is found by the next, with the same bytes; and when fontkit's code is not the pinned one, the copy stands
// aside, the text memory stays shut and the work of layout is still counted.

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import { GlyphInfo, OTProcessor } from 'fontkit/shapers/DefaultShaper';
import { FONTKIT_LOOKUP_CODE, FontBook, fingerprint, fontMemory, textMemory } from '../src/fonts.ts';
import { clearMemory, fontLookups, paragraph, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';

type Fonts = typeof import('../src/fonts.ts');
type Entry = typeof import('../src/index.ts');
type Methods = Record<string, unknown>;

const fresh = async (): Promise<{ entry: Entry; fonts: Fonts }> => {
  vi.resetModules();
  return { entry: await import('../src/index.ts'), fonts: await import('../src/fonts.ts') };
};

const options = (more: Partial<RenderOptions> = {}): RenderOptions => ({
  fonts: [
    { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
    { family: 'Inter', weight: 700, style: 'normal', data: loadFont('Inter-Bold.ttf') },
  ],
  ...more,
});

const document: DocumentNode = {
  meta: { title: 'Order', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [
    paragraph(['Office supplies for the AVATAR WAVE fluffy affine order: 1/2 off.']),
    paragraph(['To Tavern Yard, Wave Avenue 7. Delivered office-ready, fully affixed.']),
  ],
};

/** fontkit 3.0.0's processor classes and character map class, as a font object of the pinned fontkit has them. */
const classes = (): Record<string, Methods> => {
  const font = fontkit.create(loadFont('Inter-Regular.ttf')) as unknown as {
    _layoutEngine: { engine: { GSUBProcessor: object; GPOSProcessor: object } };
    _cmapProcessor: object;
  };
  const { GSUBProcessor, GPOSProcessor } = font._layoutEngine.engine;
  return {
    OTProcessor: OTProcessor.prototype as Methods,
    GSUB: Object.getPrototypeOf(GSUBProcessor) as Methods,
    GPOS: Object.getPrototypeOf(GPOSProcessor) as Methods,
  };
};

/** The code of a function as `FONTKIT_LOOKUP_CODE` fingerprints it. */
const codeOf = (fn: unknown): string => fingerprint(Function.prototype.toString.call(fn as () => unknown));

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

describe('the lookup code with the font checks', () => {
  it('leaves the faster lookups and the text memory open on the pinned fontkit', async () => {
    expect(fontLookups()).toStrictEqual({ fast: true });
    const { entry, fonts } = await fresh();
    await entry.render(document, options({ rememberText: true }));
    expect(fonts.textMemoryOpen()).toBe(true);
    expect(entry.fontLookups()).toStrictEqual({ fast: true });
  });

  it("checks the code of every fontkit function the copied lookups replace or call, as fontkit 3.0.0's", () => {
    const folder = new URL('../src/vendor/fontkit-lookups/', import.meta.url);
    const source = ['counted.ts', 'lookups.ts'].map((file) => readFileSync(new URL(file, folder), 'utf8')).join('\n');
    const called = new Set<string>();
    for (const [, name] of source.matchAll(/\bthis\.([A-Za-z_]\w*)\(/g)) called.add(name!);
    for (const [, name] of source.matchAll(/\boriginal\.([A-Za-z_]\w*)\b/g)) called.add(name!);
    // The methods the copy puts in fontkit's place.
    for (const name of ['applyLookups', 'applyLookupList', 'applyChainingContext', 'coverageIndex', 'match', 'getClassID', 'lookupsForFeatures']) called.add(name);
    called.delete('call');
    const owners = classes();
    const keys: string[] = [];
    for (const name of called) {
      // A method of the GSUB or GPOS processor where it has one of its own, otherwise of the OpenType processor.
      const own = (['GSUB', 'GPOS'] as const).filter((owner) => Object.hasOwn(owners[owner]!, name));
      const where = own.length > 0 ? own : Object.hasOwn(owners.OTProcessor!, name) ? ['OTProcessor'] : [];
      expect(where, name).not.toEqual([]);
      for (const owner of where) keys.push(`${owner}.${name}`);
    }
    for (const key of keys) {
      const [owner, name] = key.split('.') as [string, string];
      expect(FONTKIT_LOOKUP_CODE[key], key).toBe(codeOf(owners[owner]![name]));
    }
    // The class of the glyphs the copy makes.
    expect(source).toMatch(/new GlyphInfo\(/);
    expect(FONTKIT_LOOKUP_CODE.GlyphInfo).toBe(codeOf(GlyphInfo));
  });

  it('finds every text one render kept in the next, with the same bytes', { timeout: 60_000 }, async () => {
    clearMemory();
    const off = await render(document, options());
    const first = await render(document, options({ rememberText: true }));
    const kept = textMemory.size;
    expect(kept).toBeGreaterThan(0);
    const misses = textMemory.misses;
    const hits = textMemory.hits;
    const second = await render(document, options({ rememberText: true }));
    expect(textMemory.misses).toBe(misses);
    expect(textMemory.hits - hits).toBeGreaterThanOrEqual(kept);
    expect(textMemory.size).toBe(kept);
    expect([first.sha256, second.sha256]).toEqual([off.sha256, off.sha256]);
  });

  it('counts the layout with a kept font into each render that lays it out', { timeout: 60_000 }, async () => {
    const counts = globalThis as { __fontCounts?: Record<string, unknown> };
    try {
      clearMemory();
      const seen: Record<string, unknown>[] = [];
      for (let i = 0; i < 2; i += 1) {
        counts.__fontCounts = {};
        await render(document, options());
        seen.push(counts.__fontCounts);
      }
      expect(fontMemory.hits).toBeGreaterThan(0);
      expect(seen[0]!.steps).toBeGreaterThan(0);
      expect([seen[1]!.steps, seen[1]!.stepsPerCharacter]).toEqual([seen[0]!.steps, seen[0]!.stepsPerCharacter]);
    } finally {
      delete counts.__fontCounts;
    }
  });

  it("puts the guard's members on the font objects of a book", () => {
    const book = new FontBook(options().fonts!, { memory: fontMemory });
    const font = book.face('Inter', 400, false)._font as object;
    for (const member of ['_getTableStream', '_decodeTable', '_getBaseGlyph', '_getGlyphForCharacters', 'layout']) expect(Object.hasOwn(font, member), member).toBe(true);
    expect(Object.hasOwn(font, 'getGlyph')).toBe(false);
  });

  it("stands aside when fontkit's code changed, keeps the text memory shut, and still counts the work of layout", { timeout: 60_000 }, async () => {
    const owner = OTProcessor.prototype as Methods;
    const applyLookups = owner.applyLookups as (...args: unknown[]) => unknown;
    owner.applyLookups = function (this: unknown, ...args: unknown[]) {
      return applyLookups.apply(this, args);
    };
    const counts = globalThis as { __fontCounts?: Record<string, unknown> };
    try {
      const { entry, fonts } = await fresh();
      expect(entry.fontLookups()).toStrictEqual({ fast: false, reason: 'version' });
      const off = await entry.render(document, options());
      counts.__fontCounts = {};
      const remembered = await entry.render(document, options({ rememberText: true }));
      expect(fonts.textMemoryOpen()).toBe(false);
      expect(fonts.textMemory.size).toBe(0);
      expect(remembered.sha256).toBe(off.sha256);
      expect(counts.__fontCounts.layoutsFallback).toBeGreaterThan(0);
      expect(counts.__fontCounts.layoutsCopied).toBeUndefined();
      expect(counts.__fontCounts.steps).toBeGreaterThan(0);
    } finally {
      owner.applyLookups = applyLookups;
      delete counts.__fontCounts;
    }
  });
});
