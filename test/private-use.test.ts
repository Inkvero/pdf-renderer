// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Private-use characters (U+E000 to U+F8FF, U+F0000 to U+FFFFD, U+100000 to U+10FFFD) in a text that is drawn
// are refused with MISSING_GLYPH and `reason: 'private use'`, whatever the fonts map: a PDF/A file that draws
// one without a replacement text fails validation. Checked on every text path, with fallback fonts and
// hyphenation on and off, for every private-use code point the Inter faces map, at the edges of the ranges,
// against a long text, and for the order of errors; the title, the author and alt texts keep them.

import * as fontkit from 'fontkit';
import type { Font } from 'fontkit';
import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { checkbox, choices, heading, pageNumber, paragraph, placed, qr, render, RenderError, table, text } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, Inline } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { paginate } from '../src/layout/paginate.ts';
import { validateDocument } from '../src/validate.ts';
import { loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

const FACES: [FontInput['weight'], FontInput['style'], string][] = [
  [400, 'normal', 'Inter-Regular.ttf'],
  [400, 'italic', 'Inter-Italic.ttf'],
  [600, 'normal', 'Inter-SemiBold.ttf'],
  [700, 'normal', 'Inter-Bold.ttf'],
  [700, 'italic', 'Inter-BoldItalic.ttf'],
];
const inter: FontInput[] = FACES.map(([weight, style, file]) => ({ family: 'Inter', weight, style, data: loadFont(file) }));
const MONO = 'DejaVu Sans Mono';
const fonts: FontInput[] = [...inter, { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') }];

/** The three ranges, as the Unicode standard names them. */
const RANGES: [number, number][] = [
  [0xe000, 0xf8ff],
  [0xf0000, 0xffffd],
  [0x100000, 0x10fffd],
];
const isPrivateUse = (codePoint: number): boolean => RANGES.some(([from, to]) => codePoint >= from && codePoint <= to);
/** The private-use code points a font file in `test/fonts` maps (its cmap, as fontkit reads it). */
const mappedPrivateUse = (file: string): number[] =>
  (fontkit.create(Buffer.from(loadFont(file))) as Font & { characterSet: number[] }).characterSet.filter(isPrivateUse);
const name = (codePoint: number): string => `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;

/** A RenderError as code and details, or `rendered` with the pinned hash of the bytes. */
type Outcome = Record<string, unknown>;
const caught = (error: unknown): Outcome => {
  if (!(error instanceof RenderError)) throw error;
  return { code: error.code, ...error.details };
};
const refused = (codePoint: number, font: string): Outcome => ({ code: 'MISSING_GLYPH', char: name(codePoint), font, reason: 'private use' });
const missing = (codePoint: number, font: string): Outcome => ({ code: 'MISSING_GLYPH', char: name(codePoint), font });

const renderOutcome = async (document: DocumentNode, fallback: boolean): Promise<Outcome> => {
  try {
    const result = await render(document, { fonts, ...(fallback ? { fallbackFonts: [MONO] } : {}) });
    return { rendered: pinnedHash(result.pdf) };
  } catch (error) {
    return caught(error);
  }
};

/** One font book for each fallback setting, used for every layout: what it remembers changes no result. */
const books = { with: new FontBook(fonts, { fallbackFonts: [MONO] }), without: new FontBook(fonts) };
/** The outcome of laying a document out, as `render` lays it out, without writing it. */
const layoutOutcome = (document: DocumentNode, fallback: boolean): Outcome => {
  try {
    const doc = validateDocument(document);
    paginate(doc, createLayoutContext(doc, fallback ? books.with : books.without), { maxPages: 50 });
    return { rendered: true };
  } catch (error) {
    return caught(error);
  }
};

/** The places a text is drawn: each puts the inlines where it names, in a small document. */
const PATHS: Record<string, (inlines: Inline[]) => { content: Block[]; header?: Block[]; footer?: Block[] }> = {
  paragraph: (inlines) => ({ content: [paragraph(inlines)] }),
  heading: (inlines) => ({ content: [heading(2, inlines)] }),
  'table cell': (inlines) => ({ content: [table({ columns: [{ auto: true }, { fr: 1 }], rows: [[paragraph(['Nr.']), paragraph(inlines)]] })] }),
  'checkbox label': (inlines) => ({ content: [checkbox({ label: inlines })] }),
  'choices label': (inlines) => ({ content: [choices({ items: [{ label: ['Ja'] }, { label: inlines, checked: true }] })] }),
  header: (inlines) => ({ content: [paragraph(['Text'])], header: [paragraph(inlines, { size: 7 })] }),
  footer: (inlines) => ({ content: [paragraph(['Text'])], footer: [paragraph(inlines, { size: 7 })] }),
  'placed block': (inlines) => ({ content: [placed({ x: 30, y: 30, width: 110, height: 400, content: [paragraph(inlines)] }), paragraph(['Text'])] }),
};
/** The face of plain text on each path: a heading of level 2 is semibold. */
const plainFace = (path: string): string => (path === 'heading' ? 'Inter-600-normal' : 'Inter-400-normal');

const documentOf = (path: string, inlines: Inline[], hyphenate: boolean): DocumentNode => {
  const { content, header, footer } = PATHS[path]!(inlines);
  return {
    meta: { title: 'Private Zeichen', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
    page: {
      width: 200,
      height: 600,
      margins: { top: 60, right: 20, bottom: 60, left: 20 },
      ...(header ? { header: { content: header } } : {}),
      ...(footer ? { footer: { content: footer } } : {}),
    },
    style: { font: 'Inter', size: 9, hyphenate },
    content,
  };
};

/**
 * Forty short texts, `|` between runs: the first run plain, then bold, then italic, in turn. `☐` is a box
 * only the fallback font has; without fallback fonts it becomes `✓`, which Inter has. `#` is a page number.
 */
const TEXTS = [
  'Abrechnung',
  'Betriebskostenabrechnung für das Jahr',
  'Wohnungseigentümerinnen|und|Mieter',
  'Zählerstand: 1234 kWh',
  'Hausverwaltungs-Software',
  'Über­gabe­protokoll der Wohnung',
  'a b',
  'x',
  'Straße Nr. 12',
  'Zeile eins\nZeile zwei',
  '☐ erledigt ☐ offen',
  'Mängel☐beseitigung',
  'Kira sözleşmesi ve işletme giderleri',
  'İstanbul|ığdır',
  'Obračun troškova za održavanje',
  'čišćenje|đak|što',
  'The statement of service charges',
  'well-known|responsibility',
  'été',
  'Seite #',
  'Seite # von 3|Anlage',
  'Mängel​beseitigung',
  'Nach‍zahlung',
  '   eingerückt',
  'am Ende   ',
  '→ Hinweis ✓',
  'Betrag: 1.234,56 €',
  '„Zitat“ – Ende',
  'A|B|C',
  'Übergabeprotokoll|Übergabeprotokoll',
  'Nachzahlungen sind zu überweisen',
  'acknowledgement|representative,',
  'Mängelbeseitigung;',
  '(siehe Anlage 2)',
  'E-Mail: info@example.com',
  'Ä Ö Ü ä ö ü ß',
  '☐☐☐',
  'odgovornosti vlasnika stanova',
  'değerlendirilmiştir',
  'Ende.',
];

/** The runs of a text: style, plain text and the face it is drawn in on a path. */
const runsOf = (source: string, path: string, fallback: boolean): { value: string; style: number; face: string }[] =>
  source.split('|').map((part, index) => {
    const value = fallback ? part : part.replaceAll('☐', '✓');
    const style = index % 3;
    const face = style === 0 ? plainFace(path) : style === 1 ? 'Inter-700-normal' : 'Inter-400-italic';
    return { value, style, face };
  });
/** Inlines of runs; `#` in plain text becomes a page number. */
const inlinesOf = (runs: { value: string; style: number }[]): Inline[] =>
  runs.flatMap(({ value, style }): Inline[] => {
    const wrap = (v: string): Inline => (style === 0 ? v : style === 1 ? text(v, { weight: 700 }) : text(v, { weight: 400, italic: true }));
    return value.split('#').flatMap((piece, index): Inline[] => [...(index > 0 ? [pageNumber()] : []), ...(piece === '' ? [] : [wrap(piece)])]);
  });

/** Private-use characters to insert, from all three ranges, Inter's glyphs among them. */
const INSERTED = [0xe088, 0xe000, 0xf8ff, 0xf0000, 0xffffd, 0x100000, 0x10fffd, 0xe8e8, 0xf6c3, 0xf020, 0xf4321, 0x10abcd];

describe('private-use characters on every text path', () => {
  for (const path of Object.keys(PATHS)) {
    it(`refuses one at every place of 40 texts in a ${path}, fallback fonts and hyphenation on and off`, { timeout: 300_000 }, () => {
      let cases = 0;
      for (const fallback of [false, true]) {
        for (const hyphenate of [false, true]) {
          TEXTS.forEach((source, t) => {
            const runs = runsOf(source, path, fallback);
            // A place is a run and a code point boundary in it.
            runs.forEach((run, r) => {
              const points = [...run.value];
              for (let at = 0; at <= points.length; at += 1) {
                const codePoint = INSERTED[(cases + t) % INSERTED.length]!;
                // A second private-use character later in the text: the first one is named.
                const later = INSERTED[(cases + t + 1) % INSERTED.length]!;
                const changed = runs.map((other, index) => {
                  if (index !== r) return other;
                  const value = [...points.slice(0, at), String.fromCodePoint(codePoint), ...points.slice(at)].join('');
                  return { ...other, value };
                });
                const last = changed[changed.length - 1]!;
                changed[changed.length - 1] = { ...last, value: last.value + String.fromCodePoint(later) };
                const document = documentOf(path, inlinesOf(changed), hyphenate);
                const where = `${path} ${JSON.stringify(source)} run ${r} at ${at} fallback ${fallback} hyphenate ${hyphenate}`;
                expect(layoutOutcome(document, fallback), where).toEqual(refused(codePoint, run.face));
                cases += 1;
              }
            });
          });
        }
      }
      // Every text, at every place, in four settings.
      expect(cases).toBeGreaterThan(4 * 700);
    });
  }

  it('renders each of the 40 texts on every path without them, in every setting', { timeout: 300_000 }, () => {
    for (const path of Object.keys(PATHS)) {
      for (const fallback of [false, true]) {
        for (const hyphenate of [false, true]) {
          for (const source of TEXTS) {
            const document = documentOf(path, inlinesOf(runsOf(source, path, fallback)), hyphenate);
            expect(layoutOutcome(document, fallback), `${path} ${source} ${fallback} ${hyphenate}`).toEqual({ rendered: true });
          }
        }
      }
    }
  });

  it('refuses them through render on every path, fallback fonts and hyphenation on and off', { timeout: 120_000 }, async () => {
    for (const path of Object.keys(PATHS)) {
      for (const fallback of [false, true]) {
        for (const hyphenate of [false, true]) {
          for (const codePoint of [0xe088, 0xf8ff, 0xf0000, 0x10fffd]) {
            const value = `Wohnungs${String.fromCodePoint(codePoint)}eigentümerinnen und Mieter`;
            const document = documentOf(path, [value], hyphenate);
            expect(await renderOutcome(document, fallback), `${path} ${fallback} ${hyphenate}`).toEqual(refused(codePoint, plainFace(path)));
          }
        }
      }
    }
  });

  it('refuses one in a paragraph that stops for its height, as a missing glyph is', async () => {
    // Far more lines than 2 pages hold: the paragraph stops at the bound and reports the character first.
    const long = Array.from({ length: 400 }, () => 'Betriebskostenabrechnung für das Jahr').join(' ');
    const document = documentOf('paragraph', [long, `Ende `], false);
    const options = { fonts, limits: { maxPages: 2 } };
    await expect(render(document, options)).rejects.toMatchObject({ code: 'MISSING_GLYPH', details: { char: 'U+E088', reason: 'private use' } });
    await expect(render(document, { ...options, fallbackFonts: [MONO] })).rejects.toMatchObject({ details: { char: 'U+E088', reason: 'private use' } });
  });
});

describe('the private-use characters the fonts map', () => {
  it('refuses every private-use code point an Inter face maps, one by one, with fallback fonts on and off', { timeout: 300_000 }, () => {
    const counts: Record<string, number> = {};
    for (const [weight, style, file] of FACES) {
      const mapped = mappedPrivateUse(file);
      const key = `Inter-${weight}-${style}`;
      counts[key] = mapped.length;
      for (const codePoint of mapped) {
        const document = documentOf('paragraph', [text(`a${String.fromCodePoint(codePoint)}b`, { weight, italic: style === 'italic' })], false);
        const fallback = codePoint % 2 === 0;
        expect(layoutOutcome(document, fallback), `${key} ${name(codePoint)}`).toEqual(refused(codePoint, key));
      }
    }
    // As measured on 0.5.0: 745 in the upright faces, 709 in the italic ones.
    expect(counts).toEqual({ 'Inter-400-normal': 745, 'Inter-400-italic': 709, 'Inter-600-normal': 745, 'Inter-700-normal': 745, 'Inter-700-italic': 709 });
  });

  it('refuses the one the fallback font maps, where it is the font of the text', async () => {
    expect(mappedPrivateUse('DejaVuSansMono.ttf')).toEqual([0xf6c5]);
    const document = { ...documentOf('paragraph', ['ab'], false), style: { font: MONO, size: 9 } };
    expect(await renderOutcome(document, false)).toEqual(refused(0xf6c5, 'DejaVu Sans Mono-400-normal'));
  });
});

describe('the edges of the ranges', () => {
  const outcomeOf = (codePoint: number, fallback: boolean): Promise<Outcome> =>
    renderOutcome(documentOf('paragraph', [`a${String.fromCodePoint(codePoint)}b`], false), fallback);

  it('refuses the first and the last code point of each range', async () => {
    for (const codePoint of [0xe000, 0xf8ff, 0xf0000, 0xffffd, 0x100000, 0x10fffd]) {
      for (const fallback of [false, true]) expect(await outcomeOf(codePoint, fallback), name(codePoint)).toEqual(refused(codePoint, 'Inter-400-normal'));
    }
  });

  it('treats the code points next to them as 0.5.0 did: no font here has them', async () => {
    // U+DFFF is a lone surrogate, the code unit before U+E000; U+F900 is the first CJK compatibility
    // ideograph; U+EFFFF ends plane 14; U+FFFFE and U+FFFFF are the noncharacters that end plane 15.
    for (const codePoint of [0xdfff, 0xf900, 0xeffff, 0xffffe, 0xfffff]) {
      for (const fallback of [false, true]) expect(await outcomeOf(codePoint, fallback), name(codePoint)).toEqual(missing(codePoint, 'Inter-400-normal'));
    }
  });
});

describe('strings that are not text', () => {
  it('keeps a private-use character in the title, the author and an alt text (pinned from 0.5.0)', async () => {
    const document: DocumentNode = {
      meta: { title: 'Prüfliste ', author: 'Hausverwaltung ', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 300, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: { font: 'Inter', size: 10 },
      content: [qr({ payload: 'https://example.com', size: 60, alt: 'Code ' })],
    };
    // The bytes 0.5.0 wrote, without the version that wrote them.
    expect(await renderOutcome(document, false)).toEqual({ rendered: 'dcac95712a3f74633d8968619d68d574510d3e44912f0741524da01f6ab1647a' });
  });
});

describe('the cost of a long text', () => {
  /** The fastest of three renders of a paragraph of 10,000 of the character, and its outcome. */
  const fastest = async (ch: string): Promise<{ ms: number; outcome: Outcome }> => {
    let ms = Infinity;
    let outcome: Outcome = {};
    for (let i = 0; i < 3; i += 1) {
      const started = performance.now();
      outcome = await renderOutcome(documentOf('paragraph', [ch.repeat(10_000)], false), false);
      ms = Math.min(ms, performance.now() - started);
    }
    return { ms, outcome };
  };

  it('refuses 10,000 private-use characters about as fast as 10,000 of a character no font has', { timeout: 120_000 }, async () => {
    const unmapped = await fastest('͸');
    expect(unmapped.outcome).toEqual(missing(0x378, 'Inter-400-normal'));
    for (const ch of ['', '', '\u{10fffd}']) {
      const privateUse = await fastest(ch);
      expect(privateUse.outcome).toEqual(refused(ch.codePointAt(0)!, 'Inter-400-normal'));
      // Both take one pass of layout and stop at the first character: 30 to 60 ms each when this was written.
      // The bound is loose on purpose, so that a loaded machine does not fail it.
      expect(privateUse.ms, `${name(ch.codePointAt(0)!)} ${privateUse.ms} ms against ${unmapped.ms} ms`).toBeLessThan(2 * unmapped.ms + 250);
    }
  });
});

describe('which error a text gets', () => {
  const outcomeOf = (inlines: Inline[], fallback: boolean): Promise<Outcome> => renderOutcome(documentOf('paragraph', inlines, false), fallback);

  it('names the first of a private-use character and a missing one, in text order, without fallback fonts', async () => {
    expect(await outcomeOf(['a͸b'], false)).toEqual(missing(0x378, 'Inter-400-normal'));
    expect(await outcomeOf(['ab͸'], false)).toEqual(refused(0xe088, 'Inter-400-normal'));
    expect(await outcomeOf(['ab͸'], false)).toEqual(refused(0xf8ff, 'Inter-400-normal'));
    expect(await outcomeOf(['a͸b'], false)).toEqual(missing(0x378, 'Inter-400-normal'));
    expect(await outcomeOf(['x中', text('', { weight: 700 })], false)).toEqual(missing(0x4e2d, 'Inter-400-normal'));
    expect(await outcomeOf([text('', { weight: 700 }), 'x中'], false)).toEqual(refused(0xe088, 'Inter-700-normal'));
    expect(await outcomeOf(['\u{1f600} und \u{f0000}'], false)).toEqual(missing(0x1f600, 'Inter-400-normal'));
    // Across blocks: the first block is laid out first.
    const twoBlocks = { ...documentOf('paragraph', ['a͸'], false), content: [paragraph(['a͸']), paragraph(['b'])] };
    expect(await renderOutcome(twoBlocks, false)).toEqual(missing(0x378, 'Inter-400-normal'));
    const reversed = { ...twoBlocks, content: [paragraph(['b']), paragraph(['a͸'])] };
    expect(await renderOutcome(reversed, false)).toEqual(refused(0xe088, 'Inter-400-normal'));
  });

  it('with fallback fonts, names it as any character a fallback font may not supply', async () => {
    // A text that holds a character a fallback font may not supply is not cut for fallback fonts, and
    // the first such character the font of the text lacks is named: U+4E2D before U+E088, U+E088 before
    // U+4E2D, and the private-use character before a box or an emoji earlier in the text, as U+4E2D is.
    expect(await outcomeOf(['a中b'], true)).toEqual(missing(0x4e2d, 'Inter-400-normal'));
    expect(await outcomeOf(['ab中'], true)).toEqual(refused(0xe088, 'Inter-400-normal'));
    expect(await outcomeOf(['☐ '], true)).toEqual(refused(0xe088, 'Inter-400-normal'));
    expect(await outcomeOf(['\u{1f600} '], true)).toEqual(refused(0xe088, 'Inter-400-normal'));
    // The box in a text of its own is still drawn from the fallback font, so only the private-use one is named.
    expect(await outcomeOf(['☐ ', text('', { weight: 700 })], true)).toEqual(refused(0xe088, 'Inter-700-normal'));
  });

  it('gives a text without private-use characters the error it got on 0.5.0', async () => {
    // Pinned from 0.5.0.
    const cases: [Inline[], boolean, Outcome][] = [
      [['a͸b中'], false, missing(0x378, 'Inter-400-normal')],
      [['a͸b中'], true, missing(0x378, 'Inter-400-normal')],
      [['☐ 中'], true, missing(0x4e2d, 'Inter-400-normal')],
      [['\u{1f600} 中'], true, missing(0x4e2d, 'Inter-400-normal')],
      [['☐ \u{1f600}'], false, missing(0x2610, 'Inter-400-normal')],
      [['☐ \u{1f600}'], true, missing(0x1f600, 'Inter-400-normal')],
      [['豈\udfff'], false, missing(0xf900, 'Inter-400-normal')],
      [['\u{ffffe}\u{effff}'], true, missing(0xffffe, 'Inter-400-normal')],
      [['x', text('א', { weight: 700 })], true, missing(0x5d0, 'Inter-700-normal')],
    ];
    for (const [inlines, fallback, want] of cases) expect(await outcomeOf(inlines, fallback), JSON.stringify(inlines)).toEqual(want);
  });
});
