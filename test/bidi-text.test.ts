// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Hebrew and Arabic inside left-to-right paragraphs, headings and table cells: the order each line is shown
// in, Arabic joining, mirrored brackets, the text read back through the structure tree, the characters that
// are refused and the bounds of the work. The sample lines and their expected order are in
// `support/bidi-lines.ts`.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkbox, choices, heading, mm, pageCount, pageNumber, paragraph, render, table, text, validateDocument } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, CharacterRefusal, RenderError } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import type { Shaping } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { lineLevels, paragraphLevels, useParagraphLevels, visualOrder } from '../src/text/bidi.ts';
import { vendoredLevels } from '../src/text/bidi-levels.ts';
import { bidiRuns } from '../src/text/bidi-runs.ts';
import type { Run } from '../src/text/lines.ts';
import { checkRightToLeft, MAX_BIDI_INITIATORS } from '../src/text/faces.ts';
import { LayoutMemory, PdfkitWriter } from '../src/writer-pdfkit.ts';
import { SAMPLE_LINES, textOf } from './support/bidi-lines.ts';
import type { SampleLine } from './support/bidi-lines.ts';
import { sampleLevels, withLevels } from './support/bidi-double.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { expectRefusedCharacter } from './support/refusals.ts';
import { structureText } from './support/struct.ts';

let restore = (): void => {};
beforeAll(() => {
  restore = withLevels();
});
afterAll(() => restore());

const noto = (family: string, weight: 400 | 700, file: string): FontInput => ({ family, weight, style: 'normal', data: loadFont(file) });
const HEBREW = 'Noto Sans Hebrew';
const ARABIC = 'Noto Sans Arabic';
const MONO = 'DejaVu Sans Mono';
const FONTS: FontInput[] = [
  ...basicFixture().fonts,
  noto(HEBREW, 400, 'NotoSansHebrew-Regular.ttf'),
  noto(HEBREW, 700, 'NotoSansHebrew-Bold.ttf'),
  noto(ARABIC, 400, 'NotoSansArabic-Regular.ttf'),
  noto(ARABIC, 700, 'NotoSansArabic-Bold.ttf'),
  noto(MONO, 400, 'DejaVuSansMono.ttf'),
];
/** The document font has no Hebrew or Arabic: they come from the fallback fonts. */
const FALLBACK = [HEBREW, ARABIC, MONO];

const META = { title: 'Zeilen', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' };
const documentOf = (content: Block[]): DocumentNode => ({
  meta: META,
  page: { width: 595, height: 842, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
  style: { font: 'Inter', size: 10 },
  content,
});
const inlines = (line: SampleLine) => line.parts.map((part) => (typeof part === 'string' ? part : text(part.bold, { weight: 700 })));

type Context = 'paragraph' | 'heading' | 'cell' | 'right' | 'center';
const blockOf = (line: SampleLine, context: Context): Block => {
  if (context === 'heading') return heading(2, inlines(line));
  if (context === 'cell') return table({ columns: [{ width: mm(60) }], rows: [[paragraph(inlines(line))]] });
  return paragraph(inlines(line), context === 'right' || context === 'center' ? { align: context } : {});
};

const bookOf = (fallbackFonts = FALLBACK): FontBook => new FontBook(FONTS, { fallbackFonts });
const layOut = (content: Block[], book = bookOf()): LaidOut => {
  const doc = validateDocument(documentOf(content));
  return paginate(doc, createLayoutContext(doc, book));
};
type TextItem = Extract<Item, { kind: 'text' }>;
const textItems = (laidOut: LaidOut): TextItem[] => laidOut.pages.flatMap((page) => page.items.filter((item): item is TextItem => item.kind === 'text'));

/** The text items of each drawn line, top to bottom, each line left to right. */
const drawnLines = (items: TextItem[]): TextItem[][] => {
  const lines = new Map<number, TextItem[]>();
  for (const item of items) lines.set(item.baseline, [...(lines.get(item.baseline) ?? []), item]);
  return [...lines.entries()].sort(([a], [b]) => a - b).map(([, line]) => line.sort((a, b) => a.x - b.x));
};

/** A drawn line as it is shown: the characters of its runs left to right (a right-to-left run reversed). */
/** A drawn line as shown, left to right: its visible characters (the direction characters draw nothing). */
const shown = (line: TextItem[]): string =>
  line.map((item) => (item.shaping?.direction === 'rtl' ? [...item.text].reverse().join('') : item.text)).join('').replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/gu, '').trimEnd();

const CONTROLS = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/;

/**
 * What each drawn line should show, from the levels of the whole paragraph: the line's typed text (its
 * `/ActualText`) located in the paragraph, rules L1 and L2 for that stretch, mirrored where a character is at an
 * odd level, without the explicit direction characters and trailing spaces.
 */
const expectedLines = (sample: SampleLine, lines: TextItem[][]): string[] => {
  const all = textOf(sample);
  const levels = paragraphLevels().levels(all, () => {});
  let from = 0;
  return lines.map((line) => {
    const typed = line[0]!.logical!.text.trimEnd();
    const start = all.indexOf(typed, from);
    expect(start, `the typed text of a line is a part of the paragraph: ${JSON.stringify(typed)}`).toBeGreaterThanOrEqual(0);
    from = start + typed.length;
    const levelsOfLine = lineLevels(all, levels, start, start + typed.length);
    return visualOrder(levelsOfLine)
      .map((i) => {
        const ch = all[start + i]!;
        const mirrored = levelsOfLine[i]! % 2 === 1 ? paragraphLevels().mirror(ch.codePointAt(0)!) : undefined;
        return mirrored === undefined ? ch : String.fromCodePoint(mirrored);
      })
      .filter((ch) => !CONTROLS.test(ch))
      .join('')
      .trimEnd();
  });
};

const ALIGNED = new Set(['L01', 'L05', 'L06', 'L13', 'L15', 'L29']);
const cases: [string, Context][] = SAMPLE_LINES.flatMap((line) => [
  ...(['paragraph', 'heading', 'cell'] as const).map((context): [string, Context] => [line.name, context]),
  ...(ALIGNED.has(line.name) ? (['right', 'center'] as const).map((context): [string, Context] => [line.name, context]) : []),
]);
const byName = (name: string): SampleLine => SAMPLE_LINES.find((line) => line.name === name)!;

describe('the order of a line with right-to-left text', () => {
  it.each(cases)('%s as %s: every drawn line in the order of the algorithm', (name, context) => {
    const sample = byName(name);
    const lines = drawnLines(textItems(layOut([blockOf(sample, context)])));
    expect(lines.map(shown)).toEqual(expectedLines(sample, lines));
    if (lines.length === 1) expect(shown(lines[0]!)).toBe(sample.visual);
  });

  it('keeps a paragraph without right-to-left characters off the new path: no levels are asked for', async () => {
    let calls = 0;
    const counting = { levels: (t: string, c: () => void) => ((calls += 1), sampleLevels.levels(t, c)), mirror: sampleLevels.mirror };
    const before = useParagraphLevels(counting);
    try {
      const { document, fonts } = basicFixture();
      await render(document, { fonts });
      await render(documentOf([paragraph(['Gr\u00f6\u00dfe 12 m\u00b2 (gepr\u00fcft) \u2192 fertig, 01.11.2026, 1.234,56 \u20ac'])]), { fonts: FONTS, fallbackFonts: FALLBACK });
      expect(calls).toBe(0);
      await render(documentOf([paragraph([textOf(byName('L01'))])]), { fonts: FONTS, fallbackFonts: FALLBACK });
      expect(calls).toBe(1);
    } finally {
      useParagraphLevels(before);
    }
  });

  it('draws a Hebrew or Arabic stretch in one font family, also across a change of weight', () => {
    for (const sample of SAMPLE_LINES) {
      for (const line of drawnLines(textItems(layOut([blockOf(sample, 'paragraph')])))) {
        const family = (item: TextItem): string => item.face.key.replace(/-\d+-(normal|italic)$/, '');
        for (let i = 1; i < line.length; i += 1) {
          const [a, b] = [line[i - 1]!, line[i]!];
          // Letters of one stretch: a punctuation mark or digit the face lacks may come from another font.
          const letters = (item: TextItem): boolean => /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(item.text.replace(/[\u0600-\u0605\u060c\u061b\u061f\u0640\u0660-\u066d]/g, ''));
          if (a.shaping?.script && a.shaping.script === b.shaping?.script && a.shaping.level === b.shaping.level && letters(a) && letters(b)) {
            expect(family(b), `${sample.name}`).toBe(family(a));
          }
        }
      }
    }
  });
});

describe('the pinned levels of the sample lines', () => {
  it('are the levels the algorithm gives', () => {
    for (const line of SAMPLE_LINES) {
      expect(Array.from(paragraphLevels().levels(textOf(line), () => {})).join(','), line.name).toBe(line.levels);
    }
  });
});

describe('Arabic joining', () => {
  const book = bookOf();
  /** The glyph names of each right-to-left Arabic run of a drawn line, runs in the order they are shown. */
  const runsOf = (line: TextItem[]): string[] => {
    const runs: string[][] = [];
    let previous: TextItem | undefined;
    for (const item of line) {
      // Drawn in the Arabic font: a character it lacks (a plus sign, a square bracket) is drawn from another font.
      const arabic = item.shaping?.script === 'arab' && item.shaping.direction === 'rtl' && item.face.key.startsWith(ARABIC);
      if (!arabic) {
        previous = undefined;
        continue;
      }
      const names = book.shape(item.face, item.text, item.features, item.shaping!).glyphs.map((glyph) => glyph.name);
      if (previous && previous.shaping!.level === item.shaping!.level) runs[runs.length - 1]!.push(...names);
      else runs.push(names);
      previous = item;
    }
    return runs.map((names) => names.join('|'));
  };

  it.each(SAMPLE_LINES.filter((line) => line.joined).map((line) => line.name))('%s: joined as HarfBuzz joins it', (name) => {
    const sample = byName(name);
    const got = drawnLines(textItems(layOut([blockOf(sample, 'paragraph')]))).flatMap(runsOf);
    expect([...got].sort()).toEqual([...sample.joined!].sort());
  });

  it('joins a letter to a zero-width joiner at the edge of a word, as at the edge of a paragraph', () => {
    const names = (value: string): string[] =>
      textItems(layOut([paragraph([value])]))
        .filter((item) => item.shaping?.script === 'arab')
        .map((item) => book.shape(item.face, item.text, item.features, item.shaping!).glyphs.map((glyph) => glyph.name).join('|'));
    // As HarfBuzz draws them: the joiner gives the letter its form toward it, and draws nothing.
    expect(names('\u0628\u200d')).toEqual(['dotbelowar|uni066E.init']);
    expect(names('\u200d\u0628')).toEqual(['dotbelowar|uni066E.fina']);
    expect(names('\u0647\u200d')).toEqual(['uni0647.init']);
    expect(names('x \u0628\u200d y')).toEqual(['dotbelowar|uni066E.init']);
    expect(names('x \u200d\u0628 y')).toEqual(['dotbelowar|uni066E.fina']);
    // A word of tatweels and marks only is Arabic too: its first tatweel joins the next.
    expect(names('\u0640\u0640\u200d\u064f\u0653')).toEqual(['uni0653|uni064F|uni0640|uni0640.init']);
  });

  it('keeps zero-width non-joiners in a Hebrew word for the shaper, so the points on each side stay in their order', () => {
    const items = textItems(layOut([paragraph(['\u05e0\u05ba\u200c\u05b3\u200c\u05b2\u05df'])])).filter((item) => item.shaping?.script === 'hebr');
    // As HarfBuzz draws them.
    expect(items.map((item) => book.shape(item.face, item.text, item.features, item.shaping!).glyphs.map((glyph) => glyph.name).join('|'))).toEqual(['uni05DF|uni05B2|uni05B3|uni05BA|uni05E0']);
  });

  it('keeps a zero-width non-joiner typed in an Arabic word, and draws nothing for it', () => {
    const face = book.face(ARABIC, 400, false);
    const rtl: Shaping = { script: 'arab', direction: 'rtl', level: 1 };
    const names = (value: string): string => book.shape(face, value, [], rtl).glyphs.map((glyph) => glyph.name).join('|');
    expect(names('\u0645\u064a\u200c\u062e\u0648\u0627\u0647\u0645')).toBe(
      'uni0645.fina|uni0647.init|uni0627|uni0648.fina|dotabovear|uni062D.init|twodotshorizontalbelowar|uni0649.fina|uni0645.init',
    );
    expect(names('\u0645\u064a\u062e\u0648\u0627\u0647\u0645')).toBe(
      'uni0645.fina|uni0647.init|uni0627|uni0648.fina|dotabovear|uni062D.medi|twodotshorizontalbelowar|uni066E.medi.wide|uni0645.init',
    );
  });

  it('refuses a change of style inside a word, at the inline where it changes', async () => {
    const refused = async (content: Block[], path: string, codePoint: string): Promise<void> => {
      const error = await errorOf(content);
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details).toEqual({ path });
      expect(error.message).toContain(`before ${codePoint}`);
    };
    // A bold start of a name (the earlier form of sample line 34), a bold letter inside it, a bold Hebrew letter.
    await refused([paragraph(['Kundin: ', text('\u0641\u0627\u0637', { weight: 700 }), '\u0645\u0629'])], 'content[0].content[2]', 'U+0645');
    await refused([paragraph(['Kundin: \u0641\u0627', text('\u0637', { weight: 700 }), '\u0645\u0629'])], 'content[0].content[1]', 'U+0637');
    await refused([paragraph(['Kunde: \u05d3', text('\u05d5', { weight: 700 }), '\u05d3'])], 'content[0].content[1]', 'U+05D5');
    // A combining mark in a style of its own, after its letter or between two marks; a colour is a style too.
    for (const [base, mark] of [['\u0628', '\u0650'], ['\u0649', '\u0654']]) {
      await refused([paragraph([base!, text(mark!, { weight: 700 }), base!])], 'content[0].content[1]', `U+${mark!.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
    }
    await refused([paragraph(['\u0639\u064e', text('\u0644\u0650', { color: '#cc0000' }), '\u064a'])], 'content[0].content[1]', 'U+0644');
    // Through a tatweel, a zero-width non-joiner or a direction mark, which are inside a word.
    await refused([paragraph(['\u0628\u0640', text('\u0628', { color: '#cc0000' })])], 'content[0].content[1]', 'U+0628');
    await refused([paragraph(['\u0645\u06cc\u200c', text('\u0645', { color: '#cc0000' })])], 'content[0].content[1]', 'U+0645');
    await refused([paragraph(['\u0628\u200f', text('\u0628', { color: '#cc0000' })])], 'content[0].content[1]', 'U+0628');
    // In a heading, a table cell, a checkbox label and a choice label, the path is the inline's.
    await refused([heading(2, ['\u0628', text('\u0628', { weight: 700 })])], 'content[0].content[1]', 'U+0628');
    await refused([table({ columns: [{ fr: 1 }], rows: [[paragraph(['\u0628', text('\u0628', { weight: 700 })])]] })], 'content[0].rows[0][0].content[1]', 'U+0628');
    await refused([checkbox({ label: ['\u0628', text('\u0628', { weight: 700 })] })], 'content[0].label[1]', 'U+0628');
    await refused([choices({ items: [{ label: ['x'] }, { label: ['\u0628', text('\u0628', { weight: 700 })] }] })], 'content[0].items[1].label[1]', 'U+0628');
  });

  it('accepts a change of style at the edge of a word, and joins neighbours of one style into one word', () => {
    // At a space, a digit, punctuation, a Latin letter or an empty isolate pair the word ends.
    for (const [before, after] of [['\u0628 ', '\u0628'], ['\u0628', '1\u0628'], ['\u0628', '\u060c\u0628'], ['\u0628', 'a\u0628'], ['\u0628\u2067\u2069', '\u0628']]) {
      expect(() => layOut([paragraph([before!, text(after!, { weight: 700 })])])).not.toThrow();
    }
    // Two inlines of the same style are one word, shaped once: the letters join as in the word typed whole.
    const book = bookOf();
    const names = (content: Block[]): string[] =>
      textItems(layOut(content, book))
        .filter((item) => item.shaping?.script === 'arab')
        .map((item) => book.shape(item.face, item.text, item.features, item.shaping!).glyphs.map((glyph) => glyph.name).join('|'));
    expect(names([paragraph(['\u0643\u062a', '\u0627\u0628'])])).toEqual(names([paragraph(['\u0643\u062a\u0627\u0628'])]));
    expect(names([paragraph([text('\u0643\u062a', { color: '#cc0000' }), text('\u0627\u0628', { color: '#cc0000' })])])).toEqual(names([paragraph([text('\u0643\u062a\u0627\u0628', { color: '#cc0000' })])]));
    // A change of style in a paragraph without right-to-left text is drawn as it always was.
    expect(() => layOut([paragraph(['Wo', text('rt', { weight: 700 }), '\u0301x'])])).not.toThrow();
  });

  it('draws bold Arabic from the regular face when the fallback family has no bold face', () => {
    const regularOnly = new FontBook(FONTS.filter((font) => !(font.family === ARABIC && font.weight === 700)), { fallbackFonts: FALLBACK });
    const items = textItems(layOut([blockOf(byName('T-bold-arabic'), 'paragraph')], regularOnly));
    expect(items.filter((item) => item.shaping?.script === 'arab').map((item) => item.face.key)).toEqual([`${ARABIC}-400-normal`]);
  });
});

describe('measuring and drawing', () => {
  it('draws every run of a right-to-left paragraph with the glyphs and the width it was measured with', async () => {
    const book = bookOf();
    const laidOut = layOut(SAMPLE_LINES.map((line) => blockOf(line, 'paragraph')), book);
    const drawn: { text: string; glyphs: number[]; width: number }[] = [];
    const writer = new PdfkitWriter({ observe: (value, glyphs, width) => drawn.push({ text: value, glyphs, width }) });
    await writer.write(laidOut, { ...META, producer: 'test' });
    const expected = textItems(laidOut)
      .filter((item) => item.shaping)
      .map((item) => ({
        text: item.text,
        glyphs: book.shape(item.face, item.text, item.features, item.shaping!).glyphs.map((glyph) => glyph.id),
        width: book.measure(item.face, item.text, item.size, item.features, item.shaping),
      }));
    const got = drawn;
    expect(got.map(({ text: t, glyphs }) => ({ text: t, glyphs }))).toEqual(expected.map(({ text: t, glyphs }) => ({ text: t, glyphs })));
    got.forEach((run, i) => expect(Math.abs(run.width - expected[i]!.width)).toBeLessThanOrEqual(1e-6));
  });

  it('refuses to draw a right-to-left run when the shaping cannot be handed to the writer', () => {
    const rtl: Shaping = { script: 'hebr', direction: 'rtl', level: 1 };
    expect(() => new LayoutMemory().install({ _font: {} } as never, rtl)).toThrow(/internal error/);
    const own = { _font: { layoutRun: () => ({ glyphs: [], positions: [] }) } };
    Object.defineProperty(own._font, 'layoutRun', { value: own._font.layoutRun, enumerable: true });
    expect(() => new LayoutMemory().install(own as never, rtl)).toThrow(/internal error/);
  });
});

describe('lines with a page number or count', () => {
  const ARABIC_CUT = ['Seite ', pageNumber(), ' ', text('\u0643\u062a\u0627\u0628', { weight: 700 }), ' \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'];

  /** For every line of the first page: each run starts where the run before it ends, as drawn (shaped). */
  const gaps = (laidOut: LaidOut, book: FontBook): number[] => {
    const lines = drawnLines(textItems({ ...laidOut, pages: laidOut.pages.slice(0, 1) }));
    return lines.flatMap((line) => line.slice(1).map((item, k) => {
      const before = line[k]!;
      return item.x - (before.x + book.measure(before.face, before.text, before.size, before.features, before.shaping));
    }));
  };

  it('places the runs of such a line by their shaped widths, in a paragraph and in a centred footer', () => {
    for (const align of ['left', 'right', 'center'] as const) {
      const book = bookOf();
      const doc = validateDocument(documentOf([paragraph(ARABIC_CUT, { align })]));
      for (const gap of gaps(paginate(doc, createLayoutContext(doc, book)), book)) expect(Math.abs(gap)).toBeLessThanOrEqual(1e-6);
    }
    const book = bookOf();
    const footer = { content: [paragraph(['\u0635\u0641\u062d\u0629 ', pageNumber(), ' \u2013 ', text('\u0645\u0639\u0644\u200c\u0648\u0645\u0627\u062a', { weight: 700 })], { align: 'center' as const })] };
    const document = { ...documentOf([paragraph(['Inhalt'])]), page: { ...documentOf([]).page, margins: { top: 50, right: 50, bottom: 100, left: 50 }, footer } };
    const doc = validateDocument(document);
    for (const gap of gaps(paginate(doc, createLayoutContext(doc, book)), book)) expect(Math.abs(gap)).toBeLessThanOrEqual(1e-6);
  });

  it('reads the number with its digits through the structure tree', async ({ skip }) => {
    const content = [paragraph(ARABIC_CUT), paragraph(['\u05e2\u05de\u05d5\u05d3 ', pageNumber(), ' \u05de\u05ea\u05d5\u05da ', pageCount()])];
    const { pdf } = await render(documentOf(content), { fonts: FONTS, fallbackFonts: FALLBACK });
    const structure = await structureText(pdf);
    if (!structure) skip('poppler is not installed');
    expect(structure!.blocks.map((block) => block.text)).toEqual([
      'Seite 1 \u0643\u062a\u0627\u0628 \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
      '\u05e2\u05de\u05d5\u05d3 1 \u05de\u05ea\u05d5\u05da 1',
    ]);
  });
});

describe('the text read back through the structure tree', () => {
  it('reads back the characters that draw nothing at the end of a line or paragraph, but a soft hyphen, zero-width space or word joiner', async ({ skip }) => {
    const readBack = async (value: string, width: number): Promise<string | null> => {
      const document = { ...documentOf([paragraph([value])]), page: { width, height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } } };
      const structure = await structureText((await render(document, { fonts: FONTS, fallbackFonts: FALLBACK })).pdf);
      return structure === null ? null : structure.blocks[0]!.text;
    };
    // At the end of a line or paragraph, in any paragraph: not read back, alone or several together.
    const dropped = ['\u00ad', '\u200b', '\u2060', '\u00ad\u200b\u2060'];
    // At the end of a line or paragraph with right-to-left text: read back, as typed.
    const kept = ['\u200d', '\u200c', '\u200f', '\u200e', '\u061c', '\u2066\u2069', '\u2067\u2069', '\u2068\u2069', '\u200b\u200d', '\u200f\u00ad', '\u200d\u200b'];
    const without = (value: string): string => value.replace(/[\u00ad\u200b\u2060]+(?= |$)/gu, '');
    const cases: [string, string[]][] = [['\u0628\u0627\u0628', [...dropped, ...kept]], ['abcdef', dropped]];
    for (const [word, endings] of cases) {
      for (const ending of endings) {
        // At the paragraph's end; and at a line's end, two words in a column so narrow that each is a line.
        for (const [value, width] of [[`${word}${ending}`, 400], [`${word}${ending} ${word}`, 60]] as const) {
          const got = await readBack(value, width);
          if (got === null) return skip('poppler is not installed');
          expect(got, [...value].map((ch) => ch.codePointAt(0)!.toString(16)).join(' ')).toBe(without(value));
        }
      }
    }
  });

  for (const context of ['paragraph', 'heading', 'cell'] as const) {
    it(`reads every sample line as typed, as ${context}`, async ({ skip }) => {
      // A heading keeps with what follows: each is followed by a paragraph of its own, which is not compared.
      const content = SAMPLE_LINES.flatMap((line) => (context === 'heading' ? [blockOf(line, context), paragraph(['Ende'])] : [blockOf(line, context)]));
      const { pdf } = await render(documentOf(content), { fonts: FONTS, fallbackFonts: FALLBACK });
      const structure = await structureText(pdf);
      if (!structure) skip('poppler is not installed');
      const texts = structure!.blocks.filter((block) => (context === 'heading' ? block.type === 'H2' : block.type === 'P')).map((block) => block.text);
      expect(texts).toEqual(SAMPLE_LINES.map(textOf));
      await checkPdf(pdf);
    }, 120_000);
  }
});

const errorOf = async (content: Block[]): Promise<RenderError> => {
  try {
    await render(documentOf(content), { fonts: FONTS, fallbackFonts: FALLBACK });
  } catch (error) {
    return error as RenderError;
  }
  throw new Error('rendered');
};

describe('what a paragraph with right-to-left text may hold', () => {
  it('keeps a long run of characters that draw nothing at a word\'s edge with its word in time linear in its length', () => {
    const book = bookOf();
    const face = book.face('Inter', 400, false);
    const run = (n: number): { calls: number; ms: number } => {
      const runs: Run[] = [{ text: `\u0628${'\u200b'.repeat(n)} \u0628 ${'\u00ad'.repeat(n)}\u0628`, face, size: 10, color: '#000000', features: [], lang: 'de' }];
      let calls = 0;
      let ms = Infinity;
      for (let k = 0; k < 3; k += 1) {
        calls = 0;
        const started = performance.now();
        bidiRuns(runs, book, 'content[0]', 'content[0].content', () => void (calls += 1), { left: 1_000_000, fail: () => new Error('pieces') });
        ms = Math.min(ms, performance.now() - started);
      }
      return { calls, ms };
    };
    const small = run(2_000);
    const large = run(16_000);
    // The time checks grow with the text, and so does the time: a pass that went back over the run from each of its
    // characters would take about 64 times as long for 8 times the characters.
    expect(large.calls / small.calls).toBeLessThan(8.8);
    expect(large.ms).toBeLessThan(Math.max(small.ms, 5) * 24);
  });

  it('cuts and checks a paragraph of many pieces in time linear in their number', () => {
    // Marks between two words, each in a colour of its own (no letter among them: no word, so not refused): the
    // case that a pass from every piece over its neighbours would make quadratic. The calls of the time check
    // count the work.
    const book = bookOf();
    const face = book.face('Inter', 400, false);
    const run = (value: string, color: string): Run => ({ text: value, face, size: 10, color, features: [], lang: 'de' });
    const calls = (n: number): number => {
      const runs = [run('\u0628 ', '#000000'), ...Array.from({ length: n }, (_, k) => run('\u064e', k % 2 === 0 ? '#cc0000' : '#000000')), run(' \u0628', '#000000')];
      let count = 0;
      const pieces = bidiRuns(runs, book, 'content[0]', 'content[0].content', () => void (count += 1), { left: 1_000_000, fail: () => new Error('pieces') });
      expect(pieces.length).toBeGreaterThan(n);
      return count;
    };
    expect(calls(8_000) / calls(1_000)).toBeLessThan(8.8);
  });

  it('does not break a Hebrew or Arabic word at a soft hyphen typed in it, and breaks other words there as before', () => {
    const linesOf = (value: string, width: number): { text: string; end?: string }[][] => {
      const document: DocumentNode = { ...documentOf([paragraph([value])]), page: { width: width + 40, height: 842, margins: { top: 20, right: 20, bottom: 20, left: 20 } } };
      const doc = validateDocument(document);
      return drawnLines(textItems(paginate(doc, createLayoutContext(doc, bookOf()))));
    };
    const hebrew = '\u05d1\u05d9\u05ea\u00ad\u05d4\u05e1\u05e4\u05e8';
    const arabic = '\u0645\u0633\u062a\u0634\u0641\u0649\u00ad\u0627\u0644\u0645\u062f\u064a\u0646\u0629';
    for (const width of [25, 40, 60]) {
      for (const word of [hebrew, arabic]) {
        const lines = linesOf(`ab ${word} cd`, width);
        // No hyphen is added anywhere in such a paragraph's words of those scripts.
        expect(lines.flat().filter((item) => item.end === 'hyphen')).toEqual([]);
        expect(lines.flat().some((item) => item.text.includes('-'))).toBe(false);
        // The word is on one line where it fits one; else it is cut at the edge, as a word without a soft hyphen.
        const atSoftHyphen = lines.findIndex((line) => line.some((item) => item.text.includes('\u00ad')));
        expect(atSoftHyphen).not.toBe(-1);
        expect(linesOf(`ab ${word.replace('\u00ad', '')} cd`, width).map((line) => line.map((item) => item.text.replace('\u00ad', '')).join('|'))).toEqual(
          lines.map((line) => line.map((item) => item.text.replace('\u00ad', '')).join('|')),
        );
      }
    }
    // The Hebrew word fits 40 pt whole.
    expect(linesOf(`ab ${hebrew} cd`, 40).some((line) => line.some((item) => item.text.includes('\u05d1') && item.text.includes('\u05e8')))).toBe(true);
    // A Latin word with a soft hyphen in the same paragraph still breaks there, with a hyphen.
    const latin = linesOf('Donau\u00addampf \u05e9\u05dc\u05d5\u05dd', 25).flat();
    expect(latin.some((item) => item.end === 'hyphen' && item.text.endsWith('-'))).toBe(true);
  });

  const refused: [string, number, CharacterRefusal][] = [
    ['left-to-right override', 0x202d, 'direction override'],
    ['right-to-left override', 0x202e, 'direction override'],
    ['Hebrew presentation form', 0xfb2a, 'presentation form'],
    ['Arabic presentation form', 0xfb56, 'presentation form'],
    ['Arabic ligature', 0xfdf2, 'presentation form'],
    ['Arabic presentation form B', 0xfe8d, 'presentation form'],
    ['Arabic ligature lam-alef', 0xfefb, 'presentation form'],
    ['Syriac', 0x0710, 'script not accepted'],
    ['Thaana', 0x0780, 'script not accepted'],
    ["N'Ko", 0x07ca, 'script not accepted'],
    ['Samaritan', 0x0800, 'script not accepted'],
    ['Phoenician', 0x10900, 'script not accepted'],
    ['Arabic mathematical letters', 0x1ee00, 'script not accepted'],
    ['Arabic Extended-B (Unicode 14)', 0x0870, 'not in Unicode 13'],
    ['Arabic Extended-A, added in Unicode 14', 0x08b5, 'not in Unicode 13'],
    ['Arabic, added in Unicode 14', 0x061d, 'not in Unicode 13'],
    // Letters of Unicode 13 that the shaper's data predates: it would not join them.
    ...Array.from({ length: 10 }, (_, i): [string, number, CharacterRefusal] => [`Arabic Extended-A, not joined by the shaper (${i + 1} of 10)`, 0x08be + i, 'joining not supported']),
  ];
  it.each(refused)('refuses %s, naming the character', async (_, codePoint, reason) => {
    const error = await errorOf([paragraph(['Kunde \u05d3\u05d5\u05d3 ', `x${String.fromCodePoint(codePoint)}y`])]);
    expectRefusedCharacter(error, 'content[0]', `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`, reason);
  });

  it('accepts the letters next to the refused ones, in each block', async () => {
    // The first and last letter of Arabic Supplement, the first of Arabic Extended-A and the one before U+08BE.
    for (const codePoint of [0x0750, 0x077f, 0x08a0, 0x08bd]) {
      const letter = String.fromCodePoint(codePoint);
      expect(() => checkRightToLeft(`\u05d3 ${letter}`, 'content[0]')).not.toThrow();
      await expect(render(documentOf([paragraph(['Kunde \u05d3\u05d5\u05d3 ', `\u0628${letter}\u0628`])]), { fonts: FONTS, fallbackFonts: FALLBACK })).resolves.toBeDefined();
    }
  });

  it('reports a character refused by rule or missing from every font before a style change inside a word, and before the face of a later inline', async () => {
    // A character no font has, before an inline whose face is not registered (a paragraph without right-to-left text).
    expect(await errorOf([paragraph(['a\u202d', text('x', { italic: true, weight: 600 })])])).toMatchObject({ code: 'MISSING_GLYPH', details: { char: 'U+202D' } });
    // A character refused by rule, or one no font has, before a style change inside a word.
    const styled = (last: string): Block => paragraph(['\u0628\u0628', text('\u0628', { weight: 700 }), `\u0628 ${last}`]);
    expect(await errorOf([styled('\u202e')])).toMatchObject({ code: 'MISSING_GLYPH', details: { char: 'U+202E', reason: 'direction override' } });
    expect(await errorOf([styled('\u0e01')])).toMatchObject({ code: 'MISSING_GLYPH', details: { char: 'U+0E01' } });
    // A character refused by rule before an inline whose face is not registered.
    expect(await errorOf([paragraph(['\u08be ', text('x', { italic: true, weight: 600 })])])).toMatchObject({ code: 'MISSING_GLYPH', details: { char: 'U+08BE', reason: 'joining not supported' } });
    // An inline whose face is not registered, before a character no font has in a later inline.
    expect(await errorOf([paragraph([text('\u05d3', { italic: true, weight: 600 }), ' \u0e01'])])).toMatchObject({ code: 'DOCUMENT_INVALID', details: { family: 'Inter', weight: 600, italic: true } });
  });

  it('names the cell a refused character is in', async () => {
    const error = await errorOf([table({ columns: [{ width: 200 }], rows: [[paragraph(['\u05d3\u05d5\u05d3 \u202e'])]] })]);
    expectRefusedCharacter(error, 'content[0].rows[0][0]', 'U+202E', 'direction override');
  });

  it('accepts the marks, isolates and embeddings, and ignores an unmatched closing character', () => {
    for (const ch of ['\u200e', '\u200f', '\u061c', '\u2066', '\u2067', '\u2068', '\u2069', '\u202a', '\u202b', '\u202c']) {
      expect(() => checkRightToLeft(`\u05d3 ${ch} x`, 'content[0]')).not.toThrow();
    }
    expect(() => checkRightToLeft('\u202c\u2069\u202c \u05d3', 'content[0]')).not.toThrow();
  });

  it('nests isolates and embeddings at most 16 deep together, and refuses one more', () => {
    const nest = (n: number, open: string, close: string): string => `${open.repeat(n)}\u05d3${close.repeat(n)}`;
    expect(() => checkRightToLeft(nest(16, '\u2067', '\u2069'), 'content[0]')).not.toThrow();
    expect(() => checkRightToLeft(nest(16, '\u202b', '\u202c'), 'content[0]')).not.toThrow();
    expect(() => checkRightToLeft(`${'\u202b'.repeat(8)}${nest(8, '\u2066', '\u2069')}${'\u202c'.repeat(8)}`, 'content[0]')).not.toThrow();
    for (const text17 of [nest(17, '\u2067', '\u2069'), nest(17, '\u202a', '\u202c'), `${'\u202b'.repeat(9)}${nest(8, '\u2066', '\u2069')}`]) {
      expect(() => checkRightToLeft(text17, 'content[0]')).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED', details: { limit: 'maxBidiNesting', value: 16 } }));
    }
    // A closing character pops what it closes: sixteen after sixteen are never more than sixteen deep.
    expect(() => checkRightToLeft(`${nest(16, '\u2067', '\u2069')}${nest(16, '\u202b', '\u202c')}`, 'content[0]')).not.toThrow();
    // A line break starts a new paragraph: nothing stays open across it.
    expect(() => checkRightToLeft(`${'\u2067'.repeat(16)}\n${'\u2067'.repeat(16)}\u05d3`, 'content[0]')).not.toThrow();
  });

  it('opens at most 1,024 isolates and embeddings in one text: at the bound the levels are asked for once, one more is refused before them', async () => {
    // 1,024 isolates spread over 65,536 code units: the case whose levels take longest (they grow with the isolates).
    const atBound = (n: number): string => {
      const unit = '\u2068x\u2069';
      const room = Math.floor(65_536 / n);
      const filler = '\u05d0\u05d1\u05d2 def '.repeat(Math.ceil(room / 8));
      let s = '';
      for (let i = 0; i < n; i += 1) s += unit + filler.slice(0, room - unit.length);
      return (s + filler).slice(0, 65_536);
    };
    const text1024 = atBound(1_024);
    expect(text1024.length).toBe(65_536);
    // The bound itself: raising it is a change this test has to see.
    expect(MAX_BIDI_INITIATORS).toBe(1_024);
    // The step at the bound, as a count: the levels, the one computation without a time check of its own, are
    // asked for once for the whole text, holding at most 1,024 initiators; one more and they are not asked for.
    const initiators = (t: string): number => [...t].filter((ch) => /[\u202a\u202b\u2066-\u2068]/.test(ch)).length;
    const asked: number[] = [];
    const counting = { levels: (t: string, c: () => void) => (asked.push(initiators(t)), vendoredLevels.levels(t, c)), mirror: vendoredLevels.mirror };
    const before = useParagraphLevels(counting);
    try {
      await render(documentOf([paragraph([text1024])]), { fonts: FONTS, fallbackFonts: FALLBACK, limits: { maxPages: 200, maxItems: 1_000_000 } });
      expect(asked).toEqual([1_024]);
      asked.length = 0;
      const error = await errorOf([paragraph([`${text1024.slice(0, 65_533)}\u2066a\u2069`])]);
      expect(error.code).toBe('LIMIT_EXCEEDED');
      expect(error.details).toEqual({ limit: 'maxBidiInitiators', value: 1_024 });
      expect(asked).toEqual([]);
      // Embeddings count too, and so do initiators nested inside each other.
      expect(() => checkRightToLeft(`${'\u202ba\u202c'.repeat(1_025)}\u05d0`, 'content[0]')).toThrow(expect.objectContaining({ details: { limit: 'maxBidiInitiators', value: 1_024 } }));
      expect(() => checkRightToLeft(`${'\u202ba\u202c'.repeat(512)}${'\u2066b\u2069'.repeat(512)}\u05d0`, 'content[0]')).not.toThrow();
      // A closing character with nothing to close opens nothing.
      expect(() => checkRightToLeft(`${'\u2069'.repeat(2_000)}${'\u202c'.repeat(2_000)}\u05d0`, 'content[0]')).not.toThrow();
    } finally {
      useParagraphLevels(before);
    }
  }, 60_000);

  it('refuses a paragraph with right-to-left text of more than 65,536 code units before any work on it', async () => {
    let calls = 0;
    const counting = { levels: (t: string, c: () => void) => ((calls += 1), sampleLevels.levels(t, c)), mirror: sampleLevels.mirror };
    const before = useParagraphLevels(counting);
    try {
      const atBound = '\u05d0\u05d1\u05d2 '.repeat(16_384);
      expect(atBound.length).toBe(65_536);
      const fine = await render(documentOf([paragraph([atBound])]), { fonts: FONTS, fallbackFonts: FALLBACK, limits: { maxPages: 200 } });
      expect(fine.pageCount).toBeGreaterThan(1);
      calls = 0;
      const error = await errorOf([paragraph([`${atBound}\u05d0`])]);
      expect(error.code).toBe('LIMIT_EXCEEDED');
      expect(error.details).toEqual({ limit: 'maxBidiParagraphLength', value: 65_536 });
      expect(calls).toBe(0);
    } finally {
      useParagraphLevels(before);
    }
  }, 60_000);

  it('leaves a paragraph without right-to-left letters as it was, overrides included', async () => {
    // No Hebrew or Arabic and no accepted direction character: nothing is reordered, so an override is not
    // refused there; the font of the text decides, as in 0.5.0, whose errors for these paragraphs these are.
    const before = useParagraphLevels(undefined);
    try {
      for (const [value, fallbackFonts] of [['abc \u202e def', []], ['abc \u202e def', [MONO]], ['\u202dKonto 1234', []]] as const) {
        const error = await (async () => {
          try {
            await render(documentOf([paragraph([value])]), { fonts: FONTS, fallbackFonts: [...fallbackFonts] });
          } catch (thrown) {
            return thrown as RenderError;
          }
          throw new Error('rendered');
        })();
        expect(error.code).toBe('MISSING_GLYPH');
        expect(error.details).toEqual({ char: value.includes('\u202e') ? 'U+202E' : 'U+202D', font: 'Inter-400-normal' });
      }
      // With a direction character it does take the path where text is reordered, and the override is refused.
      expectRefusedCharacter(await errorOf([paragraph(['\u202dKonto 1234\u202c'])]), 'content[0]', 'U+202D', 'direction override');
    } finally {
      useParagraphLevels(before);
    }
  });

  it('names the first character no font has, in the order of the text, as where nothing is reordered', async () => {
    const before = useParagraphLevels(undefined);
    const restoreLevels = withLevels();
    try {
      // U+2610 is in no font without the fallback fonts, U+05D0 never: the first is named, as in 0.5.0.
      const value = textOf(byName('T-box-hebrew'));
      const error = await (async () => {
        try {
          await render(documentOf([paragraph([value])]), { fonts: FONTS.filter((font) => font.family !== HEBREW) });
        } catch (thrown) {
          return thrown as RenderError;
        }
        throw new Error('rendered');
      })();
      expect(error.details).toEqual({ char: 'U+2610', font: 'Inter-400-normal' });
    } finally {
      restoreLevels();
      useParagraphLevels(before);
    }
  });

  it('leaves the details of a character no font has as they were: no path, no reason', async () => {
    // As 0.5.0 gives them, message included.
    for (const [value, fallbackFonts, char] of [['Gru\u00df \u{1f600}', [], 'U+1F600'], ['Gru\u00df \u4e2d', [MONO], 'U+4E2D']] as const) {
      const error = await (async () => {
        try {
          await render(documentOf([paragraph([value])]), { fonts: FONTS, fallbackFonts: [...fallbackFonts] });
        } catch (thrown) {
          return thrown as RenderError;
        }
        throw new Error('rendered');
      })();
      expect(error.code).toBe('MISSING_GLYPH');
      expect(error.details).toEqual({ char, font: 'Inter-400-normal' });
      expect(error.message).toBe(`Font Inter-400-normal has no glyph for ${char}.`);
    }
  });

  it('adds no hyphen inside a Hebrew or Arabic word', () => {
    const items = textItems(layOut([table({ columns: [{ width: 70 }], rows: [[paragraph(inlines(byName('T-long-hebrew')), { hyphenate: true })]] })]));
    expect(drawnLines(items).length).toBeGreaterThan(2);
    for (const item of items) if (item.shaping?.direction === 'rtl') expect(item.text).not.toContain('-');
  });

  it('calls the checkpoint for every character on the new path', () => {
    const sample = byName('L29');
    let calls = 0;
    const doc = validateDocument(documentOf([blockOf(sample, 'paragraph')]));
    paginate(doc, createLayoutContext(doc, bookOf(), { checkpoint: () => (calls += 1) }));
    let plain = 0;
    const latin = validateDocument(documentOf([paragraph(['x'.repeat(textOf(sample).length)])]));
    paginate(latin, createLayoutContext(latin, bookOf(), { checkpoint: () => (plain += 1) }));
    expect(calls - plain).toBeGreaterThanOrEqual(textOf(sample).length);
  });
});
