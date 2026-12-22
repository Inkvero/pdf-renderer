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
import { paginate } from '../src/layout/paginate.ts';
import { resolveAssets } from '../src/render.ts';
import type { Block, PageSetup } from '../src/tree.ts';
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
const assets: Assets = { 'shop-logo': logo, 'delivery-van': van, 'product-photo': photo };

const shopLogo = (): Block => image({ asset: 'shop-logo', maxWidth: 60, maxHeight: 30, alt: 'Corner Shop' });
const deliveryVan = (): Block => image({ asset: 'delivery-van', maxWidth: 40, maxHeight: 20, alt: 'Home delivery' });
const productPhoto = (): Block => image({ asset: 'product-photo', maxWidth: 40, maxHeight: 30, alt: 'The product' });
const letter = (): Block[] => [p('Dear Ms Smith,'), p('Thank you for your order of 12 December.'), p('Kind regards')];
/** The lines of an order: two pages of the body. */
const orderLines = (): Block[] => Array.from({ length: 16 }, (_, i) => p(`${(i % 4) + 1} x Item ${101 + i}, 4.50`));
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
  const sheets = (count: number): Block[] => Array.from({ length: count }, (_, i) => [...(i > 0 ? [pageBreak()] : []), p(`Sheet ${i + 1}`)]).flat();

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
