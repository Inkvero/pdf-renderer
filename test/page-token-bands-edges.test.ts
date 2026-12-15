// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A page number or page count in a band is never drawn outside its column. A fixed column that is as wide as three
// digits but holds a longer number is refused whatever the alignment, an `auto` column narrowed by `autoShrink`
// never holds a number wider than itself, and a band that fails with three digits is reported before the content.
// A right-aligned cell without a token, and a right-aligned fixed column with room, keep their output.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import { grid, pageBreak, pageCount, pageNumber, paragraph, render, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, Inline, PageSetup } from '../src/tree.ts';
import { EPSILON } from '../src/units.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const HEBREW = 'Noto Sans Hebrew';
const ARABIC = 'Noto Sans Arabic';
const fonts: FontInput[] = [
  ...basicFixture().fonts,
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
  { family: ARABIC, weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') },
];
const book = new FontBook(fonts, { fallbackFonts: [HEBREW] });
const inter = book.face('Inter', 400, false);

const PAGE_WIDTH = 300;
const PAGE_HEIGHT = 400;
const MARGIN = 20;
const VERTICAL = 80;
const SIZE = 8;

const documentOf = (content: Block[], page: Partial<PageSetup>): DocumentNode =>
  ({
    meta: { title: 'Seiten', author: 'Example Author', lang: 'en', creationDate: '2026-12-14' },
    page: { width: PAGE_WIDTH, height: PAGE_HEIGHT, margins: { top: VERTICAL, right: MARGIN, bottom: VERTICAL, left: MARGIN }, ...page },
    style: { font: 'Inter', size: 10 },
    content,
  }) as DocumentNode;

const bodyOf = (pages: number): Block[] => {
  const content: Block[] = [];
  for (let i = 0; i < pages; i += 1) {
    if (i > 0) content.push(pageBreak());
    content.push(paragraph([`body ${i + 1}`]));
  }
  return content;
};

const lay = (doc: DocumentNode, maxPages = 2000): LaidOut => {
  const valid = validateDocument(doc);
  return paginate(valid, createLayoutContext(valid, book), { maxPages });
};

const outcome = async (doc: DocumentNode, maxPages = 2000): Promise<{ pdf: Uint8Array } | { error: RenderError }> =>
  render(doc, { fonts, fallbackFonts: [HEBREW], limits: { maxPages } }).then(
    (result) => ({ pdf: result.pdf }),
    (caught: unknown) => {
      if (!(caught instanceof RenderError)) throw caught;
      return { error: caught };
    },
  );

const refused = async (doc: DocumentNode, maxPages = 2000): Promise<RenderError> => {
  const result = await outcome(doc, maxPages);
  if (!('error' in result)) throw new Error('the document was rendered');
  return result.error;
};

const bandText = (page: LaidOut['pages'][number]): TextItem[] =>
  page.items.filter((item): item is TextItem => item.kind === 'text' && item.baseline > PAGE_HEIGHT - VERTICAL);

const widthOf = (item: TextItem): number => book.measure(item.face, item.text, item.size, item.features, item.shaping, item.script);

const right = (width: number, inline: Inline[], align?: 'right', font?: string): Block =>
  grid({
    columns: [{ fr: 1 }, { width, align: 'right' }],
    gutter: 0,
    cells: [[paragraph(['left text'], { size: SIZE }), paragraph(inline, { size: SIZE, ...(align ? { align } : {}), ...(font ? { font } : {}) })]],
  });

const threeDigits = book.measure(inter, '000', SIZE);

describe('a token in a right-aligned fixed column as wide as three digits', { timeout: 60_000 }, () => {
  const places: [string, (width: number, inline: Inline[]) => Block][] = [
    ['a grid, the alignment of the column', (width, inline) => right(width, inline)],
    ['a grid, the alignment of the paragraph', (width, inline) => right(width, inline, 'right')],
  ];
  const tokens: [string, Inline[], number][] = [
    ['pageCount, 1,000 pages', [pageCount()], 1000],
    ['pageNumber, 1,000 pages', [pageNumber()], 1000],
    ['pageNumber, 999 pages', [pageNumber()], 999],
  ];

  for (const [place, make] of places) {
    for (const [name, inline, pages] of tokens) {
      it(`${place}, ${name}: the content of the cell is wider than its column`, async () => {
        const error = await refused(documentOf(bodyOf(pages), { footer: { content: [make(threeDigits, inline)] } }));
        expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
        expect(error.message).toBe('the content of a cell is wider than its column');
        expect(String(error.details.path)).toMatch(/^page\.footer\.content\[0\]/);
      });
    }
  }

  it('a header is refused in the same way', async () => {
    const error = await refused(documentOf(bodyOf(1000), { header: { content: [right(threeDigits, [pageCount()])] } }));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(String(error.details.path)).toMatch(/^page\.header\.content\[0\]/);
  });

  it('a count of 999 pages is no wider than three digits and is drawn inside the column', () => {
    expect(book.measure(inter, '999', SIZE)).toBeLessThanOrEqual(threeDigits);
    const laid = lay(documentOf(bodyOf(999), { footer: { content: [right(threeDigits, [pageCount()])] } }));
    for (const page of laid.pages) {
      for (const item of bandText(page).filter((text) => text.token)) {
        expect(item.x).toBeGreaterThanOrEqual(PAGE_WIDTH - MARGIN - threeDigits - EPSILON);
        expect(item.x + widthOf(item)).toBeLessThanOrEqual(PAGE_WIDTH - MARGIN + EPSILON);
      }
    }
  });

  const scripts: [string, string, string, string][] = [
    ['Hebrew', 'Inter', 'עמוד ', 'Inter'],
    ['Arabic', ARABIC, 'صفحة ', ARABIC],
  ];
  for (const [script, font, word, digits] of scripts) {
    for (const [name, token] of [['pageCount', pageCount()], ['pageNumber', pageNumber()]] as const) {
      it(`${script} text before ${name}, 1,000 pages: the content of the cell is wider than its column`, async () => {
        const width = book.measure(book.face(digits, 400, false), '000', SIZE);
        const doc = documentOf(bodyOf(1000), { footer: { content: [right(width, [word, token], undefined, font)] } });
        const error = await refused(doc);
        expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
        expect(error.message).toBe('the content of a cell is wider than its column');
        expect(String(error.details.path)).toMatch(/^page\.footer\.content\[0\]/);
      });
    }
  }

  it('three digits in the column are drawn inside it, at 99 pages', async () => {
    const doc = documentOf(bodyOf(99), { footer: { content: [right(threeDigits, [pageCount()])] } });
    const laid = lay(doc);
    for (const page of laid.pages) {
      for (const item of bandText(page).filter((text) => text.token)) {
        expect(item.x).toBeGreaterThanOrEqual(PAGE_WIDTH - MARGIN - threeDigits - EPSILON);
        expect(item.x + widthOf(item)).toBeLessThanOrEqual(PAGE_WIDTH - MARGIN + EPSILON);
      }
    }
  });
});

describe('an auto column narrowed by autoShrink never holds a token wider than itself', { timeout: 60_000 }, () => {
  const LONG = Array.from({ length: 6 }, () => 'alpha beta gamma delta epsilon zeta eta theta iota').join(' ');

  for (const autoShrink of ['proportional', 'fair'] as const) {
    for (const align of [undefined, 'right', 'center'] as const) {
      it(`${autoShrink}, ${align ?? 'left'}, 1,000 pages${autoShrink === 'fair' ? ' (control: also holds before the change)' : ''}`, async () => {
        const doc = documentOf(bodyOf(1000), {
          height: 600,
          margins: { top: VERTICAL, right: MARGIN, bottom: 300, left: MARGIN },
          footer: {
            content: [
              grid({
                columns: [{ auto: true }, { auto: true }],
                gutter: 0,
                autoShrink,
                cells: [[paragraph([LONG], { size: SIZE }), paragraph([pageCount()], { size: SIZE, ...(align ? { align } : {}) })]],
              }),
            ],
          },
        });
        const result = await outcome(doc);
        if ('error' in result) {
          expect(result.error.code).toBe('LAYOUT_IMPOSSIBLE');
          expect(String(result.error.details.path)).toMatch(/^page\.footer/);
          return;
        }
        // Rendered: the count must lie to the right of everything in the first column.
        const laid = lay(doc);
        for (const page of laid.pages) {
          const items = page.items.filter((item): item is TextItem => item.kind === 'text' && item.baseline > 600 - 300);
          const count = items.filter((item) => item.token);
          const left = items.filter((item) => !item.token);
          expect(count.length).toBeGreaterThan(0);
          const edge = Math.max(...left.map((item) => item.x + widthOf(item)));
          for (const item of count) {
            expect(item.x, 'left edge of the count against the text of the first column').toBeGreaterThanOrEqual(edge - EPSILON);
            expect(item.x + widthOf(item)).toBeLessThanOrEqual(PAGE_WIDTH - MARGIN + EPSILON);
          }
        }
      });
    }
  }
});

describe('what keeps its output', () => {
  const digest = async (doc: DocumentNode, maxPages = 50): Promise<string> => {
    const result = await outcome(doc, maxPages);
    if ('error' in result) throw result.error;
    return pinnedHash(result.pdf);
  };

  // The digests are the output of release 0.12.0 for these documents.
  const PINS: Record<string, string> = {
    'right-aligned fixed column with room for the count, footer': 'e880673e27c0e54d0188090a3a8c32cf2ac9d895e86d5870239a11f7d775decd',
    'right-aligned fixed column with room for the page number, header': '007342ae509d1565e3c28207c34fe5cbeeac838238f11df4426710b4d0f06d49',
    'right-aligned cell without a token whose content spills left': '6ea5f70e01eedcf342fd1f993d34d2da7c8da8fb39eaba4aa763ba2192291b8d',
  };

  const cases: Record<string, () => DocumentNode> = {
    'right-aligned fixed column with room for the count, footer': () =>
      documentOf(bodyOf(12), { footer: { content: [right(threeDigits + 12, [pageCount()])] } }),
    'right-aligned fixed column with room for the page number, header': () =>
      documentOf(bodyOf(12), { header: { content: [right(book.measure(inter, 'Page 000', SIZE) + 10, ['Page ', pageNumber()])] } }),
    'right-aligned cell without a token whose content spills left': () =>
      documentOf(bodyOf(3), { footer: { content: [right(book.measure(inter, '1', SIZE) / 2, ['1'])] } }),
  };

  for (const [name, make] of Object.entries(cases)) {
    it(`${name}: output bytes equal the digest of the release`, async () => {
      expect(await digest(make())).toBe(PINS[name]);
    });
  }

  it('a right-aligned cell without a token is drawn past its left edge, as before', () => {
    const width = book.measure(inter, '1', SIZE) / 2;
    const laid = lay(documentOf(bodyOf(1), { footer: { content: [right(width, ['1'])] } }));
    const [item] = bandText(laid.pages[0]!).filter((text) => text.text === '1');
    expect(item).toBeDefined();
    expect(item!.x).toBeLessThan(PAGE_WIDTH - MARGIN - width - EPSILON);
  });
});

describe('a band that fails with three digits is reported before the content', () => {
  // The footer is too tall for its margin as soon as it holds three digits; the table in the body is wider than the page.
  const bandAndBody = (footer: Block[]): DocumentNode =>
    documentOf(
      [paragraph(['first']), table({ columns: [{ width: 1000 }], rows: [[paragraph(['too wide'])]] })],
      { margins: { top: VERTICAL, right: MARGIN, bottom: 14, left: MARGIN }, footer: { content: footer, offset: 0 } },
    );
  const tall = (): Block[] => [
    paragraph(['nnnnnnnnnn nnnnnnnnnn nnnnnnnnnn nnnnnnnnnn nnnnnnnnnn nnnnnnnnnn nnnnnnnnnn nnnnnnnnnn ', pageNumber()], { size: SIZE }),
  ];

  it('the band error comes first, with its path', async () => {
    const error = await refused(bandAndBody(tall()));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.message).toBe('the footer reaches into the page body');
    expect(error.details).toEqual({ path: 'page.footer' });
  });

  it('with the footer fitting, the content error is reported', async () => {
    const error = await refused(bandAndBody([paragraph(['short ', pageNumber()], { size: SIZE })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(String(error.details.path)).toMatch(/^content\[1\]/);
  });
});

describe('a line with a page token that is wider than its band, outside a cell', { timeout: 60_000 }, () => {
  const bands = ['footer', 'header', 'firstFooter'] as const;
  const aligns = ['left', 'right', 'center'] as const;
  const NARROW = 110;
  const BIG = 50;

  const bandDoc = (band: (typeof bands)[number], inline: Inline[], align: (typeof aligns)[number], pages = 1000): DocumentNode =>
    documentOf(bodyOf(pages), {
      margins: { top: VERTICAL, right: NARROW, bottom: VERTICAL, left: NARROW },
      [band]: { content: [paragraph(inline, { size: BIG, align })], offset: 0 },
    });

  for (const band of bands) {
    for (const align of aligns) {
      for (const [name, token] of [['pageNumber', pageNumber()], ['pageCount', pageCount()]] as const) {
        it(`${band}, ${align}-aligned, ${name} at a size wider than the band, 1,000 pages: the band is wider than the page body`, async () => {
          const error = await refused(bandDoc(band, [token], align));
          expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
          expect(error.message).toBe(`the ${band} is wider than the page body`);
          expect(error.details).toEqual({ path: `page.${band}` });
        });
      }
    }
  }

  for (const band of bands) {
    for (const align of aligns) {
      it(`${band}, ${align}-aligned, the same line without a token wraps and keeps its error`, async () => {
        const error = await refused(bandDoc(band, ['0000'], align));
        expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
        expect(error.message).toBe(`the ${band} reaches into the page body`);
        expect(error.details).toEqual({ path: `page.${band}` });
      });
    }
  }
});
