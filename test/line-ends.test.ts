// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every kind of line end starts a new line as a newline does. Each document with a carriage return, a carriage
// return and newline, a vertical tab, a form feed, U+0085, U+2028 or U+2029 is held against its twin with a newline
// in that place: the same bytes, or the same error. Documents with a carriage return and newline keep the bytes
// they had when a carriage return was removed.

import { describe, expect, it } from 'vitest';
import { RenderError, beside, box, checkbox, choices, createTextChecker, grid, group, heading, pageCount, pageNumber, paragraph, placed, render, section, table, text } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, Inline, RenderOptions } from '../src/index.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { scaledFont } from './support/scaled-fonts.ts';
import { structureText } from './support/struct.ts';

const { fonts } = basicFixture();
const HEBREW = 'Noto Sans Hebrew';
const ARABIC = 'Noto Sans Arabic';
const MONO = 'DejaVu Sans Mono';
const SEPARATORS = 'With Separators';
const single = (family: string, data: Uint8Array): FontInput => ({ family, weight: 400, style: 'normal', data });
const allFonts: FontInput[] = [
  ...fonts,
  single(HEBREW, loadFont('NotoSansHebrew-Regular.ttf')),
  single(ARABIC, loadFont('NotoSansArabic-Regular.ttf')),
  single(MONO, loadFont('DejaVuSansMono.ttf')),
  // A font that has glyphs for U+2028 and U+2029, as some fonts do.
  single(SEPARATORS, scaledFont(loadFont('Inter-Regular.ttf'), { add: { '\u2028': 'x', '\u2029': 'y' } })),
];
const FALLBACKS = [HEBREW, ARABIC, MONO];
const PLAIN: RenderOptions = { fonts };
const WITH_FALLBACKS: RenderOptions = { fonts: allFonts, fallbackFonts: FALLBACKS };

const KINDS: Record<string, string> = {
  'CR': '\r', 'CR LF': '\r\n', 'VT': '\u000b', 'FF': '\u000c', 'NEL': '\u0085', 'LS': '\u2028', 'PS': '\u2029',
};

const documentOf = (content: Block[], extra: Partial<DocumentNode['page']> = {}, font = 'Inter'): DocumentNode => ({
  meta: { title: 'Timetable', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 300, height: 400, margins: { top: 60, right: 40, bottom: 60, left: 40 }, ...extra },
  style: { font, size: 10, lineHeight: 13, spaceAfter: 4 },
  content,
});

const body = (inl: Inline[], font?: string): DocumentNode => documentOf([paragraph(inl)], {}, font);
const two = [{ fr: 1 }, { fr: 1 }];

/** Margins that hold a band of five lines. */
const ROOM = { margins: { top: 100, right: 40, bottom: 100, left: 40 } };

/** Every place that takes text, with the given inline content in it. */
const CONTAINERS: Record<string, (inl: Inline[]) => DocumentNode> = {
  'body': (inl) => body(inl),
  'heading': (inl) => documentOf([heading(1, inl)]),
  'section': (inl) => documentOf([section([paragraph(inl)], { lang: 'de' })]),
  'table cell': (inl) => documentOf([table({ columns: two, header: [[paragraph(['One']), paragraph(['Two'])]], rows: [[paragraph(inl), paragraph(['Cell'])]] })]),
  'table header cell': (inl) => documentOf([table({ columns: two, header: [[paragraph(inl), paragraph(['Two'])]], rows: [[paragraph(['A']), paragraph(['B'])]] })]),
  'auto column': (inl) => documentOf([table({ columns: [{ auto: true }, { fr: 1 }], rows: [[paragraph(inl), paragraph(['Cell'])]] })]),
  'beside, content': (inl) => documentOf([beside({ width: 60, gap: 10, side: paragraph(['Side note']), content: [paragraph(inl)] })]),
  'beside, side': (inl) => documentOf([beside({ width: 90, gap: 10, side: paragraph(inl), content: [paragraph(['Main text.'])] })]),
  'placed': (inl) => documentOf([paragraph(['Lead in.']), placed({ x: 40, y: 150, width: 150, height: 120, content: [paragraph(inl)] })]),
  'box': (inl) => documentOf([box([paragraph(inl)], { stroke: { width: 0.6, color: '#333333' }, inset: 6 })]),
  'grid': (inl) => documentOf([grid({ columns: two, cells: [[paragraph(inl)], [paragraph(['Next to it'])]] })]),
  'group': (inl) => documentOf([group([paragraph(inl)], { keepTogether: true })]),
  'checkbox': (inl) => documentOf([checkbox({ label: inl })]),
  'choices': (inl) => documentOf([choices({ items: [{ label: inl }, { label: ['Other'] }] })]),
  'header': (inl) => documentOf([paragraph(['Body.'])], { ...ROOM, header: { content: [paragraph(inl)] } }),
  'footer': (inl) => documentOf([paragraph(['Body.'])], { ...ROOM, footer: { content: [paragraph(inl)] } }),
};

type Outcome = { hash: string; pdf: Uint8Array } | { code: string; message: string; details: unknown };
const outcomeOf = async (document: DocumentNode, options: RenderOptions): Promise<Outcome> => {
  try {
    const { pdf } = await render(document, options);
    return { hash: pinnedHash(pdf), pdf };
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const { code, message, details } = error as RenderError;
    return { code, message, details };
  }
};
/** The bytes as a hash, or the error: what two twins have in common. */
const comparable = (outcome: Outcome): unknown => ('hash' in outcome ? outcome.hash : outcome);

const bold = (value: string): Inline => text(value, { weight: 700 });
/** The inline content with `end` in the place of every newline. */
const withEnd = (inl: Inline[], end: string): Inline[] =>
  inl.map((one) => (typeof one === 'string' ? one.replaceAll('\n', end) : 'text' in one ? { ...one, text: one.text.replaceAll('\n', end) } : one));

/** Where the line ends stand, as newlines. None ends an inline before one that starts with a newline. */
const FORMS: Record<string, Inline[]> = {
  'in the middle': ['Gate 3.\nPlease wait'],
  'doubled': ['Gate 3.\n\nPlease wait'],
  'at the start': ['\nGate 3.'],
  'at the end': ['Gate 3.\n'],
  'alone': ['\n'],
  'around spaces': ['Gate 3. \n Please wait'],
  'at the end of an inline': ['Gate 3.\n', bold('Please wait')],
  'at the start of an inline': ['Gate 3.', bold('\nPlease wait')],
  'an inline of its own': ['Gate 3.', text('\n', { size: 24 }), bold('Please wait')],
  'around a page number': ['Page\n', pageNumber(), '\nof ', pageCount()],
  'before a removed character': ['Gate 3.\n\ufe0f', bold('Please wait')],
};

describe('a line end of another kind than a newline', () => {
  it('gives the bytes of a newline in every place that takes text', async () => {
    for (const [place, make] of Object.entries(CONTAINERS)) {
      for (const [form, inl] of Object.entries(FORMS)) {
        const want = await outcomeOf(make(inl), PLAIN);
        expect(want, `${place}, ${form}`).toHaveProperty('hash');
        for (const [kind, end] of Object.entries(KINDS)) {
          expect(comparable(await outcomeOf(make(withEnd(inl, end)), PLAIN)), `${place}, ${form}, ${kind}`).toEqual(comparable(want));
        }
      }
    }
  }, 240_000);

  it('gives the error of a newline where the added lines do not fit', async () => {
    const lines = Array.from({ length: 8 }, (_, k) => `Stop ${k + 1}`).join('\n');
    const tight = (inl: Inline[]): DocumentNode => documentOf([placed({ x: 40, y: 150, width: 150, height: 40, content: [paragraph(inl)] })]);
    const cases: [string, (inl: Inline[]) => DocumentNode, Inline[], RenderOptions, string][] = [
      ['placed', tight, [lines], PLAIN, 'LAYOUT_IMPOSSIBLE'],
      ['pages', (inl) => body(inl), ['x\n'.repeat(60)], { fonts, limits: { maxPages: 1 } }, 'LIMIT_EXCEEDED'],
      ['items', (inl) => body(inl), [lines], { fonts, limits: { maxItems: 4 } }, 'LIMIT_EXCEEDED'],
      ['a missing glyph after it', (inl) => body(inl), ['Stop\n\u4e2d'], PLAIN, 'MISSING_GLYPH'],
      ['a style change in a word after it', (inl) => body(inl), ['Stop\n\u05e9\u05dc', bold('\u05d5\u05dd')], WITH_FALLBACKS, 'DOCUMENT_INVALID'],
    ];
    for (const [name, make, inl, options, code] of cases) {
      const want = await outcomeOf(make(inl), options);
      expect(want, name).toMatchObject({ code });
      for (const [kind, end] of Object.entries(KINDS)) expect(comparable(await outcomeOf(make(withEnd(inl, end)), options)), `${name}, ${kind}`).toEqual(want);
    }
  }, 60_000);

  it('gives the bytes of a newline in text from fallback fonts and in right-to-left text', async () => {
    const texts: Record<string, Inline[]> = {
      'a symbol': ['Seat \u2654\n\u2654 taken'],
      'Hebrew': ['\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd\n\u05ea\u05d5\u05d3\u05d4 \u05e8\u05d1\u05d4'],
      'Arabic': ['\u0645\u0631\u062d\u0628\u0627\n\u0634\u0643\u0631\u0627', '\n\u0634\u0643\u0631\u0627'],
      'Hebrew and Latin': ['Gate \u05d0\u05d1\u05d2\n3, \u05d3\u05d4\u05d5 (A)\n\u05d0 B'],
      'an isolate left open': ['\u05d0\u05d1 \u2067A (1)\nB 2\u2069 \u05d2\u05d3'],
      'isolates on both sides': ['\u05d0\u05d1 \u2066A 1\u2069\n\u2068\u05d2 2\u2069 B'],
      'an embedding left open': ['\u05d0\u05d1 \u202bA 1\nB 2\u202c \u05d2'],
    };
    for (const [name, inl] of Object.entries(texts)) {
      const want = await outcomeOf(body(inl), WITH_FALLBACKS);
      expect(want, name).toHaveProperty('hash');
      for (const [kind, end] of Object.entries(KINDS)) expect(comparable(await outcomeOf(body(withEnd(inl, end)), WITH_FALLBACKS)), `${name}, ${kind}`).toEqual(comparable(want));
    }
  }, 60_000);

  it('is not drawn and not in the tag text in a font that has a glyph for it', async ({ skip }) => {
    for (const inl of [['Gate 3.\nPlease wait'], ['\u05d0\u05d1 \u2067Gate 3\nB\u2069 \u05d2\u05d3']]) {
      const want = await outcomeOf(body(inl, SEPARATORS), WITH_FALLBACKS);
      expect(want).toHaveProperty('hash');
      for (const [kind, end] of Object.entries(KINDS)) {
        expect(comparable(await outcomeOf(body(withEnd(inl, end), SEPARATORS), WITH_FALLBACKS)), kind).toEqual(comparable(want));
      }
    }
    const { pdf } = await render(body(['Gate 3.\u2028Please\u2029wait'], SEPARATORS), WITH_FALLBACKS);
    await checkPdf(pdf);
    const structure = await structureText(pdf);
    if (!structure) skip('poppler is not installed');
    expect(JSON.stringify(structure)).not.toMatch(/[\u2028\u2029]/);
  }, 60_000);

  it('adds no space to the tag text when nothing visible follows', async () => {
    const bare = await outcomeOf(body(['Gate 3.']), PLAIN);
    expect(bare).toHaveProperty('hash');
    for (const tail of [[], ['  '], ['\u200b\u00ad'], [bold(' ')], ['\ufe0f', '']] as Inline[][]) {
      const want = comparable(await outcomeOf(body(['Gate 3.\n', ...tail]), PLAIN));
      for (const [kind, end] of Object.entries(KINDS)) {
        const label = `${kind}, ${JSON.stringify(tail)}`;
        const got = await outcomeOf(body([`Gate 3.${end}`, ...tail]), PLAIN);
        expect(comparable(got), label).toEqual(want);
        const structure = 'pdf' in got ? await structureText(got.pdf) : null;
        if (structure) expect(JSON.stringify(structure), label).not.toContain('Gate 3. ');
      }
    }
  }, 60_000);

  it('makes a valid PDF/A-2a file', async () => {
    const content = Object.values(KINDS).map((end) => paragraph([`Gate 3.${end}Please wait${end}`, bold(`${end}Thank you`)]));
    const { pdf } = await render(documentOf(content), PLAIN);
    await checkPdf(pdf);
  }, 60_000);
});

describe('a carriage return and newline', () => {
  // Pinned from the version before these characters started lines, in which a carriage return was removed.
  const BEFORE: Record<string, string> = {
    'at the very end': '846b7e33510559c91123cf0828c540ff7e7f136d8b9108b703a8bad6269e056c',
    'at the very start': '095c342522c1bb6659274f89f4b5bcedd9aab5e1318f9d980ca2ea8294687841',
    'before a page number': '611e5ab727771db6dae593c3b1d1c32600acac6141cd6a936422c47f649d6968',
    'between right-to-left runs': 'cf32f19a98641fc5dcf617388a469336cf958d10b6251a423630c278a1bcf49a',
    'inside one inline': '997614e2d13d853c29fde7399afc8494c5ea1790844b392b10878af1dc35951c',
    'over three inlines': '997614e2d13d853c29fde7399afc8494c5ea1790844b392b10878af1dc35951c',
    'split at the very end': '846b7e33510559c91123cf0828c540ff7e7f136d8b9108b703a8bad6269e056c',
    'split at the very start': '095c342522c1bb6659274f89f4b5bcedd9aab5e1318f9d980ca2ea8294687841',
    'split between right-to-left runs': 'd098e8adfe57d922240b385a3a8fa290e9da3e11e3d811fe551f06629b422ddf',
    'split over two inlines': '997614e2d13d853c29fde7399afc8494c5ea1790844b392b10878af1dc35951c',
    'split over two inlines of different style': '2d1c20d3cfd3d4044775693147b5b5e05330e24b3c608953596555df6f0321a0',
    'twice, split': 'af8da28f2048ab92518560d9bf88ef260eb86c94c8fbdf7a23018cbea1e75eac',
    'with empty inlines between': '997614e2d13d853c29fde7399afc8494c5ea1790844b392b10878af1dc35951c',
    'with removed characters between': '997614e2d13d853c29fde7399afc8494c5ea1790844b392b10878af1dc35951c',
  };
  const shalom = '\u05e9\u05dc\u05d5\u05dd';
  /** Each form with what it is with a newline alone. */
  const CASES: [string, Inline[], Inline[]][] = [
    ['inside one inline', ['Gate 3.\r\nPlease wait'], ['Gate 3.\nPlease wait']],
    ['split over two inlines', ['Gate 3.\r', '\nPlease wait'], ['Gate 3.\n', 'Please wait']],
    ['split over two inlines of different style', ['Gate 3.\r', text('\nPlease wait', { weight: 700, size: 16 })], ['Gate 3.', text('\nPlease wait', { weight: 700, size: 16 })]],
    ['at the very start', ['\r\nGate 3.'], ['\nGate 3.']],
    ['at the very end', ['Gate 3.\r\n'], ['Gate 3.\n']],
    ['split at the very start', ['\r', '\nGate 3.'], ['\n', 'Gate 3.']],
    ['split at the very end', ['Gate 3.\r', '\n'], ['Gate 3.', '\n']],
    ['with empty inlines between', ['Gate 3.\r', '', bold(''), '\nPlease wait'], ['Gate 3.', '\nPlease wait']],
    ['with removed characters between', ['Gate 3.\r\ufe0f', '\u0000', '\ufe0e\nPlease wait'], ['Gate 3.', '\nPlease wait']],
    ['over three inlines', ['Gate 3.', text('\r', { size: 30 }), '', '\n', 'Please wait'], ['Gate 3.', '\n', 'Please wait']],
    ['twice, split', ['Gate 3.\r', '\n\r', '\nPlease wait'], ['Gate 3.\n', '\nPlease wait']],
    ['between right-to-left runs', [`${shalom}\r\n${shalom}`], [`${shalom}\n${shalom}`]],
    ['split between right-to-left runs', [`${shalom}\r`, bold(`\n${shalom}`)], [`${shalom}\n`, bold(shalom)]],
    ['before a page number', ['Page\r\n', pageNumber()], ['Page\n', pageNumber()]],
  ];

  it('keeps its bytes, and they are those of a newline', async () => {
    const got: Record<string, string> = {};
    for (const [name, inl, twin] of CASES) {
      const options = name.includes('right-to-left') ? { fonts: [...allFonts, { ...single(HEBREW, loadFont('NotoSansHebrew-Bold.ttf')), weight: 700 as const }], fallbackFonts: [HEBREW] } : PLAIN;
      const outcome = await outcomeOf(body(inl), options);
      expect(outcome, name).toHaveProperty('hash');
      got[name] = comparable(outcome) as string;
      expect(got[name], name).toBe(comparable(await outcomeOf(body(twin), options)));
    }
    expect(got).toEqual(BEFORE);
  }, 60_000);

  it('counts the pieces of a right-to-left paragraph as before, also where an inline ends inside it', async () => {
    // The newline belongs to the inline it is written in: moved to the one with the carriage return, the paragraph
    // would be cut into fewer pieces and no longer reach the limit.
    const split = (end: string): Inline[] => [
      pageNumber(), '\u2068', text(`\u202b${end}`, { size: 5 }), text('\n', { size: 16 }), '\u00b7', pageCount(), text('\n  \u202c', { size: 5 }), text('\n', { size: 16 }),
    ];
    for (const maxItems of [5, 6, 7, 8]) {
      const options = { ...WITH_FALLBACKS, limits: { maxItems } };
      const want = comparable(await outcomeOf(body(split('')), options));
      if (maxItems === 6) expect(want).toMatchObject({ code: 'LIMIT_EXCEEDED', details: { limit: 'maxItems', value: 6 } });
      expect(comparable(await outcomeOf(body(split('\r')), options)), String(maxItems)).toEqual(want);
    }
  });

  it('is two line ends with a page number between, or with a second carriage return', async () => {
    const same = async (one: Inline[], other: Inline[]): Promise<void> =>
      expect(comparable(await outcomeOf(body(one), PLAIN))).toEqual(comparable(await outcomeOf(body(other), PLAIN)));
    await same(['Page\r', pageNumber(), '\nof'], ['Page\n', pageNumber(), '\nof']);
    await same(['Gate 3.\r', '\r\nPlease wait'], ['Gate 3.\n', '\nPlease wait']);
    await same(['Gate 3.\r\r\nPlease wait'], ['Gate 3.\n\nPlease wait']);
    await same(['Gate 3.\n\rPlease wait'], ['Gate 3.\n\nPlease wait']);
  });

  it('is one line end in a choices label, whose items stay on one line', async () => {
    const labelled = (inl: Inline[]): DocumentNode => documentOf([choices({ items: [{ label: inl }, { label: ['Other'] }, { label: ['\r', '\n'] }] })]);
    const want = comparable(await outcomeOf(labelled(['Gate 3\n', 'or 4']), PLAIN));
    expect(comparable(await outcomeOf(labelled(['Gate 3\r', '\nor 4']), PLAIN))).toEqual(want);
    expect(comparable(await outcomeOf(labelled(['Gate 3\r', 'or 4']), PLAIN))).toEqual(want);
  });
});

describe('the text checker and a line end of another kind than a newline', () => {
  it('refuses and accepts what render does, with the same details', async () => {
    const PARAGRAPHS: [Inline[], boolean][] = [
      [['Gate 3.\nPlease wait'], true],
      [['Gate 3.\n', '\u05e9\u05dc\u05d5\u05dd\n', bold('\nB')], true],
      [['\n'], true],
      [['Gate\n\u{1f600}'], false],
      [['\u05d0\n\u202eabc'], false],
      [['\u05e9\u05dc\n', '\u05d5', text('\u05dd', { size: 14 })], false],
    ];
    const options = { fonts: [...allFonts, { ...single(HEBREW, loadFont('NotoSansHebrew-Bold.ttf')), weight: 700 as const }], fallbackFonts: FALLBACKS };
    const checker = await createTextChecker(options);
    for (const [inl, accepted] of PARAGRAPHS) {
      for (const end of ['\n', ...Object.values(KINDS)]) {
        const document = body(withEnd(inl, end));
        const label = JSON.stringify(withEnd(inl, end));
        const rendered = await outcomeOf(document, options);
        let checked: unknown = 'accepted';
        try {
          checker.check(document.content[0] as Extract<Block, { type: 'paragraph' }>, { style: document.style, lang: 'en' });
        } catch (error) {
          const { code, details } = error as RenderError;
          const { path, ...rest } = details;
          checked = { code, path: typeof path, rest };
        }
        if ('hash' in rendered) expect(checked, label).toBe('accepted');
        else {
          const { path, ...rest } = rendered.details as Record<string, unknown>;
          expect(checked, label).toEqual({ code: rendered.code, path: typeof path, rest });
        }
        expect(checked === 'accepted', label).toBe(accepted);
      }
    }
  }, 60_000);
});
