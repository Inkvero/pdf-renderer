// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Masks in the written PDF: the soft mask's type, the grey of a luminance mask's content, the pixels that
// come out, and a masked drawing placed away from the page's corner.

import { PDFDict, PDFDocument as PdfLib, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { image, render } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import type { Block } from '../src/tree.ts';
import { need, rasterize } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

const { fonts } = basicFixture();
const NS = 'xmlns="http://www.w3.org/2000/svg"';

/** A black square masked by a mask of red content at half opacity, of the given type. */
const masked = (type: 'luminance' | 'alpha'): Uint8Array =>
  new TextEncoder().encode(
    `<svg ${NS} viewBox="0 0 100 100"><mask id="m" mask-type="${type}"><rect width="100" height="100" fill="#ff0000" fill-opacity="0.5"/></mask><rect width="100" height="100" fill="black" mask="url(#m)"/></svg>`,
  );

const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: 'Masks', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 200, height: 200, margins: { top: 0, right: 0, bottom: 0, left: 0 } },
  style: { font: 'Inter', size: 10 },
  content,
});

const renderOne = (type: 'luminance' | 'alpha', align: 'left' | 'right' = 'left'): Promise<{ pdf: Uint8Array }> =>
  render(documentOf([image({ asset: 'logo', maxWidth: 100, maxHeight: 100, alt: 'Logo', align })]), {
    fonts,
    assets: { logo: { type: 'svg', data: masked(type) } },
  });

/** The soft masks of the file: their `/S` and the content stream of the form each one points to. */
const softMasks = async (pdf: Uint8Array): Promise<{ type: string; content: string }[]> => {
  const doc = await PdfLib.load(pdf);
  const out: { type: string; content: string }[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Type')) !== PDFName.of('ExtGState')) continue;
    const mask = object.lookupMaybe(PDFName.of('SMask'), PDFDict);
    if (!mask || mask.get(PDFName.of('S')) === undefined) continue;
    const form = mask.lookup(PDFName.of('G')) as PDFRawStream;
    // pdfkit's own soft masks of gradients with stop opacity are grey groups; the masks of SVG are DeviceRGB.
    if (form.dict.lookup(PDFName.of('Group'), PDFDict).get(PDFName.of('CS')) !== PDFName.of('DeviceRGB')) continue;
    out.push({ type: String(mask.get(PDFName.of('S'))), content: new TextDecoder('latin1').decode(decodePDFRawStream(form).decode()) });
  }
  return out;
};

/** The grey value of the page rasterised at 72 dpi at a point, or `null` without poppler. */
const pixel = async (pdf: Uint8Array, x: number, y: number): Promise<number | null> => {
  const png = await rasterize(pdf, 72);
  if (png === null) return null;
  const { width, data } = PNG.sync.read(Buffer.from(png));
  return data[(y * width + x) * 4]!;
};

describe('masks in the written PDF', () => {
  it('writes a luminance mask as /S /Luminosity with its content in grey', async () => {
    const masks = await softMasks((await renderOne('luminance')).pdf);
    expect(masks.map((m) => m.type)).toEqual(['/Luminosity']);
    // Red is 0.2125 of white: #363636, written as 54/255 in each channel.
    expect(masks[0]!.content).toMatch(/0\.21176\d* 0\.21176\d* 0\.21176\d* scn/);
    expect(masks[0]!.content).not.toMatch(/\b1 0 0 scn/);
  });

  it('writes an alpha mask as /S /Alpha with its content as it is', async () => {
    const masks = await softMasks((await renderOne('alpha')).pdf);
    expect(masks.map((m) => m.type)).toEqual(['/Alpha']);
    expect(masks[0]!.content).toMatch(/\b1 0 0 scn/);
  });

  it('shows black through a luminance mask by the grey of its content, and through an alpha mask by its opacity', { timeout: 30_000 }, async ({ skip }) => {
    // Luminance: 0.2125 x 0.5 of black over white leaves 255 x (1 - 0.106) = 228. Alpha: half of black, 128.
    expect(need(await pixel((await renderOne('luminance')).pdf, 50, 50), skip, 'pdftoppm')).toBeGreaterThanOrEqual(225);
    expect(need(await pixel((await renderOne('luminance')).pdf, 50, 50), skip, 'pdftoppm')).toBeLessThanOrEqual(231);
    const alpha = need(await pixel((await renderOne('alpha')).pdf, 50, 50), skip, 'pdftoppm');
    expect(alpha).toBeGreaterThanOrEqual(124);
    expect(alpha).toBeLessThanOrEqual(131);
  });

  it('moves the mask with the drawing where it is placed', { timeout: 30_000 }, async ({ skip }) => {
    // The drawing placed 100 pt to the right: its mask must be there too, not at the corner of the page.
    const { pdf } = await renderOne('alpha', 'right');
    expect(need(await pixel(pdf, 150, 50), skip, 'pdftoppm')).toBeLessThanOrEqual(131);
    expect(await pixel(pdf, 50, 50)).toBe(255);
  });
});
