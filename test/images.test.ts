// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { create as createQr } from 'qrcode/lib/core/qrcode.js';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { box, grid, group, image, mm, pageBreak as pageBreakBlock, paragraph, placed, qr, render, table } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { pathBounds } from '../src/path.ts';
import { qrRects } from '../src/qr.ts';
import { resolveAssets } from '../src/render.ts';
import type { Block, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { PdfkitWriter } from '../src/writer-pdfkit.ts';
import { checkPdf, need, rasterize } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { encodePng } from './support/png.ts';
import type { PngSpec } from './support/png.ts';

type PngItem = Extract<Item, { kind: 'png' }>;
type PathItem = Extract<Item, { kind: 'path' }>;
type RectItem = Extract<Item, { kind: 'rect' }>;
type Assets = NonNullable<RenderOptions['assets']>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };

const documentOf = (content: Block[], page: Partial<PageSetup> = {}, style: object = STYLE): DocumentNode => ({
  meta: { title: 'Bilder', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
  page: { ...SMALL, ...page },
  style: style as DocumentNode['style'],
  content,
});

const lay = async (content: Block[], assets: Assets = {}, page: Partial<PageSetup> = {}, style: object = STYLE): Promise<LaidOut> => {
  const doc = validateDocument(documentOf(content, page, style));
  return paginate(doc, createLayoutContext(doc, book, { assets: await resolveAssets(assets) }));
};

const p = (text: string): Block => paragraph([text]);
const pngsOf = (page: Page): PngItem[] => page.items.filter((i): i is PngItem => i.kind === 'png');
const pathsOf = (page: Page): PathItem[] => page.items.filter((i): i is PathItem => i.kind === 'path');
const rectsOf = (page: Page): RectItem[] => page.items.filter((i): i is RectItem => i.kind === 'rect');

const errorOf = async (fn: () => unknown): Promise<RenderError> => {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const svgAsset = (file: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./assets/${file}`, import.meta.url)));
const svgText = (text: string): Assets[string] => ({ type: 'svg', data: new TextEncoder().encode(text) });

/** A 20 by 10 RGB image with a diagonal colour ramp. */
const RGB: PngSpec = { width: 20, height: 10, colorType: 2, pixel: (x, y) => [x * 12, y * 25, 160] };
/** A 20 by 10 red image whose right half fades out: a transparent PNG like a scanned signature. */
const RGBA: PngSpec = { width: 20, height: 10, colorType: 6, pixel: (x, y) => [200, 20, 20, x < 10 ? 255 : (x * 9 + y * 5) % 256] };
const rgbPng = encodePng(RGB);
const rgbaPng = encodePng(RGBA);
const pngAsset = (data: Uint8Array): Assets[string] => ({ type: 'png', data });

describe('missing assets', () => {
  it('refuses an image whose asset is not provided', async () => {
    const error = await errorOf(() => lay([image({ asset: 'logo', maxWidth: 50, maxHeight: 50, alt: 'Logo' })]));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'logo', reason: 'not provided' });
    const viaRender = await errorOf(() => render(documentOf([image({ asset: 'logo', maxWidth: 50, maxHeight: 50, alt: 'Logo' })]), { fonts }));
    expect(viaRender.details).toEqual({ asset: 'logo', reason: 'not provided' });
  });

  it('does not take an asset name from the object prototype', async () => {
    const error = await errorOf(() => lay([image({ asset: 'constructor', maxWidth: 50, maxHeight: 50, alt: 'Logo' })]));
    expect(error.details).toEqual({ asset: 'constructor', reason: 'not provided' });
  });
});

describe('image block', () => {
  const block = (extra: object = {}): Block => image({ asset: 'bild', maxWidth: 50, maxHeight: 40, alt: 'Ein Bild', ...extra });
  const assets: Assets = { bild: pngAsset(rgbPng) };

  it('fits a 20 by 10 PNG into 50 by 40 keeping 2:1, its right edge at the right margin with align right', async () => {
    const [page] = (await lay([block({ align: 'right' })], assets)).pages;
    const [item] = pngsOf(page!);
    expect(item).toMatchObject({ kind: 'png', width: 50, height: 25, y: 20, asset: 'bild' });
    expect(item!.x + item!.width).toBeCloseTo(280, 9);
    expect(item!.width / item!.height).toBe(2);
    expect(item!.data).toBe(rgbPng);
  });

  it('aligns left by default and in the centre on request', async () => {
    expect(pngsOf((await lay([block()], assets)).pages[0]!)[0]!.x).toBe(20);
    expect(pngsOf((await lay([block({ align: 'center' })], assets)).pages[0]!)[0]!.x).toBeCloseTo(20 + (260 - 50) / 2, 9);
  });

  it('enlarges a small image up to the box and never beyond the available width', async () => {
    expect(pngsOf((await lay([block({ maxWidth: 200, maxHeight: 200 })], assets)).pages[0]!)[0]).toMatchObject({ width: 200, height: 100 });
    expect(pngsOf((await lay([block({ maxWidth: 1000, maxHeight: 1000 })], assets)).pages[0]!)[0]).toMatchObject({ width: 260, height: 130 });
    expect(pngsOf((await lay([block({ maxWidth: 1000, maxHeight: 20 })], assets)).pages[0]!)[0]).toMatchObject({ width: 40, height: 20 });
  });

  it('takes its drawn height and the spaceAfter of a block', async () => {
    const laidOut = await lay([block(), block(), p('Danach')], assets, {}, { ...STYLE, spaceAfter: 6 });
    const [one, two] = pngsOf(laidOut.pages[0]!);
    expect(two!.y).toBe(one!.y + 25 + 6);
  });

  it('is one unbreakable fragment that moves to the next page whole', async () => {
    const fillers = Array.from({ length: 10 }, (_, i) => p(`Zeile ${i + 1}`));
    const laidOut = await lay([...fillers, block()], assets);
    expect(laidOut.pages).toHaveLength(2);
    expect(pngsOf(laidOut.pages[1]!)[0]!.y).toBe(20);
  });

  it('is tagged Figure with its alt text, or a layout artifact when decorative', async () => {
    const laidOut = await lay([block(), block({ decorative: true, alt: undefined })], assets);
    expect(laidOut.tags.map((t) => [t.type, t.parent, t.alt])).toEqual([['Document', null, undefined], ['Figure', 0, 'Ein Bild']]);
    const [figure, decoration] = pngsOf(laidOut.pages[0]!);
    expect(figure).toMatchObject({ tag: 1 });
    expect(decoration).toMatchObject({ artifact: 'layout' });
    expect(decoration).not.toHaveProperty('tag');
  });

  it('places an SVG drawing scaled into the box, the placement composed into every path', async () => {
    const laidOut = await lay([image({ asset: 'logo', maxWidth: 100, maxHeight: 100, alt: 'Logo', align: 'right' })], {
      logo: { type: 'svg', data: svgAsset('logo.svg') },
    });
    const paths = pathsOf(laidOut.pages[0]!);
    expect(paths).toHaveLength(5);
    // 200 by 100 into 100 by 100: scale 0.5, 50 high, right edge at 280.
    expect(paths[0]!.transform).toEqual([0.5, 0, 0, 0.5, 180 + 2.5, 20]);
    expect(paths.every((item) => 'tag' in item && item.tag === 1)).toBe(true);
    expect(laidOut.tags[1]).toMatchObject({ type: 'Figure', alt: 'Logo' });
    for (const item of paths) {
      const b = pathBounds(item.clip![0]!.d, item.transform)!;
      expect(b.minX).toBeCloseTo(180, 9);
      expect(b.maxX).toBeCloseTo(280, 9);
      expect(b.minY).toBeCloseTo(20, 9);
      expect(b.maxY).toBeCloseTo(70, 9);
    }
  });

  it('shrinks to the inner width of a narrow table cell and passes the cell edge check', async () => {
    const laidOut = await lay(
      [table({ columns: [{ width: 30 }, { fr: 1 }], inset: 2, rows: [[block(), p('Rechts')]] })],
      assets,
    );
    expect(pngsOf(laidOut.pages[0]!)[0]).toMatchObject({ x: 22, width: 26, height: 13 });
  });

  it('measures an SVG in a cell by what it draws inside its view box', async () => {
    // The circle reaches far beyond the view box; the view box clip keeps it inside the cell.
    const overflowing = svgText('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="10" cy="5" r="50"/></svg>');
    const laidOut = await lay(
      [table({ columns: [{ width: 30 }, { fr: 1 }], inset: 0, rows: [[image({ asset: 'kreis', maxWidth: 30, maxHeight: 30, alt: 'Kreis' }), p('Rechts')]] })],
      { kreis: overflowing },
    );
    expect(pathsOf(laidOut.pages[0]!)).toHaveLength(1);
  });

  it('gives an auto column the width the image is drawn at', async () => {
    const laidOut = await lay([table({ columns: [{ auto: true }, { fr: 1 }], inset: 0, rows: [[block(), p('Rest')]] })], assets);
    const rest = laidOut.pages[0]!.items.find((i) => i.kind === 'text')!;
    expect(rest.kind === 'text' && rest.x).toBeCloseTo(20 + 50, 9);
  });

  it('is allowed in a group, a box, a grid and a placed block', async () => {
    const laidOut = await lay(
      [
        group([block()]),
        box([block()], { inset: 5 }),
        grid({ columns: [{ width: 100 }, { width: 100 }], cells: [[p('Links'), block()]] }),
        placed({ x: 200, y: 150, width: 50, height: 30, content: [block()] }),
      ],
      assets,
    );
    const xs = pngsOf(laidOut.pages[0]!).map((i) => i.x);
    expect(xs).toEqual([20, 25, 120, 200]);
  });
});

describe('qrRects', () => {
  /** The module matrix the rectangles cover, as rows of 0 and 1. */
  const cover = (modules: number, rects: { x: number; y: number; w: number; h: number }[]): number[][] => {
    const m = Array.from({ length: modules }, () => Array.from({ length: modules }, () => 0));
    for (const r of rects) for (let x = r.x; x < r.x + r.w; x += 1) m[r.y]![x]! += 1;
    return m;
  };

  it('covers exactly the dark modules of the symbol, merged per row, inside the quiet zone', () => {
    const payload = 'https://example.org/l/ABC123';
    const symbol = createQr(payload, { errorCorrectionLevel: 'M' }).modules;
    const { modules, rects } = qrRects(payload, 'M', 4);
    expect(modules).toBe(symbol.size + 8);
    const covered = cover(modules, rects);
    for (let y = 0; y < modules; y += 1) {
      for (let x = 0; x < modules; x += 1) {
        const inside = x >= 4 && y >= 4 && x < symbol.size + 4 && y < symbol.size + 4;
        const dark = inside && symbol.get(y - 4, x - 4) ? 1 : 0;
        expect(covered[y]![x]).toBe(dark);
      }
    }
    for (const r of rects) expect(r.h).toBe(1);
    // Merged: no two rectangles of a row touch.
    const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i]!.y === sorted[i - 1]!.y) expect(sorted[i]!.x).toBeGreaterThan(sorted[i - 1]!.x + sorted[i - 1]!.w);
    }
  });

  it('grows with the error correction level and takes any quiet zone', () => {
    const payload = 'BEISPIEL-1234567890';
    expect(qrRects(payload, 'H', 4).modules).toBeGreaterThan(qrRects(payload, 'L', 4).modules);
    expect(qrRects(payload, 'M', 0).modules).toBe(qrRects(payload, 'M', 4).modules - 8);
    expect(Math.min(...qrRects(payload, 'M', 0).rects.map((r) => r.x))).toBe(0);
  });
});

describe('qr block', () => {
  const block = (extra: object = {}): Block => qr({ payload: 'https://example.org/l/ABC123', size: 100, alt: 'Link zur Bestellung', ...extra });

  it('draws filled black rects scaled to the size, quiet zone included, tagged Figure', async () => {
    const laidOut = await lay([block(), p('Danach')]);
    const rects = rectsOf(laidOut.pages[0]!);
    const { modules, rects: units } = qrRects('https://example.org/l/ABC123', 'M', 4);
    expect(rects).toHaveLength(units.length);
    const unit = 100 / modules;
    for (const r of rects) {
      expect(r.fill).toBe('#000000');
      expect(r.stroke).toBeUndefined();
      expect(r).toMatchObject({ tag: 1 });
      expect(r.x).toBeGreaterThanOrEqual(20 + 4 * unit - 1e-9);
      expect(r.x + r.width).toBeLessThanOrEqual(20 + 100 - 4 * unit + 1e-9);
    }
    expect(laidOut.tags[1]).toMatchObject({ type: 'Figure', alt: 'Link zur Bestellung' });
    // Rows share their edges exactly, so no gap is left between them.
    const edges = new Set(rects.flatMap((r) => [r.y, r.y + r.height]));
    expect(edges.size).toBeLessThanOrEqual(modules + 1);
    const text = laidOut.pages[0]!.items.find((i) => i.kind === 'text')!;
    expect(text.kind === 'text' && text.baseline).toBeGreaterThan(120);
  });

  it('is refused when the payload is too long for its error correction level', async () => {
    const error = await errorOf(() => lay([p('Davor'), block({ payload: 'x'.repeat(1300), ecc: 'H' })]));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details.path).toBe('content[1]');
    await expect(lay([block({ payload: 'x'.repeat(1300), ecc: 'L' })])).resolves.toBeDefined();
  });

  it('is LAYOUT_IMPOSSIBLE when wider than the space available, in the flow and in a cell', async () => {
    const wide = await errorOf(() => lay([block({ size: 300 })]));
    expect(wide.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(wide.details.path).toBe('content[0]');
    const cell = await errorOf(() => lay([table({ columns: [{ width: 60 }, { fr: 1 }], rows: [[block({ size: 58 }), p('x')]] })]));
    expect(cell.code).toBe('LAYOUT_IMPOSSIBLE');
  });

  it('gives an auto column its size', async () => {
    const laidOut = await lay([table({ columns: [{ auto: true }, { fr: 1 }], inset: 0, rows: [[block({ size: 70 }), p('Rest')]] })]);
    const rest = laidOut.pages[0]!.items.find((i) => i.kind === 'text')!;
    expect(rest.kind === 'text' && rest.x).toBeCloseTo(90, 9);
  });
});

describe('bands with images', () => {
  it('may hold an image and a QR code, drawn as pagination artifacts on every page', async () => {
    const footer = {
      offset: 5,
      content: [grid({ columns: [{ width: 40 }, { width: 40 }], cells: [[image({ asset: 'bild', maxWidth: 30, maxHeight: 15, alt: 'Logo' }), qr({ payload: 'F', size: 30, alt: 'Code' })]] })],
    };
    const margins = { top: 20, right: 20, bottom: 50, left: 20 };
    const laidOut = await lay(Array.from({ length: 12 }, (_, i) => p(`Zeile ${i + 1}`)), { bild: pngAsset(rgbPng) }, { footer, margins });
    expect(laidOut.pages).toHaveLength(2);
    for (const page of laidOut.pages) {
      const png = pngsOf(page)[0]!;
      expect(png).toMatchObject({ artifact: 'pagination', x: 20, width: 30, height: 15 });
      const rects = rectsOf(page);
      expect(rects.length).toBeGreaterThan(0);
      expect(rects.every((r) => 'artifact' in r && r.artifact === 'pagination')).toBe(true);
    }
    expect(laidOut.tags.some((t) => t.type === 'Figure')).toBe(false);
  });
});

describe('image block, vertical alignment', () => {
  const W = mm(40);
  const H = mm(8);
  const NS = 'xmlns="http://www.w3.org/2000/svg"';
  /** 40 by 4: wider than the box, so it is drawn W wide and W / 10 high. */
  const widePng = encodePng({ width: 40, height: 4, colorType: 2, pixel: (x, y) => [x * 6, y * 60, 120] });
  /** 2 by 10: narrower than the box, so it is drawn exactly H high; the reference for the top of the box. */
  const tallPng = encodePng({ width: 2, height: 10, colorType: 2, pixel: (x, y) => [x * 100, y * 25, 60] });
  const assets: Assets = {
    wide: pngAsset(widePng),
    drawing: svgText(`<svg ${NS} viewBox="0 0 100 10"><rect width="100" height="10" fill="#204080"/></svg>`),
    tall: pngAsset(tallPng),
    bild: pngAsset(rgbPng),
  };
  const logo = (asset: string, extra: object = {}): Block => image({ asset, maxWidth: W, maxHeight: H, alt: 'Logo', ...extra });
  const VALIGNS = ['top', 'middle', 'bottom'] as const;
  type Edges = { top: number; bottom: number; left: number; right: number };
  /** The edges of the first image drawn on the page: a PNG item, or the bounds of the paths of a drawing. */
  const edgesOf = (page: Page): Edges => {
    const png = pngsOf(page)[0];
    if (png) return { top: png.y, bottom: png.y + png.height, left: png.x, right: png.x + png.width };
    const bounds = pathsOf(page).map((item) => pathBounds(item.d, item.transform)!);
    expect(bounds.length).toBeGreaterThan(0);
    return {
      top: Math.min(...bounds.map((b) => b.minY)),
      bottom: Math.max(...bounds.map((b) => b.maxY)),
      left: Math.min(...bounds.map((b) => b.minX)),
      right: Math.max(...bounds.map((b) => b.maxX)),
    };
  };
  const baselineOf = (page: Page, text: string): number => {
    const item = page.items.find((i) => i.kind === 'text' && i.text === text);
    expect(item, text).toBeDefined();
    return item!.kind === 'text' ? item!.baseline : NaN;
  };
  const expectPlaced = (edges: Edges, valign: (typeof VALIGNS)[number], top: number, height: number): void => {
    expect(edges.bottom - edges.top).toBeCloseTo(height, 6);
    const expected = valign === 'top' ? top : valign === 'middle' ? top + (H - height) / 2 : top + H - height;
    expect(edges.top, valign).toBeCloseTo(expected, 6);
  };
  const SPACED = { ...STYLE, spaceAfter: 6 };

  for (const asset of ['wide', 'drawing']) {
    for (const [where, wrap, height] of [
      ['the full width', (b: Block): Block => b, W / 10],
      ['a column 60 pt wide', (b: Block): Block => grid({ columns: [{ width: 60 }], cells: [[b]] }), 6],
    ] as const) {
      it(`places a 10:1 ${asset === 'wide' ? 'PNG' : 'SVG'} at the top, middle or bottom of a box H high in ${where}, the next block H below`, async () => {
        const reference = (await lay([p('Davor'), wrap(logo('tall')), p('Danach')], assets, {}, SPACED)).pages[0]!;
        const top = edgesOf(reference).top;
        for (const valign of VALIGNS) {
          const page = (await lay([p('Davor'), wrap(logo(asset, { valign })), p('Danach')], assets, {}, SPACED)).pages[0]!;
          expectPlaced(edgesOf(page), valign, top, height);
          expect(baselineOf(page, 'Danach')).toBeCloseTo(baselineOf(reference, 'Danach'), 9);
        }
      });
    }
  }

  it('keeps align in the width available', async () => {
    for (const asset of ['wide', 'drawing']) {
      const page = (await lay([grid({ columns: [{ width: 60 }], cells: [[logo(asset, { valign: 'bottom', align: 'right' })]] })], assets)).pages[0]!;
      const edges = edgesOf(page);
      expect(edges.left).toBeCloseTo(20, 6);
      expect(edges.right).toBeCloseTo(80, 6);
      const right = (await lay([logo(asset, { valign: 'middle', align: 'right' })], assets)).pages[0]!;
      expect(edgesOf(right).right).toBeCloseTo(280, 6);
    }
  });

  it('changes nothing for an image that already fills the box', async () => {
    const plain = (await lay([logo('bild'), p('Danach')], assets)).pages[0]!;
    expect(pngsOf(plain)[0]!.height).toBeCloseTo(H, 9);
    for (const valign of VALIGNS) {
      expect((await lay([logo('bild', { valign }), p('Danach')], assets)).pages[0]!.items).toEqual(plain.items);
    }
  });

  it('gives an auto column the width the image is drawn at, as without valign', async () => {
    for (const valign of [undefined, ...VALIGNS]) {
      const laidOut = await lay([table({ columns: [{ auto: true }, { fr: 1 }], inset: 0, rows: [[logo('wide', { valign }), p('Rest')]] })], assets);
      expect(baselineOf(laidOut.pages[0]!, 'Rest')).toBeDefined();
      const rest = laidOut.pages[0]!.items.find((i) => i.kind === 'text')!;
      expect(rest.kind === 'text' && rest.x).toBeCloseTo(20 + W, 9);
    }
  });

  describe('in a table cell, a box, a header and a placed block', () => {
    const containers: [string, (content: Block[]) => { content: Block[]; page?: Partial<PageSetup> }][] = [
      ['a table cell', (content) => ({ content: [table({ columns: [{ width: 150 }], inset: 3, rows: [[group(content)]] }), p('Danach')] })],
      ['a box', (content) => ({ content: [box(content, { inset: 4 }), p('Danach')] })],
      [
        'a header',
        (content) => ({ content: [p('Text')], page: { header: { offset: 10, content }, margins: { top: 80, right: 20, bottom: 20, left: 20 } } }),
      ],
      ['a placed block', (content) => ({ content: [placed({ x: 40, y: 30, width: 150, height: 60, content })] })],
    ];
    for (const [where, make] of containers) {
      it(`places the image in the box of fixed height in ${where}`, async () => {
        const layOut = async (block: Block): Promise<Page> => {
          const { content, page } = make([block, p('Nach')]);
          return (await lay(content, assets, page)).pages[0]!;
        };
        const reference = await layOut(logo('tall'));
        const top = edgesOf(reference).top;
        for (const asset of ['wide', 'drawing']) {
          for (const valign of VALIGNS) {
            const page = await layOut(logo(asset, { valign }));
            expectPlaced(edgesOf(page), valign, top, W / 10);
            expect(baselineOf(page, 'Nach')).toBeCloseTo(baselineOf(reference, 'Nach'), 9);
            if (where !== 'a header' && where !== 'a placed block') {
              expect(baselineOf(page, 'Danach')).toBeCloseTo(baselineOf(reference, 'Danach'), 9);
            }
          }
        }
      });
    }
  });

  it('is tagged Figure with its alt text, or a layout artifact when decorative', async () => {
    for (const asset of ['wide', 'drawing']) {
      const laidOut = await lay([logo(asset, { valign: 'bottom' }), logo(asset, { valign: 'bottom', decorative: true, alt: undefined })], assets);
      expect(laidOut.tags.map((t) => [t.type, t.parent, t.alt])).toEqual([['Document', null, undefined], ['Figure', 0, 'Logo']]);
      const items = laidOut.pages[0]!.items;
      const tagged = items.filter((i) => 'tag' in i && i.tag === 1);
      const decoration = items.filter((i) => 'artifact' in i && i.artifact === 'layout');
      expect(tagged).toHaveLength(1);
      expect(decoration).toHaveLength(1);
      const [figure] = tagged;
      const [art] = decoration;
      const bottom = (item: Item): number =>
        item.kind === 'png' ? item.y + item.height : item.kind === 'path' ? pathBounds(item.d, item.transform)!.maxY : NaN;
      expect(bottom(figure!)).toBeCloseTo(20 + H, 6);
      expect(bottom(art!)).toBeCloseTo(20 + 2 * H, 6);
    }
  });

  it('refuses any other valign, naming its path', async () => {
    for (const valign of ['up', 1, null, 'Top', '']) {
      const error = await errorOf(() => validateDocument(documentOf([p('Text'), logo('wide', { valign })])));
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details).toEqual({ path: 'content[1].valign' });
      expect(error.message).toContain('must be one of "top", "middle", "bottom"');
    }
    for (const valign of ['top', 'middle', 'bottom']) {
      expect(() => validateDocument(documentOf([p('Text'), logo('wide', { valign })]))).not.toThrow();
    }
  });

  it('without valign, writes the same bytes as before the option existed', async () => {
    const footer = { offset: 10, content: [grid({ columns: [{ width: 60 }, { fr: 1 }], cells: [[logo('wide', { decorative: true, alt: undefined }), p('Fuß')]] })] };
    const header = { offset: 10, content: [image({ asset: 'logo', maxWidth: 80, maxHeight: 20, alt: 'Kopf', align: 'right' })] };
    const content: Block[] = [
      logo('wide'),
      logo('drawing', { align: 'center' }),
      image({ asset: 'logo', maxWidth: 100, maxHeight: 60, alt: 'Logo', align: 'right' }),
      table({ columns: [{ width: 50 }, { auto: true }, { fr: 1 }], rows: [[logo('wide'), logo('bild'), p('Rechts')]] }),
      box([logo('drawing'), p('Im Kasten')], { inset: 4, stroke: { width: 0.5, color: '#000000' } }),
      placed({ x: 150, y: 120, width: 100, height: 40, content: [logo('tall', { align: 'right' })] }),
    ];
    const result = await render(documentOf(content, { header, footer, height: 400, margins: { top: 50, right: 20, bottom: 50, left: 20 } }), {
      fonts,
      assets: { ...assets, logo: { type: 'svg', data: svgAsset('logo.svg') } },
    });
    // Rendered by 0.4.0, before images had valign, from the same document, fonts and images; without the
    // version that wrote it, which every release changes.
    expect(pinnedHash(result.pdf)).toBe('5ea100d2f5ae53090d87b5c1453888300711ce12430bc8f042f8528c233b0c7d');
  });
});

/** The text of every deflated stream of a PDF. */
const streamsOf = (pdf: Uint8Array): string => {
  const text = Buffer.from(pdf).toString('latin1');
  const out: string[] = [];
  for (const m of text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      out.push(inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1'));
    } catch {
      // Not a deflated stream.
    }
  }
  return out.join('\n');
};
const count = (pdf: Uint8Array, token: string): number => Buffer.from(pdf).toString('latin1').split(token).length - 1;

describe('writer, images', () => {
  it('embeds the same PNG bytes once, however often and under however many names they are used', async () => {
    const twice = (await render(
      documentOf([image({ asset: 'a', maxWidth: 40, maxHeight: 20, alt: 'A' }), image({ asset: 'a', maxWidth: 80, maxHeight: 40, alt: 'A' }), image({ asset: 'b', maxWidth: 40, maxHeight: 20, alt: 'B' })]),
      { fonts, assets: { a: pngAsset(rgbPng), b: pngAsset(rgbPng.slice()) } },
    )).pdf;
    expect(count(twice, '/Subtype /Image')).toBe(1);
    const alpha = (await render(documentOf([image({ asset: 'a', maxWidth: 40, maxHeight: 20, alt: 'A' })]), { fonts, assets: { a: pngAsset(rgbaPng) } })).pdf;
    // The image and its soft mask.
    expect(count(alpha, '/Subtype /Image')).toBe(2);
    expect(count(alpha, '/SMask')).toBe(1);
  });

  it('draws paths with their transform, clip, fill rule and gradient, each state restored afterwards', async () => {
    const { pdf } = await render(documentOf([image({ asset: 'logo', maxWidth: 200, maxHeight: 100, alt: 'Logo' }), p('Danach')]), {
      fonts,
      assets: { logo: { type: 'svg', data: svgAsset('logo.svg') } },
    });
    const content = streamsOf(pdf);
    expect(content).toMatch(/ cm\n/);
    expect(content).toMatch(/W n\n/);
    expect(content).toMatch(/\/Sh\d+ scn\n/);
    expect(content).toMatch(/f\*\n/);
    expect(count(pdf, '/ShadingType 2')).toBeGreaterThanOrEqual(2);
    expect(count(pdf, '/ShadingType 3')).toBe(1);
    // Every q has its Q.
    expect(content.match(/^q$/gm)!.length).toBe(content.match(/^Q$/gm)!.length);
  });

  it('makes a gradient once per page when shapes use the same definition with the same transform', async () => {
    const drawing = (shapes: string): Assets[string] =>
      svgText(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>${shapes}</svg>`);
    const pdfOf = async (shapes: string): Promise<Uint8Array> =>
      (await render(documentOf([image({ asset: 'logo', maxWidth: 40, maxHeight: 20, alt: 'Logo' })]), { fonts, assets: { logo: drawing(shapes) } })).pdf;
    const same = '<rect width="10" height="10" fill="url(#g)" stroke="url(#g)"/>'.repeat(3);
    expect(count(await pdfOf(same), '/ShadingType 2')).toBe(1);
    // Another box gives another gradient space.
    expect(count(await pdfOf(`${same}<rect x="20" width="10" height="10" fill="url(#g)"/>`), '/ShadingType 2')).toBe(2);
  });

  it('counts the stops of every gradient it makes against maxGradientStops and refuses past it', async () => {
    const logo = svgText(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect width="40" height="20" fill="url(#g)"/></svg>',
    );
    const logos = (n: number): Block[] => Array.from({ length: n }, () => image({ asset: 'logo', maxWidth: 40, maxHeight: 20, alt: 'Logo' }));
    // Each placement has its own transform, so each makes its own 2-stop gradient.
    await expect(render(documentOf(logos(2)), { fonts, assets: { logo }, limits: { maxGradientStops: 4 } })).resolves.toBeDefined();
    const error = await errorOf(() => render(documentOf(logos(3)), { fonts, assets: { logo }, limits: { maxGradientStops: 4 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxGradientStops', value: 4, asset: 'logo' });
  });

  it('counts a footer logo once per page', async () => {
    const logo = svgText(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect width="40" height="20" fill="url(#g)"/></svg>',
    );
    const footer = { offset: 5, content: [image({ asset: 'logo', maxWidth: 20, maxHeight: 10, alt: 'Logo' })] };
    const page = { footer, margins: { top: 20, right: 20, bottom: 30, left: 20 } };
    const pages = (n: number): Block[] => Array.from({ length: n }, (_, i) => (i === 0 ? [p('Seite')] : [pageBreakBlock(), p('Seite')])).flat();
    const options = { fonts, assets: { logo }, limits: { maxGradientStops: 6 } };
    expect((await render(documentOf(pages(3), page), options)).pageCount).toBe(3);
    const error = await errorOf(() => render(documentOf(pages(4), page), options));
    expect(error.details).toEqual({ limit: 'maxGradientStops', value: 6, asset: 'logo' });
  });

  it('allows 20000 gradient stops by default', { timeout: 30_000 }, async () => {
    // The largest drawing the reader accepts: 7 uses of 258 stops, 1,806 per placement.
    const stops = Array.from({ length: 256 }, (_, i) => `<stop offset="${(i + 1) / 257}" stop-color="#0000${i.toString(16).padStart(2, '0')}"/>`).join('');
    const rects = Array.from({ length: 7 }, (_, i) => `<rect x="${i * 5}" width="5" height="10" fill="url(#g)"/>`).join('');
    const logo = svgText(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 35 10"><linearGradient id="g">${stops}</linearGradient>${rects}</svg>`);
    const logos = (n: number): Block[] => Array.from({ length: n }, () => image({ asset: 'logo', maxWidth: 35, maxHeight: 10, alt: 'Logo' }));
    // 11 placements: 19,866 stops; 12 would be 21,672.
    await expect(render(documentOf(logos(11)), { fonts, assets: { logo } })).resolves.toBeDefined();
    const error = await errorOf(() => render(documentOf(logos(12)), { fonts, assets: { logo } }));
    expect(error.details).toEqual({ limit: 'maxGradientStops', value: 20_000, asset: 'logo' });
  });

  it('allows 3000 gradients by default, however few stops each has', { timeout: 30_000 }, async () => {
    // One 2-stop gradient on 1,000 shapes with different boxes: 1,000 gradients and 2,000 stops per placement.
    const rects = Array.from({ length: 1_000 }, (_, i) => `<rect x="${i % 100}" y="${Math.floor(i / 100)}" width="${1 + (i % 7)}" height="1" fill="url(#g)"/>`).join('');
    const logo = svgText(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 10"><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>${rects}</svg>`,
    );
    const logos = (n: number): Block[] => Array.from({ length: n }, () => image({ asset: 'logo', maxWidth: 110, maxHeight: 10, alt: 'Logo' }));
    const accepted = await render(documentOf(logos(3)), { fonts, assets: { logo } });
    expect(count(accepted.pdf, '/ShadingType 2')).toBe(3_000);
    const error = await errorOf(() => render(documentOf(logos(4)), { fonts, assets: { logo } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxGradients', value: 3_000, asset: 'logo' });
  });

  it('takes maxGradients from the caller', async () => {
    const logo = svgText(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><radialGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient><rect width="40" height="20" fill="url(#g)"/></svg>',
    );
    const logos = (n: number): Block[] => Array.from({ length: n }, () => image({ asset: 'logo', maxWidth: 40, maxHeight: 20, alt: 'Logo' }));
    await expect(render(documentOf(logos(2)), { fonts, assets: { logo }, limits: { maxGradients: 2 } })).resolves.toBeDefined();
    const error = await errorOf(() => render(documentOf(logos(3)), { fonts, assets: { logo }, limits: { maxGradients: 2 } }));
    expect(error.details).toEqual({ limit: 'maxGradients', value: 2, asset: 'logo' });
  });

  it.each([
    ['NaN', Number.NaN],
    ['a string', 'abc'],
    ['a numeric string', '5'],
    ['an object', {}],
    ['a negative number', -5],
    ['a non-integer', 2.5],
    ['true', true],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('refuses %s as a gradient limit', async (_name, value) => {
    for (const key of ['maxGradientStops', 'maxGradients']) {
      const error = await errorOf(() => render(documentOf([p('Text')]), { fonts, limits: { [key]: value } as never }));
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details).toEqual({ path: `options.limits.${key}` });
    }
  });

  it('accepts 0 and leaves an undefined gradient limit at its default', async () => {
    await expect(render(documentOf([p('Text')]), { fonts, limits: { maxGradientStops: 0, maxGradients: 0 } })).resolves.toBeDefined();
    await expect(render(documentOf([p('Text')]), { fonts, limits: { maxGradientStops: undefined, maxGradients: undefined } })).resolves.toBeDefined();
  });

  it('counts the path and clip segments it writes against maxPathSegments and refuses past it', async () => {
    // One rect of 5 segments, clipped to the view box (5 more): 10 per placement.
    const logo = svgText('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#123456"/></svg>');
    const logos = (n: number): Block[] => Array.from({ length: n }, () => image({ asset: 'logo', maxWidth: 40, maxHeight: 20, alt: 'Logo' }));
    await expect(render(documentOf(logos(2)), { fonts, assets: { logo }, limits: { maxPathSegments: 20 } })).resolves.toBeDefined();
    const error = await errorOf(() => render(documentOf(logos(3)), { fonts, assets: { logo }, limits: { maxPathSegments: 29 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxPathSegments', value: 29, asset: 'logo' });
  });

  it('sets a clip shared by consecutive shapes once and counts it once', async () => {
    // Three rects of 5 segments, all clipped to the view box: 5 for the clip and 15 for the shapes.
    const logo = svgText(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="10" height="20" fill="#ff0000"/><rect x="10" width="10" height="20" fill="#00ff00" stroke="#000000"/><rect x="20" width="10" height="20" fill="#0000ff"/></svg>',
    );
    const doc = documentOf([image({ asset: 'logo', maxWidth: 40, maxHeight: 20, alt: 'Logo' })]);
    const { pdf } = await render(doc, { fonts, assets: { logo }, limits: { maxPathSegments: 20 } });
    const content = streamsOf(pdf);
    expect(content.match(/W n\n/g)).toHaveLength(1);
    expect(content.match(/^q$/gm)!.length).toBe(content.match(/^Q$/gm)!.length);
    // One graphics state for the clip, and one inside it for each shape.
    expect(content.match(/^q$/gm)).toHaveLength(4);
    const error = await errorOf(() => render(doc, { fonts, assets: { logo }, limits: { maxPathSegments: 19 } }));
    expect(error.details).toEqual({ limit: 'maxPathSegments', value: 19, asset: 'logo' });
  });

  it('sets the clip for each shape when the shapes have different transforms or clips', async () => {
    const logo = svgText(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><clipPath id="c"><rect width="15" height="20"/></clipPath><rect width="10" height="20" fill="#ff0000"/><rect width="10" height="20" fill="#00ff00" transform="translate(10 0)"/><rect x="20" width="10" height="20" fill="#0000ff" clip-path="url(#c)"/></svg>',
    );
    const { pdf } = await render(documentOf([image({ asset: 'logo', maxWidth: 40, maxHeight: 20, alt: 'Logo' })]), { fonts, assets: { logo } });
    // The view box for each of the three, and the clip path of the third.
    expect(streamsOf(pdf).match(/W n\n/g)).toHaveLength(4);
  });

  it('counts a footer logo once per page against maxPathSegments', async () => {
    const logo = svgText('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#123456"/></svg>');
    const footer = { offset: 5, content: [image({ asset: 'logo', maxWidth: 20, maxHeight: 10, alt: 'Logo' })] };
    const page = { footer, margins: { top: 20, right: 20, bottom: 30, left: 20 } };
    const pages = (n: number): Block[] => Array.from({ length: n }, (_, i) => (i === 0 ? [p('Seite')] : [pageBreakBlock(), p('Seite')])).flat();
    const options = { fonts, assets: { logo }, limits: { maxPathSegments: 30 } };
    expect((await render(documentOf(pages(3), page), options)).pageCount).toBe(3);
    const error = await errorOf(() => render(documentOf(pages(4), page), options));
    expect(error.details).toEqual({ limit: 'maxPathSegments', value: 30, asset: 'logo' });
  });

  it('allows 250000 path segments by default', { timeout: 60_000 }, async () => {
    // One path of 24,995 segments and the view box as its clip: 25,000 per placement.
    const d = `M0 0${' L1 1'.repeat(24_994)}`;
    const logo = svgText(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><path d="${d}" fill="none" stroke="#123456"/></svg>`);
    const logos = (n: number): Block[] => Array.from({ length: n }, () => image({ asset: 'logo', maxWidth: 10, maxHeight: 10, alt: 'Logo' }));
    await expect(render(documentOf(logos(10)), { fonts, assets: { logo } })).resolves.toBeDefined();
    const error = await errorOf(() => render(documentOf(logos(11)), { fonts, assets: { logo } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxPathSegments', value: 250_000, asset: 'logo' });
  });

  it('gives the same bytes for the same input', async () => {
    const make = async (): Promise<Uint8Array> =>
      (await render(documentOf([image({ asset: 'logo', maxWidth: 100, maxHeight: 50, alt: 'Logo' }), image({ asset: 'bild', maxWidth: 40, maxHeight: 20, alt: 'Bild' }), qr({ payload: 'ABC', size: 40, alt: 'Code' })]), {
        fonts,
        assets: { logo: { type: 'svg', data: svgAsset('logo.svg') }, bild: pngAsset(rgbaPng) },
      })).pdf;
    expect(Buffer.from(await make()).equals(Buffer.from(await make()))).toBe(true);
  });

  it('names the asset when the writer cannot decode a PNG', async () => {
    const laidOut: LaidOut = {
      pages: [{ width: 100, height: 100, items: [{ kind: 'png', x: 0, y: 0, width: 10, height: 10, data: rgbPng.subarray(0, 40), asset: 'kaputt', artifact: 'layout' }] }],
      tags: [{ id: 0, type: 'Document', parent: null, lang: 'de' }],
    };
    const error = await errorOf(() => new PdfkitWriter().write(laidOut, { title: 't', author: 'a', lang: 'de', creationDate: '2026-12-01', producer: 'p' }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'kaputt', reason: 'the PNG could not be decoded' });
  });
});

describe('render, images', () => {
  it('writes an RGB PNG, a transparent PNG with alt text and a decorative image as valid PDF/A', { timeout: 90_000 }, async () => {
    const result = await render(
      documentOf([
        image({ asset: 'foto', maxWidth: 120, maxHeight: 60, alt: 'Ein Farbverlauf' }),
        image({ asset: 'unterschrift', maxWidth: 120, maxHeight: 60, alt: 'Unterschrift von Erika Beispiel', align: 'center' }),
        image({ asset: 'foto', maxWidth: 40, maxHeight: 20, decorative: true, align: 'right' }),
      ]),
      { fonts, assets: { foto: pngAsset(rgbPng), unterschrift: pngAsset(rgbaPng) } },
    );
    await checkPdf(result.pdf);
  });

  it('writes an SVG with gradients, a clip path and transforms, in the flow and in a table cell, as valid PDF/A', { timeout: 90_000 }, async () => {
    const result = await render(
      documentOf([
        image({ asset: 'logo', maxWidth: 200, maxHeight: 100, alt: 'Logo der Beispiel Werkstatt' }),
        table({ columns: [{ width: 60 }, { fr: 1 }], rows: [[image({ asset: 'logo', maxWidth: 60, maxHeight: 30, alt: 'Logo klein' }), p('Beispiel Werkstatt')]] }),
      ]),
      { fonts, assets: { logo: { type: 'svg', data: svgAsset('logo.svg') } } },
    );
    await checkPdf(result.pdf);
  });

  it('writes a PNG and an SVG at the bottom and in the middle of a box of fixed height as valid PDF/A', { timeout: 90_000 }, async () => {
    const result = await render(
      documentOf([
        box([image({ asset: 'foto', maxWidth: mm(40), maxHeight: mm(20), alt: 'Ein Farbverlauf', valign: 'bottom', align: 'right' })], {
          stroke: { width: 0.5, color: '#000000' },
        }),
        grid({
          columns: [{ width: 60 }, { fr: 1 }],
          cells: [[image({ asset: 'logo', maxWidth: 60, maxHeight: 40, alt: 'Logo', valign: 'middle' }), p('Beispiel Werkstatt')]],
        }),
      ]),
      { fonts, assets: { foto: pngAsset(rgbPng), logo: { type: 'svg', data: svgAsset('logo.svg') } } },
    );
    await checkPdf(result.pdf);
  });

  it('writes a QR code and an image and a QR code in the footer as valid PDF/A', { timeout: 90_000 }, async () => {
    const footer = {
      offset: 10,
      content: [grid({ columns: [{ width: 60 }, { width: 60 }], cells: [[image({ asset: 'bild', maxWidth: 40, maxHeight: 20, alt: 'Logo' }), qr({ payload: 'https://example.org', size: 25, alt: 'Webseite' })]] })],
    };
    const result = await render(
      documentOf([p('Bitte scannen'), qr({ payload: 'https://example.org/l/ABC123', size: mm(30), alt: 'Link zur Bestellung' })], {
        footer,
        margins: { top: 20, right: 20, bottom: 50, left: 20 },
        height: 250,
      }),
      { fonts, assets: { bild: pngAsset(rgbaPng) } },
    );
    await checkPdf(result.pdf);
  });
});

describe('render, converted PNG', () => {
  /** A 16-bit RGBA, interlaced logo: rewritten as plain 8-bit RGBA before the writer sees it. */
  const logo16 = encodePng({
    width: 61,
    height: 37,
    colorType: 6,
    bitDepth: 16,
    interlace: true,
    pixel: (x, y) => [x * 1000, y * 1700, 40000, x < 30 ? 65535 : (x * 900 + y * 300) % 65536],
    filter: (row) => (row % 5) as 0 | 1 | 2 | 3 | 4,
  });
  const make = async (): Promise<Uint8Array> =>
    (
      await render(documentOf([image({ asset: 'logo', maxWidth: 120, maxHeight: 80, alt: 'Logo' })]), {
        fonts,
        assets: { logo: pngAsset(logo16) },
      })
    ).pdf;

  it('writes a 16-bit interlaced RGBA logo as valid PDF/A, the same bytes every time', { timeout: 90_000 }, async () => {
    const first = await make();
    expect(Buffer.from(first).equals(Buffer.from(await make()))).toBe(true);
    await checkPdf(first);
  });

  it('embeds the converted file once for two names of the same bytes', async () => {
    const pdf = (
      await render(documentOf([image({ asset: 'a', maxWidth: 40, maxHeight: 40, alt: 'A' }), image({ asset: 'b', maxWidth: 40, maxHeight: 40, alt: 'B' })]), {
        fonts,
        assets: { a: pngAsset(logo16), b: pngAsset(logo16.slice()) },
      })
    ).pdf;
    // The colour image and its alpha mask, once each.
    expect(count(pdf, '/Subtype /Image')).toBe(2);
  });
});

describe('render, footer logo', () => {
  it('writes a gradient logo in the footer of several pages as valid PDF/A, each page with its own gradients', { timeout: 90_000 }, async () => {
    const footer = { offset: 5, content: [image({ asset: 'logo', maxWidth: 60, maxHeight: 30, alt: 'Logo' })] };
    const content = Array.from({ length: 3 }, (_, i) => (i ? [pageBreakBlock(), p(`Seite ${i + 1}`)] : [p('Seite 1')])).flat();
    const result = await render(documentOf(content, { footer, margins: { top: 20, right: 20, bottom: 45, left: 20 } }), {
      fonts,
      assets: { logo: { type: 'svg', data: svgAsset('logo.svg') } },
    });
    expect(result.pageCount).toBe(3);
    // Three gradients in the logo, made again on each page.
    expect(count(result.pdf, '/ShadingType')).toBe(9);
    await checkPdf(result.pdf);
  });
});

describe('render, QR read-back', () => {
  /** Renders one QR code on a page, rasterises it at 150 dpi and decodes it again, or `null` without poppler. */
  const readBack = async (payload: string, ecc: 'L' | 'M' | 'Q' | 'H'): Promise<string | null> => {
    const { pdf } = await render(
      documentOf([qr({ payload, ecc, size: mm(30), alt: 'QR-Code' })], { width: 300, height: 300, margins: { top: 40, right: 40, bottom: 40, left: 40 } }),
      { fonts },
    );
    const png = await rasterize(pdf, 150);
    if (png === null) return null;
    const { width, height, data } = PNG.sync.read(Buffer.from(png));
    const code = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height);
    expect(code).not.toBeNull();
    return new TextDecoder().decode(Uint8Array.from(code!.binaryData));
  };

  it('reads back a short URL', { timeout: 30_000 }, async ({ skip }) => {
    const payload = 'https://example.org/l/ABC123';
    expect(need(await readBack(payload, 'M'), skip, 'pdftoppm')).toBe(payload);
  });

  it('reads back an EPC069-12 payment payload of 8 lines', { timeout: 30_000 }, async ({ skip }) => {
    const payload = ['BCD', '002', '1', 'SCT', 'BEISDEXXXXX', 'Beispiel Handwerk GmbH', 'DE00123456780000000000', 'EUR123.45'].join('\n');
    expect(need(await readBack(payload, 'M'), skip, 'pdftoppm')).toBe(payload);
  });
});
