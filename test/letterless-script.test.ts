// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A piece without a letter of its own (a date, an amount, a number set apart from its sentence: a table cell, an
// inline of its own style, the part of a paragraph left alone on a line, a whole paragraph) is shaped with the
// script of the text around it, as it would be inside its sentence. Without one the shaper takes the font's
// default script, and in Inter that applies every pair adjustment twice.

import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { getScript } from 'unicode-properties';
import { describe, expect, it, vi } from 'vitest';
import { paragraph, render, table, text } from '../src/index.ts';
import type { Block, DocumentNode, FontInput } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import { hasNoScript } from '../src/text/neutral-script.ts';
import { objectsOf, inflatedStreams } from './support/compression.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';

const fonts = basicFixture().fonts;
const SIZE = 10;

/** The four faces of the test, each with its font file read directly, for the expected widths. */
const FACES = [
  { name: 'Regular', postscript: 'Inter-Regular', file: 'Inter-Regular.ttf', style: {} },
  { name: 'SemiBold', postscript: 'Inter-SemiBold', file: 'Inter-SemiBold.ttf', style: { weight: 600 as const } },
  { name: 'Bold', postscript: 'Inter-Bold', file: 'Inter-Bold.ttf', style: { weight: 700 as const } },
  { name: 'Italic', postscript: 'Inter-Italic', file: 'Inter-Italic.ttf', style: { italic: true } },
];
const direct = new Map(FACES.map((face) => [face.postscript, fontkit.create(loadFont(face.file)) as Font]));

/** Width in points at `SIZE` of `value` shaped by fontkit in `font` with `script` (none: the font's default). */
const widthOf = (font: Font, value: string, script?: string, features: string[] = []): number => {
  const run = font.layout(value, features, script);
  let units = 0;
  for (const position of run.positions) units += position.xAdvance;
  return (units / font.unitsPerEm) * SIZE;
};
/** The advance of `value` inside a sentence: after a word and a space, less the word and the space. */
const inSentence = (font: Font, value: string, features: string[] = []): number =>
  widthOf(font, `vom ${value}`, undefined, features) - widthOf(font, 'vom ', undefined, features);

/** The named strings, and how much wider than today each is in each face (latn against the font's default). */
const NAMED: [string, Record<string, number>][] = [
  ['850,00', { Regular: 0.508, SemiBold: 0.557, Bold: 0.586, Italic: 0.508 }],
  ['1.200,00', { Regular: 0.508, SemiBold: 0.557, Bold: 0.586, Italic: 0.508 }],
  ['2.050,00', { Regular: 0.762, SemiBold: 0.835, Bold: 0.879, Italic: 0.762 }],
  ['01.11.2026,', { Regular: 1.201, SemiBold: 1.201, Bold: 1.201, Italic: 1.201 }],
  ['17.11.2026', { Regular: 2.114, SemiBold: 2.139, Bold: 2.153, Italic: 2.114 }],
];

/** Amounts and dates from a fixed seed. */
const generated = (count: number, seed: number): string[] => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const pick = (n: number): number => Math.floor(next() * n);
  const two = (n: number): string => String(n).padStart(2, '0');
  const out: string[] = [];
  while (out.length < count) {
    if (next() < 0.5) {
      const whole = String(pick(10 ** (1 + pick(6)))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      out.push(`${whole},${two(pick(100))}${next() < 0.2 ? ',' : ''}`);
    } else {
      out.push(`${two(1 + pick(28))}.${two(1 + pick(12))}.${1990 + pick(60)}${next() < 0.2 ? ',' : ''}`);
    }
  }
  return out;
};
const STRINGS = [...NAMED.map(([value]) => value), ...generated(40, 170)];

const documentOf = (content: Block[], options: { width?: number; lang?: string } = {}): DocumentNode => ({
  meta: { title: 'Letterless', author: 'Test', lang: options.lang ?? 'de-AT', creationDate: '2026-01-01' },
  page: { width: (options.width ?? 400) + 40, height: 841.89, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
  style: { font: 'Inter', size: SIZE },
  content,
});

/** A text drawn in the PDF: its font, where it starts and how far its glyphs advance, read from the content. */
interface Drawn {
  font: string;
  x: number;
  y: number;
  glyphs: number;
  width: number;
}

/**
 * Every text the PDF draws, in the order drawn: the font of each text object (by its `/BaseFont`, the subset
 * prefix taken off), its position from `Tm`, and its advance from the glyph widths of `/W` less the adjustments
 * of `TJ`, at the size of `Tf`.
 */
const drawnTexts = (pdf: Uint8Array): Drawn[] => {
  const objects = objectsOf(pdf);
  const byId = new Map(objects.map((object) => [object.id, object]));
  // Resource name to the widths of its CID font, by glyph id, and its name.
  const fontsByName = new Map<string, { name: string; widths: Map<number, number> }>();
  for (const object of objects) {
    const match = /\/Font <<([^>]*)>>/.exec(object.dict);
    if (!match) continue;
    for (const [, name, id] of match[1]!.matchAll(/\/(\w+) (\d+) 0 R/g)) {
      const type0 = byId.get(Number(id))!.dict;
      const descendant = byId.get(Number(/\/DescendantFonts \[(\d+) 0 R\]/.exec(type0)![1]))!.dict;
      const base = /\/BaseFont \/(?:[A-Z]{6}\+)?([\w-]+)/.exec(descendant)![1]!;
      const widths = new Map<number, number>();
      const w = /\/W \[([\s\S]*?)\]\s*\n/.exec(descendant)![1]!;
      for (const [, first, list] of w.matchAll(/(\d+) \[([^\]]*)\]/g)) {
        list!.trim().split(/\s+/).forEach((value, i) => widths.set(Number(first) + i, Number(value)));
      }
      fontsByName.set(name!, { name: base, widths });
    }
  }
  const out: Drawn[] = [];
  for (const stream of inflatedStreams(pdf)) {
    const content = stream.toString('latin1');
    for (const [, x, y, name, size, array] of content.matchAll(/BT\n1 0 0 1 ([-\d.]+) ([-\d.]+) Tm\n\/(\w+) ([\d.]+) Tf\n\[(.*)\] TJ\nET/g)) {
      const font = fontsByName.get(name!);
      if (!font) continue;
      let units = 0;
      let glyphs = 0;
      for (const [, hex, adjust] of array!.matchAll(/<([0-9a-f]*)>|(-?[\d.]+)/g)) {
        if (hex !== undefined) {
          for (let i = 0; i < hex.length; i += 4) {
            units += font.widths.get(parseInt(hex.slice(i, i + 4), 16)) ?? 0;
            glyphs += 1;
          }
        } else units -= Number(adjust);
      }
      out.push({ font: font.name, x: Number(x), y: Number(y), glyphs, width: (units / 1000) * Number(size) });
    }
  }
  return out;
};

/** The texts drawn in `font` whose glyph count is that of a string of `STRINGS`, in order. */
const drawnIn = (pdf: Uint8Array, font: string): Drawn[] => drawnTexts(pdf).filter((drawn) => drawn.font === font);

/** A width that holds "Rechnungen" and each string on its own line, in every face, but never both on one. */
const WRAP = Math.max(...FACES.flatMap((face) => ['Rechnungen', ...STRINGS].map((value) => widthOf(direct.get(face.postscript)!, value, 'latn')))) + 1;

/** Where a string of digits and punctuation stands as a piece of its own, one document per face. */
const PLACES: { name: string; document: (style: object) => DocumentNode; pick: (drawn: Drawn[]) => Drawn[] }[] = [
  {
    name: 'a whole paragraph',
    document: (style) => documentOf(STRINGS.map((value) => paragraph([text(value, style)]))),
    pick: (drawn) => drawn,
  },
  {
    name: 'a table cell',
    document: (style) => documentOf([table({ columns: [{ width: 150, align: 'right' }], rows: STRINGS.map((value) => [paragraph([text(value, style)])]) })]),
    pick: (drawn) => drawn,
  },
  {
    // An inline in a colour of its own is a run of its own, also in the face of the sentence.
    name: 'an inline of its own style',
    document: (style) => documentOf(STRINGS.map((value) => paragraph([text('Fällig am ', { color: '#222222' }), text(value, style), text(' fällig', { color: '#222222' })]))),
    pick: (drawn) => drawn,
  },
  {
    // "Rechnungen" and the string do not fit on one line; each alone does.
    name: 'a line of its own after wrapping',
    document: (style) => documentOf(STRINGS.map((value) => paragraph([text(`Rechnungen ${value}`, style)])), { width: WRAP }),
    pick: (all) => {
      // Two lines per paragraph: the word, then the string below it. The space where the line breaks is drawn by
      // itself after the word (one glyph; no string is that short).
      const drawn = all.filter((d) => d.glyphs > 1);
      for (let i = 0; i + 1 < drawn.length; i += 2) expect(drawn[i + 1]!.y).not.toBe(drawn[i]!.y);
      return drawn.filter((_, i) => i % 2 === 1);
    },
  },
];

describe('a piece without letters is shaped as inside its sentence', () => {
  it('has generated strings beyond the named ones, at least 40, and all of them without a letter', () => {
    expect(STRINGS.length).toBeGreaterThanOrEqual(45);
    expect(new Set(STRINGS).size).toBe(STRINGS.length);
    for (const value of STRINGS) expect(hasNoScript(value)).toBe(true);
  });

  it('expects for each string the advance it has inside a sentence, which is the advance under latn', () => {
    for (const face of FACES) {
      const font = direct.get(face.postscript)!;
      for (const value of STRINGS) expect(Math.abs(inSentence(font, value) - widthOf(font, value, 'latn'))).toBeLessThan(0.001);
    }
  });

  for (const face of FACES) {
    for (const place of PLACES) {
      it(`draws each string in Inter ${face.name} at 10 pt as ${place.name} with its advance inside a sentence`, async () => {
        const { pdf } = await render(place.document(face.style), { fonts });
        const font = direct.get(face.postscript)!;
        const drawn = place.pick(drawnIn(pdf, face.postscript));
        // The inline case puts the sentence in the Regular face too: keep the drawn strings only.
        const strings = place.name === 'an inline of its own style' && face.postscript === 'Inter-Regular' ? drawn.filter((_, i) => i % 3 === 1) : drawn;
        expect(strings.map((d) => d.glyphs)).toEqual(STRINGS.map((value) => [...value].length));
        strings.forEach((d, i) => {
          expect(d.width, `${STRINGS[i]}`).toBeCloseTo(inSentence(font, STRINGS[i]!), 2);
        });
      });
    }
  }

  it('matches the reference differences for the five named strings, in each face, read from the drawn PDF', async () => {
    for (const face of FACES) {
      const font = direct.get(face.postscript)!;
      const { pdf } = await render(documentOf(NAMED.map(([value]) => paragraph([text(value, face.style)]))), { fonts });
      const drawn = drawnIn(pdf, face.postscript);
      expect(drawn).toHaveLength(NAMED.length);
      NAMED.forEach(([value, wider], i) => {
        expect(drawn[i]!.width - widthOf(font, value), `${value} ${face.name}`).toBeCloseTo(wider[face.name]!, 2);
      });
    }
  });

  it('keeps tabular figures as they are: with tnum and zero the advance is that inside a sentence, as before', async () => {
    const features = ['tnum', 'zero'];
    for (const face of FACES) {
      const font = direct.get(face.postscript)!;
      const { pdf } = await render(documentOf(STRINGS.map((value) => paragraph([text(value, { ...face.style, features })]))), { fonts });
      const drawn = drawnIn(pdf, face.postscript);
      expect(drawn).toHaveLength(STRINGS.length);
      drawn.forEach((d, i) => {
        expect(d.width).toBeCloseTo(inSentence(font, STRINGS[i]!, features), 2);
        expect(d.width).toBeCloseTo(widthOf(font, STRINGS[i]!, undefined, features), 2);
      });
    }
  });

  it('draws an inline as it was measured: the next piece starts where its drawn glyphs end', async () => {
    for (const face of FACES) {
      const { pdf } = await render(PLACES[2]!.document(face.style), { fonts });
      const drawn = drawnTexts(pdf);
      // The pieces of one line, in order: the sentence, the string, the rest of the sentence.
      for (let i = 0; i + 2 < drawn.length; i += 3) {
        expect(drawn[i + 2]!.x - drawn[i + 1]!.x).toBeCloseTo(drawn[i + 1]!.width, 3);
      }
    }
  });
});

/** The scripts a render hands to fontkit for `value`, in measuring and drawing alike (one prototype for both). */
const scriptsFor = async (document: DocumentNode, value: string | ((shaped: string) => boolean), options: { fallbackFonts?: string[]; fonts?: FontInput[] } = {}): Promise<unknown[]> => {
  const proto = Object.getPrototypeOf(new FontBook(fonts).face('Inter', 400, false)._font) as { layout: (text: string, ...rest: unknown[]) => unknown };
  const layout = proto.layout;
  const seen: unknown[] = [];
  const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, shaped: string, ...rest: unknown[]) {
    if (typeof value === 'string' ? shaped === value : value(shaped)) seen.push(rest[1]);
    return layout.call(this, shaped, ...rest);
  });
  try {
    await render(document, { fonts: options.fonts ?? fonts, rememberFonts: false, ...(options.fallbackFonts ? { fallbackFonts: options.fallbackFonts } : {}) });
  } finally {
    spy.mockRestore();
  }
  return seen;
};

describe('the script a piece without letters takes', () => {
  const DATE = '17.11.2026';
  const bold = (value: string): ReturnType<typeof text> => text(value, { weight: 700 });

  it('takes the nearest letter before it: Greek before and Latin after gives grek, in measuring and drawing', async () => {
    const seen = await scriptsFor(documentOf([paragraph(['Ημερομηνία ', bold(DATE), ' due date'])]), DATE);
    // Shaped when it is measured; the writer draws that run, kept with its script, or shapes it again with the same.
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['grek']));
  });

  it('takes the nearest letter before it: Latin before and Greek after gives latn', async () => {
    const seen = await scriptsFor(documentOf([paragraph(['due date ', bold(DATE), ' Ημερομηνία'])]), DATE);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['latn']));
  });

  it('takes the nearest letter after it when there is none before: Cyrillic gives cyrl', async () => {
    const seen = await scriptsFor(documentOf([paragraph([bold(DATE), ' срок оплаты'])]), DATE);
    expect(new Set(seen)).toEqual(new Set(['cyrl']));
  });

  it('looks across lines: the part left alone on a line takes the script of the line before', async () => {
    const seen = await scriptsFor(documentOf([paragraph([`Срок ${DATE}`])], { width: 70 }), DATE);
    expect(new Set(seen)).toEqual(new Set(['cyrl']));
  });

  it('takes the language when the paragraph has no letter: lang el gives grek, ru gives cyrl, de-AT gives latn', async () => {
    expect(new Set(await scriptsFor(documentOf([paragraph([DATE])], { lang: 'el' }), DATE))).toEqual(new Set(['grek']));
    expect(new Set(await scriptsFor(documentOf([paragraph([DATE])], { lang: 'ru-RU' }), DATE))).toEqual(new Set(['cyrl']));
    expect(new Set(await scriptsFor(documentOf([paragraph([DATE])]), DATE))).toEqual(new Set(['latn']));
  });

  it('takes the language of the nearest section over the document language', async () => {
    const seen = await scriptsFor(documentOf([{ type: 'section', lang: 'uk', content: [paragraph([DATE])] }]), DATE);
    expect(new Set(seen)).toEqual(new Set(['cyrl']));
  });

  it('takes latn for a language outside the table', async () => {
    expect(new Set(await scriptsFor(documentOf([paragraph([DATE])], { lang: 'ja' }), DATE))).toEqual(new Set(['latn']));
  });

  it('leaves a piece with a letter to the shaper, as before', async () => {
    const seen = await scriptsFor(documentOf([paragraph([`am ${DATE}`])]), `am ${DATE}`);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([undefined]));
  });

  describe('in a paragraph with right-to-left text', () => {
    const hebrew: FontInput = { family: 'Noto Sans Hebrew', weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') };
    const arabic: FontInput = { family: 'Noto Sans Arabic', weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') };
    const options = { fonts: [...fonts, hebrew, arabic], fallbackFonts: ['Noto Sans Hebrew', 'Noto Sans Arabic'] };

    it('keeps hebr and arab on the pieces the paragraph gives them', async () => {
      const document = documentOf([paragraph([`שלום ${DATE} עולם`]), paragraph([`مرحبا ${DATE} عالم`])]);
      expect(new Set(await scriptsFor(document, (shaped) => /[\u05d0-\u05ea]/u.test(shaped), options))).toEqual(new Set(['hebr']));
      expect(new Set(await scriptsFor(document, (shaped) => /[\u0627-\u064a]/u.test(shaped), options))).toEqual(new Set(['arab']));
    });

    it('gives a piece without letters and without a script the nearest Latin, Greek or Cyrillic, passing over Hebrew and Arabic', async () => {
      expect(new Set(await scriptsFor(documentOf([paragraph([`Ημέρα שלום ${DATE} עולם`])]), DATE, options))).toEqual(new Set(['grek']));
      expect(new Set(await scriptsFor(documentOf([paragraph([`שלום ${DATE} عالم`])], { lang: 'ru' }), DATE, options))).toEqual(new Set(['cyrl']));
    });
  });
});

describe('the measure of a piece with a script', () => {
  it('keys the cache on the script: each order gives each its own width', () => {
    const book = new FontBook(fonts);
    const face = book.face('Inter', 400, false);
    const plain = book.measure(face, '17.11.2026', SIZE);
    const latn = book.measure(face, '17.11.2026', SIZE, [], undefined, 'latn');
    expect(latn - plain).toBeCloseTo(2.114, 2);
    const other = new FontBook(fonts);
    const otherFace = other.face('Inter', 400, false);
    expect(other.measure(otherFace, '17.11.2026', SIZE, [], undefined, 'latn')).toBe(latn);
    expect(other.measure(otherFace, '17.11.2026', SIZE)).toBe(plain);
  });
});

describe('what has no script', () => {
  it('agrees with the shaper: a text the library takes as having no script is one the shaper gives no script', () => {
    // fontkit picks a script from the first character of a script other than Common, Inherited and Unknown. Its
    // data names unassigned and private-use code points `null` (a string), which has no OpenType tag, so the shaper
    // takes the font's default script for it too.
    const none = new Set(['Common', 'Inherited', 'Unknown', 'null']);
    const wrong: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      if (hasNoScript(String.fromCodePoint(codePoint)) && !none.has(String(getScript(codePoint)))) wrong.push(codePoint.toString(16));
    }
    expect(wrong).toEqual([]);
    expect(hasNoScript('17.11.2026, (850,00 €) %')).toBe(true);
    expect(hasNoScript('17.11.2026 a')).toBe(false);
    expect(hasNoScript('12 Ω')).toBe(false);
  });
});
