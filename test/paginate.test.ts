// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import {
  grid,
  group,
  heading,
  pageBreak,
  pageCount,
  pageNumber,
  paragraph,
  placed,
  render,
  section,
  spacer,
  table,
} from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf, withPdfFile } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page whose body holds exactly 11 lines of 14 pt (160 pt). */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };

const documentOf = (content: Block[], page: Partial<PageSetup> = {}, style: object = STYLE): DocumentNode => ({
  meta: { title: 'Pagination', author: 'Example Author', lang: 'de', creationDate: '2026-11-30' },
  page: { ...SMALL, ...page },
  style: style as DocumentNode['style'],
  content,
});

const lay = (content: Block[], page: Partial<PageSetup> = {}, style: object = STYLE): LaidOut => {
  const doc = validateDocument(documentOf(content, page, style));
  return paginate(doc, createLayoutContext(doc, book));
};

const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
/** The text of each line of a page, top to bottom, runs joined. */
const linesOf = (page: Page): string[] => {
  const lines: { baseline: number; text: string }[] = [];
  for (const item of textsOf(page)) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.baseline - item.baseline) < 0.01) last.text += item.text;
    else lines.push({ baseline: item.baseline, text: item.text });
  }
  return lines.map((l) => l.text);
};
const fillers = (n: number, prefix = 'Zeile'): Block[] =>
  Array.from({ length: n }, (_, i) => paragraph([`${prefix} ${i + 1}`]));
const lines = (name: string, n: number): Block =>
  paragraph([Array.from({ length: n }, (_, i) => `${name} ${i + 1}`).join('\n')]);

const layoutError = (fn: () => unknown): RenderError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** `pdfinfo -struct` output, or null when poppler is not installed outside CI. */
const structOf = (pdf: Uint8Array): Promise<string | null> =>
  withPdfFile(pdf, (_dir, file) =>
    new Promise((resolve, reject) => {
      execFile('pdfinfo', ['-struct', file], { encoding: 'utf8' }, (error, stdout) => {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT' && !process.env.CI) resolve(null);
        else if (error) reject(error);
        else resolve(stdout);
      });
    }),
  );

describe('paginate, flow', () => {
  it('spreads 120 short paragraphs over several pages, every item inside the body', () => {
    const { document } = basicFixture();
    const doc = document as Record<string, any>;
    doc.content = Array.from({ length: 120 }, (_, i) => paragraph([`Absatz ${i + 1} mit etwas Text.`]));
    const valid = validateDocument(doc);
    const laidOut = paginate(valid, createLayoutContext(valid, book));
    expect(laidOut.pages.length).toBeGreaterThan(1);
    const { height, margins } = valid.page;
    for (const page of laidOut.pages) {
      expect(page.width).toBe(valid.page.width);
      expect(page.height).toBe(height);
      const texts = textsOf(page);
      expect(texts.length).toBeGreaterThan(0);
      const lowest = Math.max(...texts.map((t) => t.baseline + t.face.descent(t.size)));
      const highest = Math.min(...texts.map((t) => t.baseline - t.face.ascent(t.size)));
      expect(lowest).toBeLessThan(height - margins.bottom);
      expect(highest).toBeGreaterThanOrEqual(margins.top);
    }
    const all = laidOut.pages.flatMap(linesOf);
    expect(all).toHaveLength(120);
    expect(all[119]).toBe('Absatz 120 mit etwas Text.');
  });

  it('puts 11 lines of 14 pt on a body of 160 pt, starting at the top margin', () => {
    const laidOut = lay(fillers(12));
    expect(laidOut.pages.map(linesOf)).toEqual([
      fillers(11).map((b) => (b as { content: string[] }).content[0]),
      ['Zeile 12'],
    ]);
    const first = textsOf(laidOut.pages[1]!)[0]!;
    const { ascent, descent } = { ascent: first.face.ascent(10), descent: first.face.descent(10) };
    expect(first.baseline).toBeCloseTo(20 + (14 - ascent - descent) / 2 + ascent, 9);
    expect(first.x).toBe(20);
  });

  it('keeps space after between blocks but never at the top of a page', () => {
    const laidOut = lay([...fillers(11), paragraph(['Nächste Seite'])], {}, { ...STYLE, spaceAfter: 2 });
    // 11 lines plus 10 gaps of 2 pt exceed 160 pt: only 10 fit on the first page.
    expect(linesOf(laidOut.pages[0]!)).toHaveLength(10);
    const second = textsOf(laidOut.pages[1]!);
    const firstOfPage1 = textsOf(laidOut.pages[0]!)[0]!;
    expect(second[0]!.baseline).toBeCloseTo(firstOfPage1.baseline, 9);
    expect(second[1]!.baseline - second[0]!.baseline).toBeCloseTo(16, 9);
  });

  it('moves the first line of a paragraph that would stand alone at the page bottom (orphan)', () => {
    const laidOut = lay([...fillers(10), lines('Absatz', 3)]);
    expect(linesOf(laidOut.pages[0]!)).toHaveLength(10);
    expect(linesOf(laidOut.pages[1]!)).toEqual(['Absatz 1', 'Absatz 2', 'Absatz 3']);
  });

  it('moves two lines when the last line would stand alone on the next page (widow)', () => {
    const laidOut = lay([...fillers(8), lines('Absatz', 4)]);
    expect(linesOf(laidOut.pages[0]!).slice(8)).toEqual(['Absatz 1', 'Absatz 2']);
    expect(linesOf(laidOut.pages[1]!)).toEqual(['Absatz 3', 'Absatz 4']);
  });

  it('breaks where the line fits when widows and orphans cannot be honoured', () => {
    // A body of 20 pt holds one line: a three-line paragraph takes three pages instead of failing.
    const laidOut = lay([lines('Absatz', 3)], { height: 60 });
    expect(laidOut.pages.map(linesOf)).toEqual([['Absatz 1'], ['Absatz 2'], ['Absatz 3']]);
  });

  it('moves a keepTogether group near the page end as a whole', () => {
    const laidOut = lay([...fillers(9), group(fillers(3, 'Gruppe'), { keepTogether: true })]);
    expect(linesOf(laidOut.pages[0]!)).toHaveLength(9);
    expect(linesOf(laidOut.pages[1]!)).toEqual(['Gruppe 1', 'Gruppe 2', 'Gruppe 3']);
  });

  it('treats a group without keeps as transparent', () => {
    const laidOut = lay([...fillers(9), group(fillers(3, 'Gruppe'))]);
    expect(linesOf(laidOut.pages[0]!).slice(9)).toEqual(['Gruppe 1', 'Gruppe 2']);
    expect(laidOut.tags.map((t) => t.type)).toEqual(['Document', ...Array(12).fill('P')]);
  });

  it('keeps a heading with the first two lines of the next paragraph', () => {
    const laidOut = lay([...fillers(9), heading(2, ['Überschrift']), lines('Absatz', 3)]);
    expect(linesOf(laidOut.pages[0]!)).toHaveLength(9);
    expect(linesOf(laidOut.pages[1]!)).toEqual(['Überschrift', 'Absatz 1', 'Absatz 2', 'Absatz 3']);
  });

  it('keeps a keepWithNext group with the first line of the next block', () => {
    const laidOut = lay([...fillers(10), group(fillers(1, 'Gruppe'), { keepWithNext: true }), lines('Absatz', 1), lines('Ende', 1)]);
    expect(linesOf(laidOut.pages[0]!)).toHaveLength(10);
    expect(linesOf(laidOut.pages[1]!)).toEqual(['Gruppe 1', 'Absatz 1', 'Ende 1']);
  });

  it('throws LAYOUT_IMPOSSIBLE with the path for a keepTogether group taller than a page', () => {
    const error = layoutError(() => lay([paragraph(['Vorher']), group(fillers(12), { keepTogether: true })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[1].content[0]' });
  });

  it('throws LAYOUT_IMPOSSIBLE when a heading cannot be kept with what follows on any page', () => {
    // A body of 20 pt holds one line: the heading and its next line never fit together.
    const error = layoutError(() => lay([heading(2, ['Titel'], { lineHeight: 14 }), paragraph(['Text'])], { height: 60 }));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[0]' });
  });

  it('throws LAYOUT_IMPOSSIBLE for a two-line heading kept with a keepTogether group taller than the rest of a page', () => {
    // 2 heading lines and 10 group lines need 12 lines; the body holds 11. The heading's own orphan mark must
    // not be given up to split a run held together by keeps.
    const error = layoutError(() =>
      lay([heading(2, ['Titel\nZweite Zeile'], { lineHeight: 14 }), group(fillers(10, 'Gruppe'), { keepTogether: true })]),
    );
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[0]' });
  });

  it('gives up only the paragraph’s own widow mark when the keep before it is honoured', () => {
    // A body of 42 pt holds three lines: the heading stays with the first lines, the last line goes alone.
    const laidOut = lay([heading(2, ['Titel'], { lineHeight: 14 }), lines('Absatz', 3)], { height: 82 });
    expect(laidOut.pages.map(linesOf)).toEqual([['Titel', 'Absatz 1', 'Absatz 2'], ['Absatz 3']]);
  });

  it('drops a spacer taller than the page body after content instead of failing', () => {
    expect(lay([paragraph(['Vorher']), spacer(500), paragraph(['Nachher'])]).pages.map(linesOf)).toEqual([['Vorher'], ['Nachher']]);
    expect(lay([paragraph(['Vorher']), spacer(500)]).pages.map(linesOf)).toEqual([['Vorher']]);
  });

  it('never fails on the height of a spacer that follows a heading', () => {
    const tall = heading(2, ['Titel'], { lineHeight: 14 });
    expect(lay([tall, spacer(500), paragraph(['Absatz'])]).pages.map(linesOf)).toEqual([['Titel', 'Absatz']]);
    expect(lay([tall, spacer(500)]).pages.map(linesOf)).toEqual([['Titel']]);
    // The heading still goes with the block after the spacer when that one is pushed to the next page.
    const laidOut = lay([...fillers(10), tall, spacer(500), paragraph(['Absatz']), paragraph(['Ende'])]);
    expect(laidOut.pages.map(linesOf)).toEqual([fillers(10).map((_, i) => `Zeile ${i + 1}`), ['Titel', 'Absatz', 'Ende']]);
  });

  it('keeps a spacer with keep at the top of a page, so the text stays clear of a placed block', () => {
    /** The top of the line box of the first line that reads `text`, from the top of the page. */
    const topOf = (laidOut: LaidOut, text: string): number => {
      for (const page of laidOut.pages) {
        const item = textsOf(page).find((i) => i.text === text);
        if (item) return item.baseline;
      }
      throw new Error(`no line ${text}`);
    };
    const window = placed({ x: 20, y: 20, width: 200, height: 80, content: [paragraph(['Adresse'])] });
    // An ordinary spacer at the top of a page is dropped: the text runs under the placed block.
    expect(topOf(lay([window, spacer(80), paragraph(['Text'])]), 'Text')).toBeLessThan(40);
    // A kept one is not: the text starts below it.
    const kept = lay([window, spacer(80, { keep: true }), paragraph(['Text'])]);
    expect(kept.pages).toHaveLength(1);
    expect(topOf(kept, 'Text')).toBeGreaterThan(100);
    expect(topOf(kept, 'Text')).toBeLessThan(114);
  });

  it('keeps a spacer with keep at the top of the page after a page break', () => {
    const laidOut = lay([paragraph(['Eins']), pageBreak(), spacer(50, { keep: true }), paragraph(['Zwei'])]);
    expect(laidOut.pages.map(linesOf)).toEqual([['Eins'], ['Zwei']]);
    const zwei = textsOf(laidOut.pages[1]!)[0]!;
    expect(zwei.baseline).toBeGreaterThan(70);
    expect(zwei.baseline).toBeLessThan(84);
    // Without keep the spacer is dropped there, as before.
    const dropped = lay([paragraph(['Eins']), pageBreak(), spacer(50), paragraph(['Zwei'])]);
    expect(textsOf(dropped.pages[1]!)[0]!.baseline).toBeLessThan(34);
  });

  it('keeps a heading with the block after a kept spacer, as one run', () => {
    const title = heading(1, ['Titel'], { size: 10 });
    // 8 lines, the heading, a kept spacer of 30 pt: the first line of the paragraph would end at 170 pt of 160.
    const moved = lay([...fillers(8), title, spacer(30, { keep: true }), lines('Absatz', 3)]);
    expect(moved.pages.map(linesOf)).toEqual([fillers(8).map((_, i) => `Zeile ${i + 1}`), ['Titel', 'Absatz 1', 'Absatz 2', 'Absatz 3']]);
    // Two kept spacers in between: the same.
    const two = lay([...fillers(8), title, spacer(15, { keep: true }), spacer(15, { keep: true }), lines('Absatz', 3)]);
    expect(two.pages.map(linesOf)).toEqual(moved.pages.map(linesOf));
    // When it all fits, nothing moves.
    expect(lay([...fillers(5), title, spacer(30, { keep: true }), lines('Absatz', 3)]).pages).toHaveLength(1);
    // A run that cannot fit on an empty page fails; the kept spacer is not given up.
    const error = layoutError(() => lay([title, spacer(150, { keep: true }), paragraph(['Absatz'])]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
  });

  it('leaves a heading in place when only kept spacers follow it', () => {
    const title = heading(1, ['Titel'], { size: 10 });
    // The spacer does not fit after the heading and nothing visible follows: it goes to a page of its own.
    const laidOut = lay([...fillers(9), title, spacer(40, { keep: true })]);
    expect(laidOut.pages.map(linesOf)).toEqual([[...fillers(9).map((_, i) => `Zeile ${i + 1}`), 'Titel'], []]);
    expect(lay([...fillers(9), title, spacer(10, { keep: true })]).pages).toHaveLength(1);
  });

  it('never drops a kept spacer, also not in a kept run or when it is taller than the page body', () => {
    const run = group([paragraph(['Eins']), spacer(150, { keep: true }), paragraph(['Zwei'])], { keepTogether: true });
    expect(layoutError(() => lay([run])).code).toBe('LAYOUT_IMPOSSIBLE');
    const tall = layoutError(() => lay([paragraph(['Vorher']), spacer(500, { keep: true })]));
    expect(tall.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(tall.details).toEqual({ path: 'content[1]' });
    // The same run with an ordinary spacer gives up the spacer and fits.
    expect(lay([group([paragraph(['Eins']), spacer(150), paragraph(['Zwei'])], { keepTogether: true })]).pages.map(linesOf)).toEqual([['Eins', 'Zwei']]);
  });

  it('drops the spacers of a kept run that is too tall only because of them', () => {
    const tall = heading(2, ['Titel'], { lineHeight: 14 });
    const together = [['Titel', 'Absatz']];
    expect(lay([tall, spacer(150), paragraph(['Absatz'])]).pages.map(linesOf)).toEqual(together);
    expect(lay([tall, spacer(159), paragraph(['Absatz'])]).pages.map(linesOf)).toEqual(together);
    expect(lay([tall, spacer(100), spacer(100), paragraph(['Absatz'])]).pages.map(linesOf)).toEqual(together);
    expect(lay([group([paragraph(['Eins']), spacer(150), paragraph(['Zwei'])], { keepTogether: true })]).pages.map(linesOf)).toEqual([['Eins', 'Zwei']]);
    // After other content the run moves to the next page first, and gives up its spacer there.
    const laidOut = lay([...fillers(5), tall, spacer(150), paragraph(['Absatz'])]);
    expect(laidOut.pages.map(linesOf)).toEqual([fillers(5).map((_, i) => `Zeile ${i + 1}`), ['Titel', 'Absatz']]);
  });

  it('keeps a spacer that fits on an empty page with its run, and still fails when the run is too tall without it', () => {
    const tall = heading(2, ['Titel'], { lineHeight: 14 });
    // The run fits on an empty page: it moves whole and keeps its spacer.
    const laidOut = lay([...fillers(5), tall, spacer(100), paragraph(['Absatz'])]);
    expect(laidOut.pages.map(linesOf)).toEqual([fillers(5).map((_, i) => `Zeile ${i + 1}`), ['Titel', 'Absatz']]);
    expect(laidOut.pages[1]!.items.find((i) => i.kind === 'text' && i.text === 'Absatz')).toMatchObject({ baseline: expect.closeTo(20 + 14 + 100 + 10.64, 0) });
    const error = layoutError(() => lay([group([lines('A', 6), spacer(50), lines('B', 6)], { keepTogether: true })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[0].content[0]');
  });

  it('starts a new page at a pageBreak, and never adds an empty page for one', () => {
    const laidOut = lay([pageBreak(), paragraph(['Eins']), pageBreak(), pageBreak(), paragraph(['Zwei']), pageBreak()]);
    expect(laidOut.pages.map(linesOf)).toEqual([['Eins'], ['Zwei']]);
  });

  it('drops a spacer at the top of a page and keeps it elsewhere', () => {
    const laidOut = lay([...fillers(11), spacer(30), paragraph(['Oben']), spacer(30), paragraph(['Unten'])]);
    const [top, bottom] = textsOf(laidOut.pages[1]!);
    const first = textsOf(laidOut.pages[0]!)[0]!;
    expect(top!.baseline).toBeCloseTo(first.baseline, 9);
    expect(bottom!.baseline - top!.baseline).toBeCloseTo(44, 9);
  });

  it('starts each section on a new page, tagged Sect with its language, unless it opens the document', () => {
    const laidOut = lay([
      section([paragraph(['Erster Abschnitt'])]),
      section([paragraph(['İkinci bölüm']), section([paragraph(['Inner part'])], { lang: 'en' })], { lang: 'tr' }),
      paragraph(['Danach']),
    ]);
    // The nested section starts a page too; the block after a section does not.
    expect(laidOut.pages.map(linesOf)).toEqual([['Erster Abschnitt'], ['İkinci bölüm'], ['Inner part', 'Danach']]);
    expect(laidOut.tags).toEqual([
      { id: 0, type: 'Document', parent: null, lang: 'de' },
      { id: 1, type: 'Sect', parent: 0 },
      { id: 2, type: 'P', parent: 1 },
      { id: 3, type: 'Sect', parent: 0, lang: 'tr' },
      { id: 4, type: 'P', parent: 3 },
      { id: 5, type: 'Sect', parent: 3, lang: 'en' },
      { id: 6, type: 'P', parent: 5 },
      { id: 7, type: 'P', parent: 0 },
    ]);
  });

  it('gives one page and no tags for an empty document and for an empty paragraph', () => {
    for (const content of [[], [paragraph([])], [paragraph(['  '])], [section([])]] as Block[][]) {
      const laidOut = lay(content);
      expect(laidOut.pages).toHaveLength(1);
      expect(laidOut.pages[0]!.items).toEqual([]);
      expect(laidOut.tags).toEqual([{ id: 0, type: 'Document', parent: null, lang: 'de' }]);
    }
  });

  it('lets an empty paragraph take one line of space', () => {
    const laidOut = lay([paragraph([]), paragraph(['Text'])]);
    const first = textsOf(lay([paragraph(['Text'])]).pages[0]!)[0]!;
    expect(textsOf(laidOut.pages[0]!)[0]!.baseline - first.baseline).toBeCloseTo(14, 9);
  });

  it('places one paragraph across two pages as one P tag', () => {
    const laidOut = lay([...fillers(9), lines('Absatz', 4)]);
    const tag = laidOut.tags.at(-1)!;
    expect(tag.type).toBe('P');
    for (const page of laidOut.pages) {
      expect(page.items.some((i) => 'tag' in i && i.tag === tag.id)).toBe(true);
    }
  });

  it('calls checkpoint at least once per block and once per page', () => {
    const doc = validateDocument(documentOf([...fillers(11), group(fillers(2))]));
    let calls = 0;
    const laidOut = paginate(doc, createLayoutContext(doc, book, { checkpoint: () => (calls += 1) }));
    expect(laidOut.pages).toHaveLength(2);
    expect(calls).toBeGreaterThanOrEqual(14 + 2);
  });
});

describe('paginate, headers and footers', () => {
  const footer = { content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { align: 'right' as const })], offset: 2 };

  it('resolves page tokens per page and places the line for the real numbers', () => {
    const laidOut = lay([...fillers(23)], { footer });
    expect(laidOut.pages).toHaveLength(3);
    const texts = textsOf(laidOut.pages[1]!).filter((t) => 'artifact' in t);
    expect(texts.map((t) => t.text).join('')).toBe('Seite 2 von 3');
    for (const t of texts) expect(t).toMatchObject({ artifact: 'pagination' });
    // Runs follow each other without gaps, and the line ends at the right edge of the body.
    for (let i = 1; i < texts.length; i += 1) {
      const prev = texts[i - 1]!;
      expect(texts[i]!.x).toBeCloseTo(prev.x + book.measure(prev.face, prev.text, prev.size), 9);
    }
    const last = texts.at(-1)!;
    expect(last.x + book.measure(last.face, last.text, last.size)).toBeCloseTo(280, 9);
  });

  it('resolves pageNumber in body text to the page the line landed on', () => {
    const laidOut = lay([...fillers(11), paragraph(['Hier ist Seite ', pageNumber(), ' von ', pageCount(), '.'])]);
    expect(linesOf(laidOut.pages[1]!)).toEqual(['Hier ist Seite 2 von 2.']);
  });

  it('places a header at 0.4 of the top margin and a footer at 0.4 of the bottom margin by default', () => {
    const laidOut = lay([paragraph(['Text'])], {
      header: { content: [paragraph(['Kopf'])] },
      footer: { content: [paragraph(['Fuß'])] },
      margins: { top: 50, right: 20, bottom: 40, left: 20 },
    });
    const [head, , foot] = textsOf(laidOut.pages[0]!);
    const a = head!.face.ascent(10);
    const d = head!.face.descent(10);
    expect(head!.text).toBe('Kopf');
    expect(head!.baseline).toBeCloseTo(20 + (14 - a - d) / 2 + a, 9);
    expect(foot!.text).toBe('Fuß');
    expect(foot!.baseline).toBeCloseTo(200 - 16 - 14 + (14 - a - d) / 2 + a, 9);
    expect(laidOut.tags).toHaveLength(2);
  });

  it('places a band at an explicit offset', () => {
    const laidOut = lay([paragraph(['Text'])], {
      header: { content: [paragraph(['Kopf'])], offset: 2 },
      footer: { content: [paragraph(['Fuß'])], offset: 0 },
    });
    const [head, , foot] = textsOf(laidOut.pages[0]!);
    const a = head!.face.ascent(10);
    const d = head!.face.descent(10);
    expect(head!.baseline).toBeCloseTo(2 + (14 - a - d) / 2 + a, 9);
    expect(foot!.baseline).toBeCloseTo(200 - 14 + (14 - a - d) / 2 + a, 9);
  });

  it('uses firstHeader and firstFooter on page 1 only', () => {
    const page = {
      firstHeader: { content: [paragraph(['Erster Kopf'])], offset: 2 },
      footer: { content: [paragraph(['Fuß'])], offset: 2 },
      firstFooter: { content: [paragraph(['Erster Fuß'])], offset: 2 },
    };
    const laidOut = lay(fillers(12), page);
    const bands = laidOut.pages.map((p) => textsOf(p).filter((t) => 'artifact' in t).map((t) => t.text));
    expect(bands).toEqual([['Erster Kopf', 'Erster Fuß'], ['Fuß']]);
  });

  it('refuses a band that reaches into the body', () => {
    const tall = { content: [paragraph(['Eins\nZwei'])] };
    for (const key of ['header', 'footer', 'firstHeader', 'firstFooter']) {
      const error = layoutError(() => lay([paragraph(['Text'])], { [key]: tall }));
      expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
      expect(error.details).toMatchObject({ path: `page.${key}` });
    }
  });

  it('stops breaking a band paragraph as soon as it reaches into the body, with the same error', () => {
    const proto = Object.getPrototypeOf(book.face('Inter', 400, false)._font) as { layout: (...args: unknown[]) => unknown };
    const layout = proto.layout;
    const words = Array.from({ length: 20_000 }, (_, i) => `Wort${i}`).join(' ');
    for (const key of ['header', 'footer', 'firstHeader', 'firstFooter']) {
      let layouts = 0;
      const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, ...args: unknown[]) {
        layouts += 1;
        return layout.apply(this, args);
      });
      const error = layoutError(() => lay([paragraph(['Text'])], { [key]: { content: [paragraph([words])] } }));
      spy.mockRestore();
      expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
      expect(error.message).toBe(`the ${key} reaches into the page body`);
      expect(error.details).toEqual({ path: `page.${key}` });
      // A margin of 20 pt holds no more than two lines: nowhere near the 2,500 lines of the paragraph.
      expect(layouts).toBeLessThan(100);
    }
  });

  it('reports a missing glyph inside a group and inside a footer', async () => {
    const missing = (doc: DocumentNode) =>
      render(doc, { fonts }).then(
        () => null,
        (e: unknown) => e,
      );
    for (const doc of [
      documentOf([group([paragraph(['日本'])])]),
      documentOf([section([paragraph(['日本'])])]),
      documentOf([paragraph(['Text'])], { footer: { content: [group([paragraph(['日本'])])] } }),
      documentOf([paragraph(['Text'])], { header: { content: [paragraph(['日本'])] }, firstHeader: { content: [] } }),
    ]) {
      const error = await missing(doc);
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('MISSING_GLYPH');
    }
  });
});

describe('validateDocument, bands', () => {
  const invalidPath = (page: Partial<PageSetup> | Record<string, unknown>): string => {
    try {
      validateDocument(documentOf([], page as Partial<PageSetup>));
    } catch (error) {
      expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
      return (error as RenderError).details.path as string;
    }
    throw new Error('expected DOCUMENT_INVALID');
  };

  it('checks the band offset', () => {
    expect(invalidPath({ header: { content: [], offset: -1 } })).toBe('page.header.offset');
    expect(invalidPath({ footer: { content: [], offset: '5' } })).toBe('page.footer.offset');
  });

  it('refuses sections, page breaks and placed blocks inside a band, also nested', () => {
    expect(invalidPath({ header: { content: [section([])] } })).toBe('page.header.content[0]');
    expect(invalidPath({ footer: { content: [group([pageBreak()])] } })).toBe('page.footer.content[0].content[0]');
    const placedBlock = { type: 'placed', x: 0, y: 0, width: 10, height: 10, content: [] };
    expect(invalidPath({ firstFooter: { content: [placedBlock] } })).toBe('page.firstFooter.content[0]');
  });

  it('accepts a grid inside a band and refuses a table there, also nested', () => {
    const cells = [[paragraph(['Kopf'])]];
    expect(() => validateDocument(documentOf([], { header: { content: [grid({ columns: [{ fr: 1 }], cells })] } }))).not.toThrow();
    const tableBlock = table({ columns: [{ fr: 1 }], rows: [] });
    expect(invalidPath({ header: { content: [tableBlock] } })).toBe('page.header.content[0]');
    expect(invalidPath({ footer: { content: [group([tableBlock])] } })).toBe('page.footer.content[0].content[0]');
  });
});

describe('render, pagination', () => {
  it('writes a valid three-page PDF with footers, a Turkish section and a paragraph over two pages', { timeout: 60_000 }, async () => {
    const document = documentOf(
      [
        ...fillers(9),
        lines('Absatz', 4),
        section([paragraph(['İstanbul’da ılık bir gün, ağaçların altında şiir okunur.'])], { lang: 'tr' }),
        pageBreak(),
        paragraph(['Ende']),
      ],
      {
        header: { content: [paragraph(['Muster GmbH'])], offset: 4 },
        footer: { content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { align: 'right' })], offset: 4 },
      },
    );
    const result = await render(document, { fonts });
    expect(result.pageCount).toBe(4);
    const { text, pageCount: pages } = await checkPdf(result.pdf);
    expect(pages).toBe(4);
    if (text !== '') {
      const perPage = text.split('\f');
      expect(perPage[1]).toMatch(/Seite 2 von 4/);
      expect(perPage[2]).toContain('İstanbul’da');
    }

    const struct = await structOf(result.pdf);
    if (struct !== null) {
      // 9 fillers, the paragraph over two pages, one in the section, the last one: 12 P elements, not 13.
      expect(struct.match(/^\s*P\b/gm)).toHaveLength(12);
      expect(struct).toMatch(/^\s*Sect$/m);
    }
    expect(Buffer.from(result.pdf).toString('latin1')).toContain('/Lang (tr)');
  });

  it('writes a valid one-page PDF for an empty document and for one empty paragraph', { timeout: 60_000 }, async () => {
    for (const content of [[], [paragraph([])]] as Block[][]) {
      const result = await render(documentOf(content), { fonts });
      expect(result.pageCount).toBe(1);
      expect((await checkPdf(result.pdf)).pageCount).toBe(1);
    }
  });
});
