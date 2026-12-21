// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every glyph object fontkit makes for a font of a render is checked first and counted: the places in the pinned
// fontkit and pdfkit that make one are listed from their source text, and each way a render reaches them (layout,
// a kept text found again, the parts of a composite glyph, the subset and the widths pdfkit writes) is run.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import { FontBook, fontMemory, textMemory } from '../src/fonts.ts';
import type { Face, FontInput } from '../src/fonts.ts';
import { COLOUR_REFUSED } from '../src/font-file.ts';
import { madeByGuard } from '../src/font-guard.ts';
import { RenderError, clearMemory, paragraph, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { glyphOf, withMissingPart, withTables, zeros } from './support/font-build.ts';
import { loadFont } from './support/fixtures.ts';

// The files the library loads: fontkit's and pdfkit's builds for Node.
const fontkitDir = dirname(fileURLToPath(import.meta.resolve('fontkit')));
const pdfkitFile = fileURLToPath(import.meta.resolve('pdfkit'));

const filesOf = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesOf(join(dir, entry.name)) : entry.name.endsWith('.js') ? [join(dir, entry.name)] : [],
  );

/** Each line of `file` that matches `pattern`, as `method: text` with the class method it is in (one tab deep). */
const placesIn = (file: string, pattern: RegExp, base: string): string[] => {
  const lines = readFileSync(file, 'utf8').split('\n');
  const found: string[] = [];
  let method = '';
  for (const line of lines) {
    const head = /^(?:\t| {2})(?:static |get |async )?([A-Za-z_$][\w$]*)\(.*\) \{$/.exec(line);
    if (head) method = head[1]!;
    for (const match of line.matchAll(pattern)) found.push(`${relative(base, file)} ${method}: ${match[0]}`);
  }
  return found;
};

const INTER = loadFont('Inter-Regular.ttf');
const inter = (data: Uint8Array = INTER): FontInput[] => [{ family: 'Inter', weight: 400, style: 'normal', data }];

const document = (text: string): DocumentNode => ({
  meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [paragraph([text])],
});

// Accented letters: in Inter they are put together from parts.
const TEXT = 'Café crème, Ångström, señor: fine seeds.';

/** The glyph objects a font object holds, made by any maker: by id, and by id and code points. */
const glyphsOf = (font: unknown): object[] => {
  const inside = font as { _glyphs: Record<string, object | undefined>; _glyphsByCharacters: Record<string, object | undefined> };
  return [...Object.values(inside._glyphs), ...Object.values(inside._glyphsByCharacters)].filter((glyph) => glyph !== undefined) as object[];
};

const unchecked = (fonts: Iterable<unknown>): object[] => [...fonts].flatMap(glyphsOf).filter((glyph) => !madeByGuard(glyph));

/** Collects the font objects, for layout and for drawing, of every face a render measures with. */
const watchFaces = (): Set<unknown> => {
  const made = new Set<unknown>();
  const measure = FontBook.prototype.measure;
  vi.spyOn(FontBook.prototype, 'measure').mockImplementation(function (this: FontBook, face: Face, ...rest) {
    made.add(face._font).add(face._draw);
    return measure.call(this, face, ...rest);
  });
  return made;
};

const refusal = async (data: Uint8Array, text: string, options: Partial<RenderOptions> = {}): Promise<RenderError> => {
  try {
    await render(document(text), { ...options, fonts: inter(data) });
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected the render to fail');
};

afterEach(() => {
  vi.restoreAllMocks();
  clearMemory();
});

describe('the places that make glyph objects', () => {
  it('are, in the pinned fontkit, the two makers the guard puts on a font and two that need tables it never keeps', () => {
    const places = filesOf(fontkitDir).flatMap((file) => placesIn(file, /new [\w.]*(?:Glyph|constructor)\(/g, fontkitDir));
    const glyphs = places.filter((place) => !/new (?:GlyphInfo|GlyphIterator|GlyphPosition|GlyphRun|GlyphVariationProcessor|TTFGlyphEncoder|this\.constructor)\(/.test(place));
    expect(glyphs.sort()).toEqual(
      [
        // The guard's own `_getBaseGlyph` and `_getGlyphForCharacters` check before they call these.
        'formats/TTFFont.js _getBaseGlyph: new TTFGlyph(',
        'formats/TTFFont.js _getBaseGlyph: new CFFGlyph(',
        'formats/TTFFont.js _getGlyphForCharacters: new base.constructor(',
        // Reached only with an `sbix`, or a `COLR` and a `CPAL` table, which a guarded font's directory never holds.
        'formats/TTFFont.js getGlyph: new SBIXGlyph(',
        'formats/TTFFont.js getGlyph: new COLRGlyph(',
        // WOFF2 files are refused before the font library reads them.
        'formats/WOFF2Font.js _getBaseGlyph: new WOFF2Glyph(',
      ].sort(),
    );
    // `new this.constructor(` makes a font (a variation of it), not a glyph.
    const fonts = places.filter((place) => place.endsWith('new this.constructor('));
    expect(fonts.sort()).toEqual(['formats/TTFFont.js _createVariation: new this.constructor(', 'formats/WOFF2Font.js _createVariation: new this.constructor('].sort());
  });

  it('are stored in the two glyph caches of a font object, and only by those makers', () => {
    const stores = filesOf(fontkitDir).flatMap((file) => placesIn(file, /this\._glyphs(?:ByCharacters)?\[[^\]]*\] =/g, fontkitDir));
    expect(stores.map((store) => store.replace(/: .*/, '')).sort()).toEqual(
      [
        'formats/TTFFont.js _getBaseGlyph',
        'formats/TTFFont.js _getBaseGlyph',
        'formats/TTFFont.js getGlyph',
        'formats/TTFFont.js getGlyph',
        'formats/TTFFont.js _getGlyphForCharacters',
        'formats/WOFF2Font.js _getBaseGlyph',
      ].sort(),
    );
  });

  it('are reached from pdfkit only through the font object it is given', () => {
    const calls = placesIn(pdfkitFile, /\.(?:getGlyph|_getBaseGlyph|_getGlyphForCharacters|glyphForCodePoint|glyphsForString|layout)\(/g, dirname(pdfkitFile));
    const methods = calls.map((call) => call.replace(/^\S+ /, ''));
    expect(methods.sort()).toEqual(
      [
        // The subset and the widths written for an embedded font, and pdfkit's own layout of a text.
        'embedComplete: .getGlyph(',
        'constructor: .getGlyph(',
        'encode: .glyphsForString(',
        'widthOfString: .glyphsForString(',
        'layoutRun: .layout(',
        'winAnsiToGidCmap: .glyphForCodePoint(',
        'encode: .layout(',
        'widthOfString: .layout(',
      ].sort(),
    );
  });
});

describe('every glyph object of a render', () => {
  it('is checked and counted after layout, the parts of composite glyphs, the subset and the widths', async () => {
    const book = new FontBook(inter(), { memory: fontMemory });
    const face = book.face('Inter', 400, false);
    book.measure(face, TEXT, 10);
    const font = face._font as { getGlyph(id: number, codePoints?: number[]): { id: number } };
    // A glyph made for some code points, then asked for with others: a second object, made by `_getGlyphForCharacters`.
    const plain = font.getGlyph(glyphOf(INTER, 0x41), [0x41]);
    const withCodePoints = font.getGlyph(plain.id, [0x41, 0x41]);
    expect(withCodePoints).not.toBe(plain);
    expect(font.getGlyph(plain.id, [0x41, 0x41])).toBe(withCodePoints);
    expect(madeByGuard(withCodePoints)).toBe(true);
    const doc = new PDFDocument();
    doc.registerFont('face', (face._draw ?? face.data) as never);
    (doc.font('face') as unknown as { text(text: string): void }).text(TEXT);
    const stream = doc as unknown as NodeJS.ReadableStream;
    const done = new Promise((resolve) => stream.on('end', resolve));
    stream.on('data', () => undefined);
    doc.end();
    await done;
    const glyphs = [face._font, face._draw].flatMap(glyphsOf);
    expect(glyphs.length).toBeGreaterThan(TEXT.length / 2);
    expect(unchecked([face._font, face._draw])).toEqual([]);
    expect(Object.hasOwn(face._font as object, 'getGlyph')).toBe(false);
  });

  it('is checked and counted when a kept text is found again, with the text memory recording', { timeout: 60_000 }, async () => {
    const made = watchFaces();
    const options: RenderOptions = { fonts: inter(), rememberFonts: true, rememberText: true };
    await render(document(TEXT), options);
    const hits = textMemory.hits;
    await render(document(TEXT), options);
    expect(textMemory.hits).toBeGreaterThan(hits);
    made.delete(undefined);
    expect([...made].some((font) => Object.hasOwn(font as object, 'getGlyph'))).toBe(true);
    expect([...made].flatMap(glyphsOf).length).toBeGreaterThan(0);
    expect(unchecked(made)).toEqual([]);
  });

  it('is checked and counted in every render of the options', { timeout: 60_000 }, async () => {
    const made = watchFaces();
    for (const options of [{}, { rememberFonts: false }, { rememberText: true }, { rememberText: true, rememberPictures: true }] as RenderOptions[]) {
      await render(document(TEXT), { ...options, fonts: inter() });
    }
    made.delete(undefined);
    expect(made.size).toBeGreaterThan(4);
    expect(unchecked(made)).toEqual([]);
  });
});

describe('a glyph that fails its check', () => {
  it('refuses the font when layout makes it', async () => {
    const error = await refusal(withMissingPart(INTER, glyphOf(INTER, 0x65)), 'seeds');
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.message).toContain('a glyph has a part that is not in the font');
  });

  it('refuses the font when only the widths and the subset pdfkit writes make it (glyph 0)', async () => {
    const error = await refusal(withMissingPart(INTER, 0), 'seeds');
    expect(error.code).toBe('DOCUMENT_INVALID');
  });

  it('refuses the font when a kept text found again makes it in a new font object', { timeout: 60_000 }, async () => {
    const bad = withMissingPart(INTER, glyphOf(INTER, 0x65));
    for (let round = 0; round < 2; round += 1) {
      const error = await refusal(bad, 'seeds', { rememberText: true });
      expect(error.code).toBe('DOCUMENT_INVALID');
    }
  });

  it('refuses the font whatever bitmap or palette tables it has, which are left out', async () => {
    const coloured = withTables(INTER, { sbix: zeros(8), CPAL: zeros(12) });
    const made = watchFaces();
    await render(document(TEXT), { fonts: inter(coloured) });
    made.delete(undefined);
    for (const font of made) {
      const tables = (font as { directory: { tables: Record<string, unknown> } }).directory.tables;
      expect(Object.keys(tables).filter((tag) => ['sbix', 'COLR', 'CPAL'].includes(tag))).toEqual([]);
      expect(glyphsOf(font).map((glyph) => glyph.constructor.name).filter((name) => name !== 'TTFGlyph')).toEqual([]);
    }
    expect(unchecked(made)).toEqual([]);
    const error = await refusal(withMissingPart(coloured, glyphOf(INTER, 0x65)), 'seeds');
    expect(error.code).toBe('DOCUMENT_INVALID');
  });

  it('refuses a colour font (COLR and CPAL) with a reason', async () => {
    const error = await refusal(withTables(INTER, { COLR: zeros(14), CPAL: zeros(12) }), TEXT);
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.message).toContain(COLOUR_REFUSED);
  });

  it('draws a font with a COLR table and no CPAL table as the same font without it', async () => {
    const { pdf } = await render(document(TEXT), { fonts: inter(withTables(INTER, { COLR: zeros(14) })) });
    const plain = await render(document(TEXT), { fonts: inter(withTables(INTER, { zzzz: zeros(14) })) });
    expect(Buffer.from(pdf).equals(Buffer.from(plain.pdf))).toBe(true);
  });
});
