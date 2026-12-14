// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A page number or page count in a header or footer is measured as wide as the numbers the document prints.
// The text beside it wraps as it would beside that printed text, an `auto` column is as wide as the widest
// footer, no token is drawn outside its line, and every page's band has the baselines and height of page 1.
// A band that fits with three digits but not with the printed ones is LAYOUT_IMPOSSIBLE. Documents whose band
// layout does not depend on the width of a token, and documents with tokens only in the body, keep their bytes.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import { grid, pageBreak, pageCount, pageNumber, paragraph, render, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate, paginateSteps } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, Inline, PageSetup, ParagraphStyle } from '../src/tree.ts';
import { EPSILON } from '../src/units.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type BandName = 'header' | 'footer' | 'firstFooter';

const HEBREW = 'Noto Sans Hebrew';
const fonts: FontInput[] = [
  ...basicFixture().fonts,
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
];
const book = new FontBook(fonts, { fallbackFonts: [HEBREW] });
const inter = book.face('Inter', 400, false);

const PAGE_WIDTH = 300;
const PAGE_HEIGHT = 400;
const MARGIN = 20;
const VERTICAL = 80;
const LEFT_SIZE = 8;
const RIGHT_SIZE = 9;

const WORDS = (
  'Invoice payable within fourteen days of receipt to the account stated above bank transfer reference number ' +
  'required thank you for your business enquiries welcome during office hours weekdays and public holidays'
).split(' ');
const words = (count: number): string => WORDS.slice(0, count).join(' ');

const setupOf = (page: Partial<PageSetup> = {}): PageSetup => ({
  width: PAGE_WIDTH,
  height: PAGE_HEIGHT,
  margins: { top: VERTICAL, right: MARGIN, bottom: VERTICAL, left: MARGIN },
  ...page,
});

const documentOf = (content: Block[], page: Partial<PageSetup>): DocumentNode =>
  ({
    meta: { title: 'Seiten', author: 'Example Author', lang: 'en', creationDate: '2026-12-14' },
    page: setupOf(page),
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

const textOf = (page: LaidOut['pages'][number]): TextItem[] =>
  page.items.filter((item): item is TextItem => item.kind === 'text');

/** The text items drawn in a band's margin. */
const bandItems = (page: LaidOut['pages'][number], band: BandName): TextItem[] =>
  textOf(page).filter((item) => (band === 'header' ? item.baseline < VERTICAL : item.baseline > PAGE_HEIGHT - VERTICAL));

const widthOf = (item: TextItem, text = item.text): number =>
  book.measure(item.face, text, item.size, item.features, item.shaping, item.script);

interface Shape {
  /** Words of the `fr` text. */
  words: number;
  /** The inline content of the `auto` cell. */
  right: Inline[];
  align?: ParagraphStyle['align'];
  features?: string[];
  font?: string;
  band: BandName;
  pages: number;
}

const SHAPE_DEFAULTS = { band: 'footer' as BandName };

/** A band whose grid is `[{ fr: 1 }, { auto: true }]`: the `fr` text, and the right-hand paragraph. */
const bandedDocument = (shape: Shape, rightContent: Inline[] = shape.right): DocumentNode => {
  const style: ParagraphStyle = {
    size: RIGHT_SIZE,
    ...(shape.align ? { align: shape.align } : {}),
    ...(shape.features ? { features: shape.features } : {}),
    ...(shape.font ? { font: shape.font } : {}),
  };
  const content = [
    grid({
      columns: [{ fr: 1 }, { auto: true }],
      gutter: 0,
      cells: [[paragraph([words(shape.words)], { size: LEFT_SIZE }), paragraph(rightContent, style)]],
    }),
  ];
  return documentOf(bodyOf(shape.pages), { [shape.band]: { content } });
};

interface Geometry {
  /** Wrapped `fr` text: text, x, baseline. */
  left: [string, number, number][];
  /** The right-hand text's left and right edge. */
  extent: [number, number];
}

const geometry = (page: LaidOut['pages'][number], band: BandName): Geometry => {
  const items = bandItems(page, band);
  const right = items.filter((item) => item.size === RIGHT_SIZE);
  const left = items
    .filter((item) => item.size === LEFT_SIZE)
    .map((item): [string, number, number] => [item.text, item.x, item.baseline])
    .sort((a, b) => a[2] - b[2] || a[1] - b[1]);
  return {
    left,
    extent: [Math.min(...right.map((item) => item.x)), Math.max(...right.map((item) => item.x + widthOf(item)))],
  };
};

const sameGeometry = (got: Geometry, want: Geometry, what: string): void => {
  expect(got.left.length, `${what}: lines of the fr text`).toBe(want.left.length);
  got.left.forEach(([text, x, y], k) => {
    expect(text, `${what}: line ${k + 1}`).toBe(want.left[k]![0]);
    expect(Math.abs(x - want.left[k]![1]), `${what}: x of line ${k + 1}`).toBeLessThan(1e-6);
    expect(Math.abs(y - want.left[k]![2]), `${what}: baseline of line ${k + 1}`).toBeLessThan(1e-6);
  });
  expect(Math.abs(got.extent[0] - want.extent[0]), `${what}: left edge of the auto column text`).toBeLessThan(1e-6);
  expect(Math.abs(got.extent[1] - want.extent[1]), `${what}: right edge of the auto column text`).toBeLessThan(1e-6);
};

/** The widest of the numbers 1..n by measured width, the first on a tie. */
const widest = (n: number, features: string[] = [], size = RIGHT_SIZE, face = inter): number => {
  let best = 1;
  let bestWidth = -1;
  for (let k = 1; k <= n; k += 1) {
    const w = book.measure(face, String(k), size, features);
    if (w > bestWidth + 1e-9) {
      best = k;
      bestWidth = w;
    }
  }
  return best;
};

const WORD_COUNTS = [6, 10, 14, 18, 22, 28];

/** The right-hand cell of a plain-text document for page `k` of `n`. */
const plainRight = (k: number, n: number): Inline[] => [`Page ${k} of ${n}`];
const tokenRight: Inline[] = ['Page ', pageNumber(), ' of ', pageCount()];

describe('the reserve is the width of what is printed (the widest page number, or each page with tnum)', () => {
  const hasTnum = book.measure(inter, '1', 8, ['tnum']) !== book.measure(inter, '1', 8);

  it('the footer with a three-digit placeholder wraps differently from plain text for some text length', () => {
    const differs = WORD_COUNTS.concat([7, 8, 9, 11, 12, 13, 15, 16, 17, 19, 20, 21]).some((count) => {
      const shape = { ...SHAPE_DEFAULTS, words: count, right: [], pages: 1 };
      const a = geometry(lay(bandedDocument(shape, plainRight(1, 1))).pages[0]!, 'footer');
      const b = geometry(lay(bandedDocument(shape, ['Page 000 of 000'])).pages[0]!, 'footer');
      return a.left.map((l) => l[0]).join('|') !== b.left.map((l) => l[0]).join('|');
    });
    expect(differs).toBe(true);
  });

  for (const count of [1, 12, 123]) {
    for (const align of [undefined, 'right', 'center'] as const) {
      it(`footer, ${align ?? 'left'}: ${count} pages equal the plain text of the widest page number`, () => {
        const k = widest(count);
        for (const w of WORD_COUNTS) {
          const shape: Shape = { ...SHAPE_DEFAULTS, words: w, right: tokenRight, pages: count, ...(align ? { align } : {}) };
          const laid = lay(bandedDocument(shape));
          const plain = geometry(lay(bandedDocument(shape, plainRight(k, count))).pages[0]!, 'footer');
          expect(laid.pages.length).toBe(count);
          for (const [p, page] of laid.pages.entries()) {
            const got = geometry(page, 'footer');
            expect(got.left, `${w} words, page ${p + 1}: the fr text wraps as beside the plain text`).toEqual(plain.left);
          }
          sameGeometry(geometry(laid.pages[k - 1]!, 'footer'), plain, `${w} words, widest page ${k}`);
        }
      });
    }

    it.runIf(hasTnum)(`footer with tnum: ${count} pages equal the plain text of a page number with as many digits as ${count}`, () => {
      const features = ['tnum'];
      const digits = String(count).length;
      const k = 10 ** (digits - 1);
      const sameDigits = [...new Set([k, k + 1, Math.floor((k + 10 ** digits - 1) / 2), 10 ** digits - 1])];
      const sample = [...new Set([1, 2, Math.ceil(count / 2), count].filter((p) => p >= 1 && p <= count))];
      for (const w of WORD_COUNTS) {
        const shape: Shape = { ...SHAPE_DEFAULTS, words: w, right: tokenRight, pages: count, features };
        const laid = lay(bandedDocument(shape));
        const plain = geometry(lay(bandedDocument(shape, plainRight(k, count))).pages[0]!, 'footer');
        for (const other of sameDigits) {
          const same = geometry(lay(bandedDocument(shape, plainRight(other, count))).pages[0]!, 'footer');
          sameGeometry(same, plain, `tnum, ${w} words, plain page ${other} against plain page ${k}`);
        }
        for (const p of sample) {
          const shorter = (digits - String(p).length) * book.measure(inter, '1', RIGHT_SIZE, features);
          const want: Geometry = { left: plain.left, extent: [plain.extent[0], plain.extent[1] - shorter] };
          sameGeometry(geometry(laid.pages[p - 1]!, 'footer'), want, `tnum, ${w} words, page ${p}`);
        }
      }
    });
  }

  it('a header holds the same reserve as a footer', () => {
    for (const count of [1, 12, 123]) {
      const k = widest(count);
      for (const w of [10, 18, 28]) {
        const shape: Shape = { band: 'header', words: w, right: tokenRight, pages: count };
        const laid = lay(bandedDocument(shape));
        const plain = geometry(lay(bandedDocument(shape, plainRight(k, count))).pages[0]!, 'header');
        sameGeometry(geometry(laid.pages[k - 1]!, 'header'), plain, `header, ${count} pages, ${w} words`);
      }
    }
  });

  it('a firstFooter on a one-page document wraps as plain text', () => {
    for (const w of WORD_COUNTS) {
      const shape: Shape = { band: 'firstFooter', words: w, right: tokenRight, pages: 1 };
      const laid = lay(bandedDocument(shape));
      const plain = geometry(lay(bandedDocument(shape, plainRight(1, 1))).pages[0]!, 'footer');
      sameGeometry(geometry(laid.pages[0]!, 'footer'), plain, `firstFooter, ${w} words`);
    }
  });

  it('a one-page document: Page 1 of 1', () => {
    const shape: Shape = { ...SHAPE_DEFAULTS, words: 18, right: tokenRight, pages: 1 };
    const laid = lay(bandedDocument(shape));
    const plain = lay(bandedDocument(shape, plainRight(1, 1)));
    sameGeometry(geometry(laid.pages[0]!, 'footer'), geometry(plain.pages[0]!, 'footer'), 'one page');
  });

  it('pageNumber and pageCount in separate cells, each as wide as its plain text', () => {
    for (const count of [12, 123]) {
      const k = widest(count);
      const cells = (a: Inline[], b: Inline[], w: number): Block[] => [
        grid({
          columns: [{ fr: 1 }, { auto: true }, { auto: true }],
          gutter: 0,
          cells: [[paragraph([words(w)], { size: LEFT_SIZE }), paragraph(a, { size: RIGHT_SIZE }), paragraph(b, { size: RIGHT_SIZE })]],
        }),
      ];
      for (const w of [10, 18, 28]) {
        const laid = lay(documentOf(bodyOf(count), { footer: { content: cells(['Page ', pageNumber()], [' of ', pageCount()], w) } }));
        const plain = lay(documentOf(bodyOf(1), { footer: { content: cells([`Page ${k}`], [` of ${count}`], w) } }));
        sameGeometry(geometry(laid.pages[k - 1]!, 'footer'), geometry(plain.pages[0]!, 'footer'), `separate cells, ${count} pages, ${w} words`);
      }
    }
  });

  it('a header and a footer of the same page, each wrapped as plain text', () => {
    const count = 123;
    const k = widest(count);
    const bandOf = (right: Inline[], w: number) => ({
      content: [
        grid({
          columns: [{ fr: 1 }, { auto: true }],
          gutter: 0,
          cells: [[paragraph([words(w)], { size: LEFT_SIZE }), paragraph(right, { size: RIGHT_SIZE })]],
        }),
      ],
    });
    for (const w of [10, 18, 28]) {
      const laid = lay(documentOf(bodyOf(count), { header: bandOf(tokenRight, w), footer: bandOf(tokenRight, w + 2 > 28 ? 28 : w + 2) }));
      const plain = lay(
        documentOf(bodyOf(1), { header: bandOf(plainRight(k, count), w), footer: bandOf(plainRight(k, count), w + 2 > 28 ? 28 : w + 2) }),
      );
      sameGeometry(geometry(laid.pages[k - 1]!, 'header'), geometry(plain.pages[0]!, 'header'), `header, ${w} words`);
      sameGeometry(geometry(laid.pages[k - 1]!, 'footer'), geometry(plain.pages[0]!, 'footer'), `footer, ${w} words`);
    }
  });

  it('right-to-left text around a token wraps as plain text', () => {
    for (const count of [1, 12, 123]) {
      const k = widest(count);
      for (const w of [10, 18, 22]) {
        const shape: Shape = { ...SHAPE_DEFAULTS, words: w, right: [], pages: count };
        const token: Inline[] = ['עמוד ', pageNumber(), ' מתוך ', pageCount()];
        const plain: Inline[] = [`עמוד ${k} מתוך ${count}`];
        const laid = lay(bandedDocument(shape, token));
        const want = geometry(lay(bandedDocument({ ...shape, pages: 1 }, plain)).pages[0]!, 'footer');
        sameGeometry(geometry(laid.pages[k - 1]!, 'footer'), want, `right-to-left, ${count} pages, ${w} words`);
      }
    }
  });
});

describe('no token in a band is drawn outside its line or column', () => {
  const COUNT = 1234;
  const check = (laid: LaidOut, band: BandName, columnLeft: (line: { width: number }) => number, what: string): void => {
    for (const [p, page] of laid.pages.entries()) {
      const lines = new Map<object, TextItem[]>();
      for (const item of bandItems(page, band)) if (item.line) lines.set(item.line, [...(lines.get(item.line) ?? []), item]);
      expect(lines.size, `${what}: page ${p + 1} has a token line`).toBeGreaterThan(0);
      for (const [line, runs] of lines) {
        const { width } = line as { width: number };
        const left = columnLeft({ width });
        const from = Math.min(...runs.map((run) => run.x));
        const to = Math.max(...runs.map((run) => run.x + widthOf(run)));
        expect(from, `${what}: page ${p + 1}, left edge ${from} of the column at ${left}`).toBeGreaterThanOrEqual(left - EPSILON);
        expect(to, `${what}: page ${p + 1}, right edge ${to} of the column ending at ${left + width}`).toBeLessThanOrEqual(left + width + EPSILON);
      }
    }
  };
  const rightColumn = ({ width }: { width: number }): number => PAGE_WIDTH - MARGIN - width;

  for (const align of [undefined, 'right', 'center'] as const) {
    it(`auto column, ${align ?? 'left'}, 1,234 pages, page number and count`, () => {
      const shape: Shape = { ...SHAPE_DEFAULTS, words: 14, right: ['Page ', pageNumber(), ' of ', pageCount()], pages: COUNT, ...(align ? { align } : {}) };
      check(lay(bandedDocument(shape)), 'footer', rightColumn, 'auto');
    });

    it(`fixed column exactly as wide as the reserve, ${align ?? 'left'}, 1,234 pages`, () => {
      const prefix = 'No. ';
      const numberCell = book.measure(inter, prefix, RIGHT_SIZE) + book.measure(inter, String(widest(COUNT)), RIGHT_SIZE);
      const countCell = book.measure(inter, String(COUNT), RIGHT_SIZE);
      for (const [width, inline] of [
        [numberCell, [prefix, pageNumber()]],
        [countCell, [pageCount()]],
      ] as [number, Inline[]][]) {
        const doc = documentOf(bodyOf(COUNT), {
          footer: {
            content: [
              grid({
                columns: [{ fr: 1 }, { width }],
                gutter: 0,
                cells: [[paragraph([words(14)], { size: LEFT_SIZE }), paragraph(inline, { size: RIGHT_SIZE, ...(align ? { align } : {}) })]],
              }),
            ],
          },
        });
        check(lay(doc), 'footer', rightColumn, `fixed ${width}`);
      }
    });
  }

  it('a full-width header line, centred, holds a four-digit page number inside the line', () => {
    const doc = documentOf(bodyOf(COUNT), { header: { content: [paragraph([pageNumber()], { size: RIGHT_SIZE, align: 'center' })] } });
    check(lay(doc), 'header', () => MARGIN, 'header');
  });
});

describe('bands are identical on every page', () => {
  const baselines = (page: LaidOut['pages'][number], band: BandName): number[] =>
    [...new Set(bandItems(page, band).map((item) => item.baseline))].sort((a, b) => a - b);

  for (const count of [12, 123, 1234]) {
    for (const features of [undefined, ['tnum']]) {
      it(`${count} pages${features ? ' with tnum' : ''}: the baselines and the height of page 1`, () => {
        for (const w of [10, 22]) {
          const shape: Shape = { ...SHAPE_DEFAULTS, words: w, right: tokenRight, pages: count, ...(features ? { features } : {}) };
          const laid = lay(bandedDocument(shape));
          const first = baselines(laid.pages[0]!, 'footer');
          expect(first.length).toBeGreaterThan(0);
          for (const [p, page] of laid.pages.entries()) {
            const got = baselines(page, 'footer');
            expect(got.length, `page ${p + 1}: lines`).toBe(first.length);
            got.forEach((y, k) => expect(Math.abs(y - first[k]!), `page ${p + 1}, line ${k + 1}`).toBeLessThan(1e-6));
          }
        }
      });
    }
  }
});

describe('a band that fits with three digits but not with the printed ones is LAYOUT_IMPOSSIBLE', () => {
  const FILLER = 'nnnnnnnnnn Seite ';
  const SIZE = 8;
  const lineWidth = book.measure(inter, FILLER, SIZE) + book.measure(inter, '000', SIZE);

  const documentWith = (count: number, inline: Inline[] = [FILLER, pageCount()]): DocumentNode => {
    // Room for one line: the band's bottom margin, with no offset, is a little over one line of size 8 (about 10 pt).
    return documentOf(bodyOf(count), {
      width: lineWidth + 2 * MARGIN + 0.1,
      height: 200,
      margins: { top: 20, right: MARGIN, bottom: 14, left: MARGIN },
      footer: { content: [paragraph(inline, { size: SIZE })], offset: 0 },
    });
  };

  it('three digits fit on one line, 1 page', async () => {
    const result = await render(documentWith(1), { fonts, fallbackFonts: [HEBREW], limits: { maxPages: 500 } });
    expect(result.pageCount).toBe(1);
  });

  it('the printed count as plain text does not fit the footer (the control)', () => {
    expect(() => lay(documentWith(1, [`${FILLER}444`]))).toThrow(/footer/);
  });

  it('444 pages: the count wraps to a second line that does not fit in the footer', async () => {
    const error = await render(documentWith(444), { fonts, fallbackFonts: [HEBREW], limits: { maxPages: 500 } }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('LAYOUT_IMPOSSIBLE');
    expect((error as RenderError).message).toMatch(/footer/);
  });
});

describe('documents whose band layout does not depend on a token keep their bytes', () => {
  const digest = async (doc: DocumentNode, maxPages = 50): Promise<string> =>
    pinnedHash((await render(doc, { fonts, fallbackFonts: [HEBREW], limits: { maxPages } })).pdf);

  const colDoc = (align: 'left' | 'right' | 'center', band: 'footer' | 'header'): DocumentNode =>
    documentOf(bodyOf(12), {
      [band]: {
        content: [
          grid({
            columns: [{ fr: 1 }, { width: 120 }],
            gutter: 0,
            cells: [[paragraph(['left text'], { size: LEFT_SIZE }), paragraph(tokenRight, { size: RIGHT_SIZE, align })]],
          }),
        ],
      },
    });

  // The digests are the output of release 0.11.0 for these documents (with the version name left out, as in the
  // other pinned tests); the same documents give the same digests in a build of that release.
  const PINS: Record<string, string> = {
    'fixed column with room, left, footer': '23842ec350ca59aa2e6528d3fc1475b9fcb7f8bbea378c661b52982b631e3db8',
    'fixed column with room, right, footer': 'f680822132ae5583d29303c09fb56922887ad8eef498f56b922578080ca6b0ce',
    'fixed column with room, centre, header': '958815b653fdf31bcca8234384e3c3c0340d1bd52e5e64838b1b2f897d5d672e',
    'full-width centred footer': 'e259cf88787216773e8afc12691f3cc25fc7c92c9c6cbfe825c409a75fce90b7',
    'body tokens only': '108a103928981f4b8ed300ecbd5498f6a4fb7f3b2ff4fe79e73f376e1dd9651e',
    'body tokens in an auto table column': '4bd749f4152bd29f95de5835c4110ffba7e7c496ac343d9c0d9520d17f64bfa6',
  };

  const cases: Record<string, () => DocumentNode> = {
    'fixed column with room, left, footer': () => colDoc('left', 'footer'),
    'fixed column with room, right, footer': () => colDoc('right', 'footer'),
    'fixed column with room, centre, header': () => colDoc('center', 'header'),
    'full-width centred footer': () =>
      documentOf(bodyOf(3), { footer: { content: [paragraph(['Page ', pageNumber(), ' of ', pageCount()], { align: 'center' })] } }),
    'body tokens only': () =>
      documentOf(
        [
          paragraph(['Page ', pageNumber(), ' of ', pageCount()]),
          pageBreak(),
          paragraph(['Page ', pageNumber(), ' of ', pageCount()], { align: 'right' }),
          pageBreak(),
          paragraph(['Page ', pageNumber(), ' of ', pageCount()], { align: 'center' }),
        ],
        {},
      ),
    'body tokens in an auto table column': () =>
      documentOf(
        [
          table({
            columns: [{ auto: true }, { fr: 1 }],
            rows: [[paragraph(['Page ', pageNumber(), ' of ', pageCount()]), paragraph(['text beside it'])]],
          }),
          pageBreak(),
          paragraph(['second']),
        ],
        {},
      ),
  };

  for (const [name, make] of Object.entries(cases)) {
    it(`${name}: output bytes equal the digest of the release`, async () => {
      expect(await digest(make())).toBe(PINS[name]);
    });
  }
});

describe('lazy layout equals full layout for a token document', () => {
  const signature = (laid: LaidOut): unknown =>
    laid.pages.map((page) =>
      page.items.map((item) => (item.kind === 'text' ? [item.text, item.x, item.baseline, item.token ?? null, item.size] : [item.kind])),
    );

  const shape: Shape = { ...SHAPE_DEFAULTS, words: 18, right: tokenRight, pages: 40, align: 'right' };

  it('layoutAllFirst gives the same pages', () => {
    const doc = validateDocument(bandedDocument(shape));
    const lazy = paginate(doc, createLayoutContext(doc, book), { maxPages: 100 });
    const eager = paginate(doc, createLayoutContext(doc, book), { maxPages: 100, layoutAllFirst: true });
    expect(signature(eager)).toEqual(signature(lazy));
  });

  it('driving the steps one by one gives the same pages', () => {
    const doc = validateDocument(bandedDocument(shape));
    const whole = paginate(doc, createLayoutContext(doc, book), { maxPages: 100 });
    const steps = paginateSteps(doc, createLayoutContext(doc, book), { maxPages: 100 });
    let next = steps.next();
    while (!next.done) next = steps.next();
    expect(signature(next.value)).toEqual(signature(whole));
  });
});
