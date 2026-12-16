// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The text of paragraphs and headings as it is read through the tag tree: a space where a line broke at a
// space, and a break hyphen that reads as a soft hyphen.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { heading, pageCount, pageNumber, paragraph, render, table, text } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { breakLines } from '../src/text/lines.ts';
import { renderer } from '../src/version.ts';
import type { Line, Run } from '../src/text/lines.ts';
import { checkPdf, rasterize } from './support/checks.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash, unnamedText } from './support/pinned.ts';
import { structureText } from './support/struct.ts';

const { fonts } = basicFixture();
const book = new FontBook(fonts);
const regular = book.face('Inter', 400, false);

const run = (value: string, extra: Partial<Run> = {}): Run => ({
  text: value, face: regular, size: 10, color: '#000000', features: [], lang: 'de', ...extra,
});
const lay = (runs: Run[], maxWidth: number, hyphenate = false): Line[] =>
  breakLines(runs, maxWidth, { align: 'left', lineHeight: { em: 1.2 }, hyphenate, book, fallback: { face: regular, size: 10 } });
const width = (value: string): number => book.measure(regular, value, 10);
const ends = (lines: Line[]): (string | undefined)[] => lines.map((line) => line.end);
const textOf = (line: Line): string => line.runs.map((r) => r.text).join('');

const META = { title: 'Text im Strukturbaum', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' };
const documentOf = (content: DocumentNode['content'], bodyWidth = 150, extra: Partial<DocumentNode['page']> = {}): DocumentNode => ({
  meta: META,
  page: { width: bodyWidth + 100, height: 400, margins: { top: 50, right: 50, bottom: 50, left: 50 }, ...extra },
  style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
  content,
});

/** The texts of all paragraphs and headings read through the tag tree, or null without poppler. */
const read = async (document: DocumentNode): Promise<{ texts: string[]; spans: { glyphs: string; actual: string }[]; pdf: Uint8Array } | null> => {
  const { pdf } = await render(document, { fonts });
  const structure = await structureText(pdf);
  return structure && { texts: structure.blocks.map((block) => block.text), spans: structure.spans, pdf };
};

const BODY =
  'Die Betriebskostenabrechnung für das Abrechnungsjahr wird den Wohnungseigentümerinnen und ' +
  'Wohnungseigentümern rechtzeitig zugestellt; Nachzahlungen sind innerhalb von vierzehn Tagen zu überweisen.';

describe('how a line ends, from the line breaker', () => {
  it('marks a line broken at a space, and not the last line', () => {
    const lines = lay([run('eins zwei drei')], width('eins zwei') + 1);
    expect(lines.map(textOf)).toEqual(['eins zwei', 'drei']);
    expect(ends(lines)).toEqual(['space', undefined]);
  });

  it('marks a line that got a hyphen, from the patterns or from a typed soft hyphen', () => {
    const word = 'Betriebskostenabrechnung';
    const patterns = lay([run(word)], width(word) * 0.6, true);
    expect(textOf(patterns[0]!).endsWith('-')).toBe(true);
    expect(ends(patterns)[0]).toBe('hyphen');
    expect(ends(patterns)[patterns.length - 1]).toBeUndefined();
    const typed = lay([run('Donau­dampf­schiff')], width('Donaudampf-') + 1);
    expect(typed.map(textOf)).toEqual(['Donaudampf-', 'schiff']);
    expect(ends(typed)).toEqual(['hyphen', undefined]);
  });

  it('marks a line that a newline ends with more text after it as one broken at a space', () => {
    expect(ends(lay([run('eins\nzwei')], 500))).toEqual(['space', undefined]);
    expect(ends(lay([run('eins \nzwei')], 500))).toEqual(['space', undefined]);
    expect(ends(lay([run('eins\n\nzwei')], 500))).toEqual(['space', undefined, undefined]);
    expect(ends(lay([run('eins\n')], 500))).toEqual([undefined, undefined]);
  });

  it('marks nothing after a real hyphen, in a cut word or at the end of the text', () => {
    expect(ends(lay([run('eins zwei ')], 500))).toEqual([undefined]);
    const real = lay([run('Haus-Verwaltung')], width('Haus-') + 1);
    expect(textOf(real[0]!)).toBe('Haus-');
    expect(ends(real)[0]).toBeUndefined();
    const cut = lay([run('Xxxxxxxxxxxxxxxxxxxxxxxx')], 40);
    expect(cut.length).toBeGreaterThan(1);
    expect(ends(cut).every((end) => end === undefined)).toBe(true);
  });

  it('breaks a line next to a variation selector as next to nothing, and draws no selector', () => {
    // Inter has U+26A0. Before, after and around the space where the line breaks.
    const cases: [string, string][] = [
      ['Achtung\ufe0f \u26a0\ufe0e zwei', 'Achtung \u26a0 zwei'],
      ['Achtung \ufe0f\u26a0\ufe0f zwei', 'Achtung \u26a0 zwei'],
      ['Achtung\ufe0e\ufe0f \ufe0f\u26a0 zwei\ufe0f', 'Achtung \u26a0 zwei'],
    ];
    for (const [value, plain] of cases) {
      for (const at of [width('Achtung') + 1, width('Achtung \u26a0') + 1]) {
        const lines = lay([run(value)], at);
        const want = lay([run(plain)], at);
        expect(lines.map(textOf), JSON.stringify(value)).toEqual(want.map(textOf));
        expect(ends(lines), JSON.stringify(value)).toEqual(ends(want));
        expect(lines.map((line) => line.width)).toEqual(want.map((line) => line.width));
        expect(lines.map(textOf).join('')).not.toMatch(/[\ufe0e\ufe0f]/);
      }
    }
  });

  it('marks one space for several, and keeps every text and width as it was', () => {
    const lines = lay([run('eins   zwei')], width('zwei') + 1);
    expect(lines.map(textOf)).toEqual(['eins', 'zwei']);
    expect(ends(lines)).toEqual(['space', undefined]);
    expect(lines[0]!.width).toBe(width('eins'));
  });
});

describe('text read through the tag tree', () => {
  it('reads a hyphenated paragraph as its source text, with soft hyphens where lines were hyphenated', async ({ skip }) => {
    const result = await read(documentOf([heading(1, ['Abrechnung der Betriebskosten und Heizkosten']), paragraph([BODY], { hyphenate: true })]));
    if (!result) skip('poppler is not installed');
    const [title, body] = result!.texts;
    expect(title).toBe('Abrechnung der Betriebskosten und Heizkosten');
    expect(body!.replaceAll('­', '')).toBe(BODY);
    expect(body).toContain('­');
    expect(result!.spans.length).toBeGreaterThan(0);
    for (const span of result!.spans) expect(span.glyphs).toBe(`${span.actual.slice(0, -1)}-`);
    await checkPdf(result!.pdf);
  }, 60_000);

  it('reads runs in several styles, real hyphens and typed soft hyphens', async ({ skip }) => {
    const result = await read(documentOf([
      paragraph(['Ohne Trennung: ', text('fett gesetzt', { weight: 700 }), ' und weiter mit normalem Text bis in die nächste Zeile hinein.']),
      paragraph(['Echter Bindestrich: Hausverwaltungs-Software Hausverwaltungs-Software Hausverwaltungs-Software.']),
      paragraph(['Weiche Trennung: Donau­dampf­schiff­fahrts­gesellschaft Donau­dampf­schiff­fahrts­gesellschaft.']),
    ]));
    if (!result) skip('poppler is not installed');
    expect(result!.texts[0]).toBe('Ohne Trennung: fett gesetzt und weiter mit normalem Text bis in die nächste Zeile hinein.');
    expect(result!.texts[1]).toBe('Echter Bindestrich: Hausverwaltungs-Software Hausverwaltungs-Software Hausverwaltungs-Software.');
    expect(result!.texts[2]!.replaceAll('­', '')).toBe('Weiche Trennung: Donaudampfschifffahrtsgesellschaft Donaudampfschifffahrtsgesellschaft.');
  });

  it('reads lines broken next to a variation selector as the source text without the selectors', async ({ skip }) => {
    const source = 'Achtung\ufe0f \u26a0\ufe0f Rauchmelder geprüft \u26a0\ufe0e\ufe0f Fenster \ufe0f\u26a0 offen\ufe0e Donau\u00addampf\ufe0f\u00adschiff';
    const plain = source.replace(/[\ufe0e\ufe0f]/g, '');
    for (const bodyWidth of [40, 55, 70, 90]) {
      const result = await read(documentOf([paragraph([source], { hyphenate: true })], bodyWidth));
      if (!result) skip('poppler is not installed');
      const expected = await read(documentOf([paragraph([plain], { hyphenate: true })], bodyWidth));
      expect(result!.texts, `width ${bodyWidth}`).toEqual(expected!.texts);
      expect(result!.texts[0]!.replaceAll('\u00ad', '')).toBe(plain.replaceAll('\u00ad', ''));
    }
  }, 60_000);

  it('reads a space at a hard line break', async ({ skip }) => {
    const result = await read(documentOf([paragraph(['Zeile eins\nZeile zwei'])]));
    if (!result) skip('poppler is not installed');
    expect(result!.texts).toEqual(['Zeile eins Zeile zwei']);
  });

  it('reads a paragraph that runs over a page break and one in a table cell', async ({ skip }) => {
    const long = Array.from({ length: 12 }, () => BODY).join(' ');
    const result = await read(documentOf([
      paragraph([long], { hyphenate: true }),
      table({ columns: [{ width: 60 }, { fr: 1 }], rows: [[paragraph(['Hinweis']), paragraph([BODY], { hyphenate: true })]] }),
    ]));
    if (!result) skip('poppler is not installed');
    const texts = result!.texts.map((value) => value.replaceAll('­', ''));
    expect(texts).toEqual([long, 'Hinweis', BODY]);
    for (const span of result!.spans) expect(span.glyphs).toBe(`${span.actual.slice(0, -1)}-`);
    await checkPdf(result!.pdf);
  }, 60_000);

  it('draws the same page for lines broken at a space as for the same lines ended by hand, left to right and right to left', async ({ skip }) => {
    const withMono = [...fonts, { family: 'DejaVu Sans Mono', weight: 400 as const, style: 'normal' as const, data: loadFont('DejaVuSansMono.ttf') }];
    const arabic = ['\u0628\u0627\u0628 \u0628\u064A\u062A', '\u0643\u062A\u0627\u0628 \u0628\u0627\u0628', '\u0628\u064A\u062A'];
    const german = ['Die Abrechnung der', 'Betriebskosten und', 'Heizkosten liegt bei'];
    // Arabic is laid out from right to left by the shaper.
    const samples: [string, string[], object, number?][] = [
      ['Inter', german, {}],
      ['Inter', german, { align: 'right' }],
      ['DejaVu Sans Mono', arabic, {}, 60],
      ['DejaVu Sans Mono', arabic, { align: 'center' }, 60],
    ];
    for (const [font, lines, style, bodyWidth = 110] of samples) {
      const page = async (value: string): Promise<{ png: Uint8Array | null; pdf: Uint8Array }> => {
        const document = documentOf([paragraph([value], style)], bodyWidth);
        const { pdf } = await render({ ...document, style: { ...document.style, font } }, { fonts: withMono });
        return { png: await rasterize(pdf, 200), pdf };
      };
      const broken = await page(lines.join(' '));
      const byHand = await page(lines.join('\n'));
      if (!broken.png || !byHand.png) skip('poppler is not installed');
      // Broken or ended by hand, the text read through the tag tree has a space for every line break. (The
      // order of right-to-left characters in a run is the reader's, so spaces are counted.)
      const spaces = async (pdf: Uint8Array): Promise<number> => (await structureText(pdf))!.blocks[0]!.text.split(' ').length - 1;
      const inLines = lines.join('').split(' ').length - 1;
      expect(await spaces(broken.pdf), font).toBe(inLines + lines.length - 1);
      expect(await spaces(byHand.pdf), font).toBe(inLines + lines.length - 1);
      expect(Buffer.from(broken.png!).equals(Buffer.from(byHand.png!)), `${font} ${JSON.stringify(style)}`).toBe(true);
    }
  }, 60_000);

  it('reads a hyphen after a page number as a soft hyphen, and adds no Span in a footer', async ({ skip }) => {
    const footer = { content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount(), ' der Betriebskostenabrechnung'], { align: 'right', hyphenate: true })] };
    const document = documentOf([paragraph([BODY])], 60, { footer, height: 600, margins: { top: 50, right: 50, bottom: 150, left: 50 } });
    const { pdf } = await render(document, { fonts });
    const structure = await structureText(pdf);
    if (!structure) skip('poppler is not installed');
    // The footer is an artifact: it adds no Span, and the body has no hyphenation.
    expect(structure!.spans).toEqual([]);
    expect(structure!.blocks.map((block) => block.text)).toEqual([BODY]);
    const inBody = await read(documentOf([paragraph(['Seite ', pageNumber(), '­zahl von ', pageCount(), '­zahl und weiter'])], 38));
    expect(inBody!.texts[0]!.replaceAll('­', '')).toBe('Seite 1zahl von 1zahl und weiter');
    expect(inBody!.spans.map((span) => span.glyphs)).toEqual(['1-', '1-']);
    for (const span of inBody!.spans) expect(span.glyphs).toBe(`${span.actual.slice(0, -1)}-`);
  });

  it('gives the same bytes as version 0.2.0 for text without a line break', async () => {
    const { pdf } = await render(documentOf([heading(1, ['Kurz']), paragraph(['Eine Zeile.']), paragraph(['Noch eine.']), paragraph(['Ende'])]), { fonts });
    // A file names the version that wrote it, and its identifier follows from that. Without the two, the
    // bytes are those version 0.2.0 wrote for this document.
    const bytes = Buffer.from(pdf).toString('latin1');
    expect(bytes.split(renderer)).toHaveLength(5);
    expect(unnamedText(pdf)).toContain('/ID []');
    expect(pinnedHash(pdf)).toBe('ac99dc9cfe1b081e8aa10273d47f27a84d69408b4bc9ea4a06767d1ed15128f8');
  });
});
