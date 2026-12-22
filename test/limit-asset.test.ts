// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A `LIMIT_EXCEEDED` refusal names the SVG asset whose drawing was being counted when the limit was passed, in
// `details.asset`, and has no `asset` key when the count belonged to anything else.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { image, paragraph, render, table, validateDocument } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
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

const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: 'Order confirmation', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
  page: SMALL,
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
/** A small photo of a product, 4 by 3 pixels. */
const photo: Assets[string] = { type: 'png', data: encodePng({ width: 4, height: 3, colorType: 2, pixel: (x, y) => [40 * x, 60 * y, 120] }) };
const assets: Assets = { 'shop-logo': logo, 'product-photo': photo };

const shopLogo = (): Block => image({ asset: 'shop-logo', maxWidth: 60, maxHeight: 30, alt: 'Corner Shop' });
const productPhoto = (): Block => image({ asset: 'product-photo', maxWidth: 40, maxHeight: 30, alt: 'The product' });
const letter = (): Block[] => [p('Dear Ms Smith,'), p('Thank you for your order of 12 December.'), p('Kind regards')];

/** The items and path segments the layout charges for `content` with no limit. */
const charged = async (content: Block[]): Promise<{ items: number; segments: number }> => {
  const doc = validateDocument(documentOf(content));
  const ctx = createLayoutContext(doc, book, { assets: await resolveAssets(assets) });
  paginate(doc, ctx);
  return { items: ctx.budget.items, segments: ctx.budget.segments };
};

const refusalOf = async (content: Block[], limits: RenderOptions['limits']): Promise<RenderError> => {
  try {
    await render(documentOf(content), { fonts, assets, limits });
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
