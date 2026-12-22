// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A `LIMIT_EXCEEDED` refusal names the SVG asset whose drawing was being counted when the limit was passed, in
// `details.asset`, and has no `asset` key when the count belonged to anything else.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { image, pageBreak, pageCount, paragraph, placed, render, table, validateDocument } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { countItems } from '../src/layout/items.ts';
import type { Item, LaidOut, Paint } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { resolveAssets } from '../src/render.ts';
import type { Block, PageSetup } from '../src/tree.ts';
import { PdfkitWriter } from '../src/writer-pdfkit.ts';
import { basicFixture } from './support/fixtures.ts';
import { encodePng } from './support/png.ts';

type Assets = NonNullable<RenderOptions['assets']>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };

/** A page with room for a header of up to 54 pt above a body of 260 by 160 pt. */
const HEADED: PageSetup = { width: 300, height: 240, margins: { top: 60, right: 20, bottom: 20, left: 20 } };

const documentOf = (content: Block[], page: PageSetup = SMALL): DocumentNode => ({
  meta: { title: 'Order confirmation', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
  page,
  style: STYLE,
  content,
});

const p = (text: string): Block => paragraph([text]);

/** The logo of a corner shop: a framed sign with a red dot and a roof. */
const logo: Assets[string] = {
  type: 'svg',
  data: new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 30">' +
      '<rect x="1" y="1" width="58" height="28" fill="#f4e9d8" stroke="#5a3e2b"/>' +
      '<circle cx="15" cy="15" r="8" fill="#c0392b"/>' +
      '<path d="M30 22 L40 8 L50 22 Z" fill="#2c3e50"/>' +
      '</svg>',
  ),
};
/** The shop's sign for home delivery: a van with two wheels. */
const van: Assets[string] = {
  type: 'svg',
  data: new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20">' +
      '<rect x="1" y="3" width="24" height="12" fill="#2c7a4b"/>' +
      '<rect x="25" y="7" width="12" height="8" fill="#3fa36a"/>' +
      '<circle cx="9" cy="16" r="3" fill="#222222"/>' +
      '<circle cx="31" cy="16" r="3" fill="#222222"/>' +
      '</svg>',
  ),
};
/** A small photo of a product, 4 by 3 pixels. */
const photo: Assets[string] = { type: 'png', data: encodePng({ width: 4, height: 3, colorType: 2, pixel: (x, y) => [40 * x, 60 * y, 120] }) };
/**
 * The shop's sign: a board in a sky gradient and, half translucent over it, a roof and a sun in a radial gradient
 * with an outline. Two gradients with 5 stops in all; the sun's is made last, inside the group, after the roof.
 */
const sign: Assets[string] = {
  type: 'svg',
  data: new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 30">' +
      '<linearGradient id="sky"><stop offset="0" stop-color="#fdf6e3"/><stop offset="1" stop-color="#9ecae1"/></linearGradient>' +
      '<radialGradient id="sun"><stop offset="0" stop-color="#ffe08a"/><stop offset="0.5" stop-color="#f6a54c"/><stop offset="1" stop-color="#e4572e"/></radialGradient>' +
      '<rect x="1" y="1" width="58" height="28" fill="url(#sky)" stroke="#5a3e2b"/>' +
      '<g opacity="0.9"><path d="M8 24 L20 10 L32 24 Z" fill="#2c3e50"/><circle cx="45" cy="14" r="7" fill="url(#sun)" stroke="#e4572e" opacity="0.8"/></g>' +
      '</svg>',
  ),
};
/** The shop's gift card: a card in a violet gradient with a yellow ribbon. One gradient with 2 stops. */
const card: Assets[string] = {
  type: 'svg',
  data: new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 25">' +
      '<linearGradient id="violet"><stop offset="0" stop-color="#6a4c93"/><stop offset="1" stop-color="#c06c84"/></linearGradient>' +
      '<rect x="1" y="1" width="38" height="23" fill="url(#violet)"/>' +
      '<path d="M28 1 L28 24" stroke="#f8e16c" stroke-width="3"/>' +
      '</svg>',
  ),
};
const assets: Assets = { 'shop-logo': logo, 'delivery-van': van, 'product-photo': photo, 'shop-sign': sign, 'gift-card': card };

const shopLogo = (): Block => image({ asset: 'shop-logo', maxWidth: 60, maxHeight: 30, alt: 'Corner Shop' });
const deliveryVan = (): Block => image({ asset: 'delivery-van', maxWidth: 40, maxHeight: 20, alt: 'Home delivery' });
const productPhoto = (): Block => image({ asset: 'product-photo', maxWidth: 40, maxHeight: 30, alt: 'The product' });
const shopSign = (): Block => image({ asset: 'shop-sign', maxWidth: 60, maxHeight: 30, alt: 'Corner Shop, open daily' });
const giftCard = (): Block => image({ asset: 'gift-card', maxWidth: 40, maxHeight: 25, alt: 'Gift card' });
const letter = (): Block[] => [p('Dear Ms Smith,'), p('Thank you for your order of 12 December.'), p('Kind regards')];
/** The lines of an order: two pages of the body. */
const orderLines = (): Block[] => Array.from({ length: 16 }, (_, i) => p(`${(i % 4) + 1} x Item ${101 + i}, 4.50`));
/** `count` pages of one line each. */
const sheets = (count: number): Block[] => Array.from({ length: count }, (_, i) => [...(i > 0 ? [pageBreak()] : []), p(`Sheet ${i + 1}`)]).flat();
/** An invoice table over several pages, the shop's logo in its header row. */
const invoice = (): Block =>
  table({
    columns: [{ fr: 2 }, { fr: 1 }],
    header: [[p('Order from'), shopLogo()]],
    rows: Array.from({ length: 24 }, (_, i) => [p(`Item ${101 + i}`), p(`${(i % 4) + 1} x 4.50`)]),
  });

/**
 * What the layout charges for `content` with no limit: the items and path segments in all, the pages, and
 * `repeated`, the items drawn as artifacts, summed over the pages. In these documents the artifacts are the bands,
 * the header rows repeated and the blocks placed on every page after the first, which pagination charges for each
 * page after everything else.
 */
const charged = async (content: Block[], page: PageSetup = SMALL): Promise<{ items: number; segments: number; pages: number; repeated: number }> => {
  const doc = validateDocument(documentOf(content, page));
  const ctx = createLayoutContext(doc, book, { assets: await resolveAssets(assets) });
  const laid = paginate(doc, ctx);
  const repeated = laid.pages.reduce((n, { items }) => n + countItems(items.filter((item) => 'artifact' in item)), 0);
  return { items: ctx.budget.items, segments: ctx.budget.segments, pages: laid.pages.length, repeated };
};

const refusalOf = async (content: Block[], limits: RenderOptions['limits'], page: PageSetup = SMALL): Promise<RenderError> => {
  try {
    await render(documentOf(content, page), { fonts, assets, limits });
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('LIMIT_EXCEEDED');
    return error as RenderError;
  }
  throw new Error('expected a LIMIT_EXCEEDED refusal');
};

describe('a drawing placed in the body', () => {
  it('names the asset when its shapes pass maxItems', async () => {
    const before = await charged(letter());
    const content = [...letter(), shopLogo()];
    const { items } = await charged(content);
    await expect(render(documentOf(content), { fonts, assets, limits: { maxItems: items } })).resolves.toBeDefined();
    // The figure's tag fits; the drawing's shapes, charged after it, pass the limit.
    const maxItems = before.items + 1;
    expect(maxItems).toBeLessThan(items);
    const error = await refusalOf(content, { maxItems });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: maxItems, asset: 'shop-logo' });
    expect(error.message).toBe(`the document needs more than ${maxItems} items`);
  });

  it('names the asset when its path segments pass maxPathSegments', async () => {
    const content = [...letter(), shopLogo()];
    const { segments } = await charged(content);
    expect(segments).toBeGreaterThan(0);
    await expect(render(documentOf(content), { fonts, assets, limits: { maxPathSegments: segments } })).resolves.toBeDefined();
    const error = await refusalOf(content, { maxPathSegments: segments - 1 });
    expect(error.details).toStrictEqual({ limit: 'maxPathSegments', value: segments - 1, asset: 'shop-logo' });
    expect(error.message).toBe(`the document needs more than ${segments - 1} path segments`);
  });

  it('names no asset when the tag of the figure passes maxItems: a structure element is not a drawing', async () => {
    const before = await charged(letter());
    const error = await refusalOf([...letter(), shopLogo()], { maxItems: before.items });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: before.items });
  });
});

describe('maxItems passed by anything but a drawing', () => {
  it('names no asset for text', async () => {
    const { items } = await charged(letter());
    const error = await refusalOf(letter(), { maxItems: items - 1 });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1 });
    expect(error.message).toBe(`the document needs more than ${items - 1} items`);
  });

  it('names no asset for a table', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => [p(`Item ${i + 1}`), p(`${(i % 9) + 1} x 4.50`)]);
    const invoice = table({ columns: [{ fr: 2 }, { fr: 1 }], rows });
    const error = await refusalOf([p('Invoice 2026-0042'), invoice], { maxItems: 500 });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: 500 });
  });

  it('names no asset for a PNG image', async () => {
    const before = await charged(letter());
    // The figure's tag fits; the picture, charged after it, passes the limit.
    const error = await refusalOf([...letter(), productPhoto()], { maxItems: before.items + 1 });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: before.items + 1 });
  });

  it('names no asset for text that follows a drawing', async () => {
    const content = [shopLogo(), ...letter()];
    const { items } = await charged(content);
    const error = await refusalOf(content, { maxItems: items - 1 });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1 });
  });
});

const headed = (content: Block[]): PageSetup => ({ ...HEADED, header: { content, offset: 6 } });

// What a page draws again is charged for each page after the rest of the layout, so the last charge of a document is
// what its last page repeats. A limit one under the total passes there, at the last item it repeats.
describe('a drawing counted again on a later page', () => {
  it('names the asset when the header drawn again passes maxItems', async () => {
    const page = headed([p('The Corner Shop, 4 Market Street'), shopLogo()]);
    const { items, pages } = await charged(orderLines(), page);
    expect(pages).toBe(2);
    // The header's text fits; its logo, drawn after the text, passes the limit.
    const error = await refusalOf(orderLines(), { maxItems: items - 1 }, page);
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1, asset: 'shop-logo' });
    expect(error.message).toBe(`the document needs more than ${items - 1} items`);
  });

  it('names the asset when a block placed on every page passes maxItems', async () => {
    const sign = placed({ x: 210, y: 130, width: 70, height: 50, pages: 'all', content: [p('Corner Shop'), shopLogo()] });
    const content = [sign, ...orderLines()];
    const { items, pages } = await charged(content);
    expect(pages).toBe(2);
    const error = await refusalOf(content, { maxItems: items - 1 });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1, asset: 'shop-logo' });
  });

  it('names the asset when the copy of the header rows of a table passes maxItems', async () => {
    const { items, pages, repeated } = await charged([invoice()]);
    expect(pages).toBeGreaterThan(1);
    // The table charges its header rows again for the copy it repeats on later pages, after its rows: only the
    // repeats drawn on each page are charged after that. The logo is the last thing in the header row.
    const maxItems = items - repeated - 1;
    const error = await refusalOf([invoice()], { maxItems });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: maxItems, asset: 'shop-logo' });
  });

  it('names the asset when the header rows of a table drawn again pass maxItems', async () => {
    const { items } = await charged([invoice()]);
    const error = await refusalOf([invoice()], { maxItems: items - 1 });
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1, asset: 'shop-logo' });
  });

  it('names no asset when the text after a drawing in the header passes maxItems', async () => {
    const page = headed([shopLogo(), p('Open daily from 8 to 8')]);
    const { items } = await charged(orderLines(), page);
    const error = await refusalOf(orderLines(), { maxItems: items - 1 }, page);
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1 });
  });

  it('names no asset when a PNG image in the header passes maxItems', async () => {
    const page = headed([p('The Corner Shop, 4 Market Street'), productPhoto()]);
    const { items } = await charged(orderLines(), page);
    const error = await refusalOf(orderLines(), { maxItems: items - 1 }, page);
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1 });
  });
});

describe('two drawings counted in one charge', () => {
  const drawings: Record<string, () => Block> = { 'shop-logo': shopLogo, 'delivery-van': deliveryVan };
  for (const [first, second] of [
    ['shop-logo', 'delivery-van'],
    ['delivery-van', 'shop-logo'],
  ] as const) {
    it(`names ${second}, which passes maxItems in the header drawn again, and not ${first} before it, which fits`, async () => {
      const page = headed([drawings[first]!(), drawings[second]!()]);
      const { items, pages } = await charged(orderLines(), page);
      expect(pages).toBe(2);
      const error = await refusalOf(orderLines(), { maxItems: items - 1 }, page);
      expect(error.details).toStrictEqual({ limit: 'maxItems', value: items - 1, asset: second });
    });
  }
});

describe('a band with a page token, laid out again once the page count is known', () => {
  const SIZE = 8;
  const inter = book.face('Inter', 400, false);
  // One line with the placeholder `000`. A count of 444 is printed wider, and the last word wraps.
  const width = book.measure(inter, '000', SIZE) + book.measure(inter, ' pages in all', SIZE) + 0.1;
  const page: PageSetup = {
    width: width + 40,
    height: 200,
    margins: { top: 20, right: 20, bottom: 80, left: 20 },
    footer: { content: [paragraph([pageCount(), ' pages in all'], { size: SIZE }), shopLogo()], offset: 0 },
  };

  it('names no asset when what the band makes beyond its first layout passes maxItems: its drawing counts the same in both', async () => {
    const one = await charged(sheets(1), page);
    const many = await charged(sheets(444), page);
    expect(many.pages).toBe(444);
    // Laid out first with `000`, the footer has one line, as on one page. Laid out again for 444 pages, its last word
    // wraps: one more text run, charged then, before any page. The logo is in both layouts and not in the difference.
    expect(many.repeated / many.pages).toBe(one.repeated / one.pages + 1);
    const maxItems = many.items - many.repeated - 1;
    const error = await refusalOf(sheets(444), { maxItems, maxPages: 500 }, page);
    expect(error.details).toStrictEqual({ limit: 'maxItems', value: maxItems });
  });
});

/** A page with room for a footer of up to 54 pt under a body of 260 by 160 pt. */
const FOOTED: PageSetup = { width: 300, height: 240, margins: { top: 20, right: 20, bottom: 60, left: 20 } };

const footed = (content: Block[]): PageSetup => ({ ...FOOTED, footer: { content, offset: 6 } });

// The writer counts what it writes, page by page: the path segments of every path and clip path, and each gradient it
// makes with its stops. The layout counts the segments of a drawing once, where it is placed: a drawing in a band is
// counted by the layout once and by the writer on every page.
describe('a drawing counted by the writer', () => {
  it('names the asset when a footer drawn on every page passes maxPathSegments', async () => {
    const page = footed([shopLogo()]);
    const { segments, pages } = await charged(sheets(3), page);
    expect(pages).toBe(3);
    // The writer writes on each page what the layout counted once.
    await expect(render(documentOf(sheets(3), page), { fonts, assets, limits: { maxPathSegments: pages * segments } })).resolves.toBeDefined();
    // The logo of the last page passes this limit; the layout's own count stays under it.
    const maxPathSegments = pages * segments - 1;
    expect(segments).toBeLessThan(maxPathSegments);
    const error = await refusalOf(sheets(3), { maxPathSegments }, page);
    expect(error.details).toStrictEqual({ limit: 'maxPathSegments', value: maxPathSegments, asset: 'shop-logo' });
    expect(error.message).toBe(`the document needs more than ${maxPathSegments} path segments`);
  });

  it('names the asset when its gradients pass maxGradients', async () => {
    const content = [...letter(), shopSign()];
    await expect(render(documentOf(content), { fonts, assets, limits: { maxGradients: 2 } })).resolves.toBeDefined();
    // The sky fits; the sun, drawn inside the translucent group after the roof, passes the limit.
    const error = await refusalOf(content, { maxGradients: 1 });
    expect(error.details).toStrictEqual({ limit: 'maxGradients', value: 1, asset: 'shop-sign' });
    expect(error.message).toBe('the document needs more than 1 gradients');
  });

  it('names the asset when the stops of its gradients pass maxGradientStops', async () => {
    const content = [...letter(), shopSign()];
    await expect(render(documentOf(content), { fonts, assets, limits: { maxGradientStops: 5 } })).resolves.toBeDefined();
    const error = await refusalOf(content, { maxGradientStops: 4 });
    expect(error.details).toStrictEqual({ limit: 'maxGradientStops', value: 4, asset: 'shop-sign' });
    expect(error.message).toBe('the document needs more than 4 gradient stops');
  });
});

describe('two drawings counted by the writer', () => {
  const drawings: Record<string, () => Block> = { 'shop-logo': shopLogo, 'delivery-van': deliveryVan, 'shop-sign': shopSign, 'gift-card': giftCard };
  const bothOrders = (a: string, b: string): (readonly [string, string])[] => [
    [a, b],
    [b, a],
  ];

  for (const [first, second] of bothOrders('shop-logo', 'delivery-van')) {
    it(`names ${second}, which passes maxPathSegments in the footer of the last page, and not ${first} before it, which fits`, async () => {
      const page = footed([drawings[first]!(), drawings[second]!()]);
      const { segments, pages } = await charged(sheets(3), page);
      const maxPathSegments = pages * segments - 1;
      expect(segments).toBeLessThan(maxPathSegments);
      const error = await refusalOf(sheets(3), { maxPathSegments }, page);
      expect(error.details).toStrictEqual({ limit: 'maxPathSegments', value: maxPathSegments, asset: second });
    });
  }

  /** What one placement of each drawing makes: its gradients and their stops. */
  const made: Record<string, { maxGradients: number; maxGradientStops: number }> = {
    'shop-sign': { maxGradients: 2, maxGradientStops: 5 },
    'gift-card': { maxGradients: 1, maxGradientStops: 2 },
  };
  for (const limit of ['maxGradients', 'maxGradientStops'] as const) {
    for (const [first, second] of bothOrders('shop-sign', 'gift-card')) {
      it(`names ${second}, which passes ${limit}, and not ${first} before it, which fits`, async () => {
        const content = [p('Gift cards for every occasion'), drawings[first]!(), drawings[second]!()];
        const total = made[first]![limit] + made[second]![limit];
        await expect(render(documentOf(content), { fonts, assets, limits: { [limit]: total } })).resolves.toBeDefined();
        const error = await refusalOf(content, { [limit]: total - 1 });
        expect(error.details).toStrictEqual({ limit, value: total - 1, asset: second });
      });
    }
  }
});

// A page laid out by hand can hold what a render never makes: a path that names no asset after one that does.
describe('the writer, given a page laid out by hand', () => {
  const META = { title: 'Order confirmation', author: 'Example Author', lang: 'en', creationDate: '2026-12-01', producer: 'Example' };
  /** A linear gradient across a square, from `from` to `to`. */
  const gradient = (from: string, to: string): Paint => ({
    gradient: 'linear',
    coords: [0, 0, 1, 0],
    transform: [20, 0, 0, 20, 20, 10],
    stops: [
      { offset: 0, color: from },
      { offset: 1, color: to },
    ],
  });
  /**
   * A square of 5 segments, `dy` down the page, in a gradient of its own and clipped to the page as a drawing is to its
   * view box (5 segments more); drawn from `asset` when one is given.
   */
  const square = (dy: number, fill: Paint, asset?: string): Item => ({
    kind: 'path',
    d: 'M 20 10 L 40 10 L 40 30 L 20 30 Z',
    transform: [1, 0, 0, 1, 0, dy],
    fill,
    clip: [{ d: 'M 0 0 L 100 0 L 100 100 L 0 100 Z', rule: 'nonzero' }],
    artifact: 'layout',
    ...(asset === undefined ? {} : { asset }),
  });
  const write = (items: Item[], limits: ConstructorParameters<typeof PdfkitWriter>[0]): Promise<Uint8Array> => {
    const laidOut: LaidOut = { pages: [{ width: 100, height: 100, items }], tags: [{ id: 0, type: 'Document', parent: null, lang: 'en' }] };
    return new PdfkitWriter(limits).write(laidOut, META);
  };
  const refusalOfWriter = async (items: Item[], limits: ConstructorParameters<typeof PdfkitWriter>[0]): Promise<RenderError> => {
    try {
      await write(items, limits);
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('LIMIT_EXCEEDED');
      return error as RenderError;
    }
    throw new Error('expected a LIMIT_EXCEEDED refusal');
  };

  // Apart, the two squares are drawn one after the other, each with its clip: 20 segments. At the same spot they are
  // drawn as one run, with the clip written once: 15.
  for (const [where, dy, written] of [
    ['apart', 40, 20],
    ['at the same spot', 0, 15],
  ] as const) {
    const squares = (second?: string): Item[] => [square(0, gradient('#c0392b', '#f4e9d8'), 'shop-logo'), square(dy, gradient('#2c7a4b', '#3fa36a'), second)];

    it(`names no asset when a path that names none, drawn ${where} after a drawing, passes maxPathSegments or maxGradients`, async () => {
      await expect(write(squares(), { maxPathSegments: written, maxGradients: 2 })).resolves.toBeDefined();
      // The first square, with its clip, fits 9 segments and one gradient; the second passes them.
      expect((await refusalOfWriter(squares(), { maxPathSegments: 9 })).details).toStrictEqual({ limit: 'maxPathSegments', value: 9, asset: 'shop-logo' });
      expect((await refusalOfWriter(squares(), { maxPathSegments: written - 1 })).details).toStrictEqual({ limit: 'maxPathSegments', value: written - 1 });
      expect((await refusalOfWriter(squares(), { maxGradients: 1 })).details).toStrictEqual({ limit: 'maxGradients', value: 1 });
    });

    it(`names the second of two drawings ${where} when it passes maxPathSegments or maxGradients`, async () => {
      expect((await refusalOfWriter(squares('delivery-van'), { maxPathSegments: written - 1 })).details).toStrictEqual({
        limit: 'maxPathSegments',
        value: written - 1,
        asset: 'delivery-van',
      });
      expect((await refusalOfWriter(squares('delivery-van'), { maxGradients: 1 })).details).toStrictEqual({ limit: 'maxGradients', value: 1, asset: 'delivery-van' });
    });
  }
});
