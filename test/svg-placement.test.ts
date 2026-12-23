// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The numbers an SVG drawing puts into the PDF once it is placed: the placement scale composed with the
// drawing's own transforms must stay within what PDF/A allows (ISO 19005-2, 6.1.13), or the drawing is
// refused.

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { box, image, paragraph, placed, qr, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import type { Block } from '../src/tree.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { encodePng } from './support/png.ts';

type Assets = NonNullable<RenderOptions['assets']>;

const { fonts } = basicFixture();

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const REASON = 'the drawing is too large or too small for the place it is drawn';
/** The largest integer PDF/A allows (ISO 19005-2, 6.1.13); pdfkit writes a whole number without a decimal point. */
const PDF_A_MAX_INTEGER = 2_147_483_647;
/** The bound the renderer puts on every composed number of a placed drawing. */
const BOUND = 1e9;

/** A page of `size` by `size` points without margins, holding `content`. */
const documentOf = (content: Block[], size = 14_400): DocumentNode => ({
  meta: { title: 'Logos', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
  page: { width: size, height: size, margins: { top: 0, right: 0, bottom: 0, left: 0 } },
  style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 },
  content,
});

const svgAsset = (text: string): Assets => ({ logo: { type: 'svg', data: new TextEncoder().encode(text) } });
const logo = (size: number): Block => image({ asset: 'logo', maxWidth: size, maxHeight: size, alt: 'Logo' });

const errorOf = async (fn: () => Promise<unknown>): Promise<RenderError> => {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** Strings removed, so that only operands and operators are left. */
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)/g;
const numbersIn = (content: string): number[] =>
  (content.replace(/<[0-9A-Fa-f\s]*>/g, ' ').replace(/\((?:\\.|[^\\)])*\)/g, ' ').match(NUMBER) ?? []).map(Number);

/** Every number of a PDF object, nested arrays and dictionaries included. */
const numbersOf = (value: unknown, out: number[] = []): number[] => {
  if (value instanceof PDFNumber) out.push(value.asNumber());
  else if (value instanceof PDFArray) for (const item of value.asArray()) numbersOf(item, out);
  else if (value instanceof PDFDict) for (const [, item] of value.entries()) numbersOf(item, out);
  return out;
};

/**
 * The numbers of the page content streams and of the pattern objects (their `/Matrix` and their shadings'
 * `/Coords`), inflated and read with pdf-lib.
 */
const writtenNumbers = async (pdf: Uint8Array): Promise<{ content: number[]; patterns: number[] }> => {
  const doc = await PDFDocument.load(pdf);
  const content: number[] = [];
  const patterns: number[] = [];
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
    for (const stream of streams) {
      if (!(stream instanceof PDFRawStream)) throw new Error('expected a content stream');
      content.push(...numbersIn(new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode())));
    }
    const resources = page.node.Resources();
    const patternDict = resources?.lookupMaybe(PDFName.of('Pattern'), PDFDict);
    for (const [, ref] of patternDict?.entries() ?? []) {
      const pattern = doc.context.lookup(ref, PDFDict);
      numbersOf(pattern.get(PDFName.of('Matrix')), patterns);
      const shading = pattern.lookupMaybe(PDFName.of('Shading'), PDFDict);
      if (shading) numbersOf(shading.get(PDFName.of('Coords')), patterns);
    }
  }
  return { content, patterns };
};

const largest = (numbers: number[]): number => Math.max(0, ...numbers.map(Math.abs));

describe('placing an SVG whose composed numbers leave the range PDF/A allows', () => {
  it('refuses a tiny drawing with a far translation placed 467 pt wide', async () => {
    const svg = `<svg ${NS} viewBox="0 0 0.01 0.01"><g transform="translate(-9999999 -9999999)"><rect x="9999999" y="9999999" width="0.01" height="0.01"/></g></svg>`;
    const error = await errorOf(() => render(documentOf([logo(467)], 600), { fonts, assets: svgAsset(svg) }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'logo', reason: REASON, path: 'content[0]' });
  });

  it('refuses a gradient scaled by 9,999,999 placed at 400 pt, and renders it at 100 pt', async () => {
    const svg = `<svg ${NS} viewBox="0 0 1 1"><defs><linearGradient id="g" gradientTransform="scale(9999999)"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect width="1" height="1" fill="url(#g)"/></svg>`;
    const error = await errorOf(() => render(documentOf([paragraph(['Logo']), logo(400)], 600), { fonts, assets: svgAsset(svg) }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'logo', reason: REASON, path: 'content[1]' });

    const small = await render(documentOf([logo(100)], 600), { fonts, assets: svgAsset(svg) });
    const { patterns } = await writtenNumbers(small.pdf);
    expect(largest(patterns)).toBeGreaterThan(9e8);
    expect(largest(patterns)).toBeLessThanOrEqual(BOUND + 600);
  });

  it('refuses the drawing in a header too, naming the image block', async () => {
    const svg = `<svg ${NS} viewBox="0 0 0.01 0.01"><g transform="translate(5000000 0)"><rect width="0.01" height="0.01"/></g></svg>`;
    const doc = documentOf([paragraph(['Text'])], 600);
    doc.page.margins.top = 100;
    doc.page.header = { offset: 10, content: [logo(80)] };
    const error = await errorOf(() => render(doc, { fonts, assets: svgAsset(svg) }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'logo', reason: REASON, path: 'page.header.content[0]' });
  });

  it('writes the largest composed values it accepts as valid PDF/A, and refuses a value just beyond', { timeout: 120_000 }, async () => {
    // A view box 1 unit wide placed 100 pt wide: a translation of 10,000,000 becomes 1,000,000,000 in the
    // item transform, and a gradient scaled and moved by 10,000,000 gives a pattern matrix of the same size.
    const svg = `<svg ${NS} viewBox="0 0 1 1">
      <defs><linearGradient id="g" gradientTransform="matrix(10000000 0 0 10000000 -10000000 -10000000)"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>
      <rect width="1" height="1" fill="url(#g)"/>
      <g transform="translate(10000000 10000000)"><rect width="0.5" height="0.5" fill="#123456"/></g>
    </svg>`;
    const result = await render(documentOf([logo(100)], 200), { fonts, assets: svgAsset(svg) });
    const { content, patterns } = await writtenNumbers(result.pdf);
    expect(largest(content)).toBe(BOUND);
    expect(largest(patterns)).toBeGreaterThanOrEqual(BOUND);
    expect(largest(patterns)).toBeLessThanOrEqual(BOUND + 200);
    await checkPdf(result.pdf);

    const error = await errorOf(() => render(documentOf([logo(100.001)], 200), { fonts, assets: svgAsset(svg) }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'logo', reason: REASON, path: 'content[0]' });
  });

  it('checks the placement with the vertical offset of valign composed in', async () => {
    // A view box 1 by 0.5 placed in 100 by 100: scale 100, 50 pt high, 50 pt of room below it. The translation
    // of 10,000,000 becomes exactly the bound at the top, and passes it once the image is moved down.
    const svg = `<svg ${NS} viewBox="0 0 1 0.5"><rect width="1" height="0.5" fill="#123456"/><g transform="translate(0 10000000)"><rect width="0.5" height="0.5"/></g></svg>`;
    const box = (valign?: 'top' | 'middle' | 'bottom'): Block =>
      image({ asset: 'logo', maxWidth: 100, maxHeight: 100, alt: 'Logo', ...(valign ? { valign } : {}) });
    for (const valign of [undefined, 'top'] as const) {
      const result = await render(documentOf([box(valign)], 200), { fonts, assets: svgAsset(svg) });
      expect(largest((await writtenNumbers(result.pdf)).content)).toBe(BOUND);
    }
    for (const valign of ['middle', 'bottom'] as const) {
      const error = await errorOf(() => render(documentOf([box(valign)], 200), { fonts, assets: svgAsset(svg) }));
      expect(error.code).toBe('ASSET_INVALID');
      expect(error.details).toEqual({ asset: 'logo', reason: REASON, path: 'content[0]' });
    }
  });

  it('renders ordinary logos with large but sane transforms as valid PDF/A', { timeout: 360_000 }, async () => {
    const svg = `<svg ${NS} viewBox="0 0 200 100">
      <defs><linearGradient id="g" gradientTransform="scale(100)"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>
      <g transform="translate(-5000 -3000)"><rect x="5000" y="3000" width="200" height="100" fill="url(#g)"/></g>
      <g transform="translate(4000 2000) scale(2)"><circle cx="-1950" cy="-975" r="20" fill="#00ff00"/></g>
    </svg>`;
    for (const size of [1, 100, 467, 14_400]) {
      const result = await render(documentOf([logo(size)]), { fonts, assets: svgAsset(svg) });
      const { content, patterns } = await writtenNumbers(result.pdf);
      expect(largest([...content, ...patterns])).toBeLessThan(BOUND);
      await checkPdf(result.pdf);
    }
  });
});

describe('a sweep of drawings at the number cap, placed in boxes from 1 to 14,400 pt', () => {
  const CAP = 10_000_000;
  const gradient = (attrs: string, kind = 'linearGradient'): string =>
    `<defs><${kind} id="g" ${attrs}><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></${kind}></defs>`;
  const SWEEP: [string, string][] = [
    ['translate', `<svg ${NS} viewBox="0 0 1 1"><g transform="translate(${CAP} ${CAP})"><rect width="1" height="1"/></g></svg>`],
    ['negative translate in a tiny view box', `<svg ${NS} viewBox="0 0 0.01 0.01"><g transform="translate(-${CAP - 1} -${CAP - 1})"><rect x="${CAP - 1}" y="${CAP - 1}" width="0.01" height="0.01"/></g></svg>`],
    ['scale', `<svg ${NS} viewBox="0 0 1 1"><g transform="scale(${CAP})"><rect width="1" height="1"/></g></svg>`],
    ['matrix', `<svg ${NS} viewBox="0 0 0.01 0.01"><g transform="matrix(${CAP} ${CAP} -${CAP} ${CAP} ${CAP} -${CAP})"><rect width="1" height="1"/></g></svg>`],
    ['rotate about a far centre', `<svg ${NS} viewBox="0 0 1 1"><g transform="rotate(30 4000000 4000000)"><rect width="1" height="1"/></g></svg>`],
    ['gradientTransform scale', `<svg ${NS} viewBox="0 0 1 1">${gradient(`gradientTransform="scale(${CAP})"`)}<rect width="1" height="1" fill="url(#g)"/></svg>`],
    ['gradientTransform translate', `<svg ${NS} viewBox="0 0 0.01 0.01">${gradient(`gradientTransform="translate(${CAP} -${CAP})"`)}<rect width="0.01" height="0.01" fill="url(#g)"/></svg>`],
    [
      'userSpaceOnUse coordinates at the cap',
      `<svg ${NS} viewBox="0 0 1 1">${gradient(`gradientUnits="userSpaceOnUse" x1="-${CAP}" y1="-${CAP}" x2="${CAP}" y2="${CAP}"`)}<rect width="1" height="1" fill="url(#g)"/></svg>`,
    ],
    [
      'a radial gradient radius at the cap',
      `<svg ${NS} viewBox="0 0 1 1">${gradient(`gradientUnits="userSpaceOnUse" cx="${CAP}" cy="-${CAP}" r="${CAP}"`, 'radialGradient')}<rect width="1" height="1" fill="url(#g)"/></svg>`,
    ],
    [
      'a bounding-box gradient on a shape at the cap',
      `<svg ${NS} viewBox="0 0 1 1">${gradient(`gradientTransform="scale(${CAP})"`)}<rect x="-${CAP}" width="${CAP}" height="${CAP}" fill="url(#g)"/></svg>`,
    ],
    [
      'a clip path with coordinates at the cap',
      `<svg ${NS} viewBox="0 0 1 1"><clipPath id="c"><rect x="-${CAP}" y="-${CAP}" width="${CAP}" height="${CAP}"/></clipPath><g clip-path="url(#c)"><rect x="-${CAP}" y="-${CAP}" width="${CAP}" height="${CAP}"/></g></svg>`,
    ],
    ['a stroke width at the cap', `<svg ${NS} viewBox="0 0 1 1"><path d="M 0 0 L 1 1" stroke="#000000" stroke-width="${CAP}"/></svg>`],
  ];
  const BOXES = [1, 100, 467, 14_400];

  it('renders or refuses every case with a typed error, and every number written stays within the bound', { timeout: 120_000 }, async () => {
    let rendered = 0;
    let refused = 0;
    for (const [name, svg] of SWEEP) {
      for (const size of BOXES) {
        let result: Awaited<ReturnType<typeof render>> | undefined;
        try {
          result = await render(documentOf([logo(size)]), { fonts, assets: svgAsset(svg) });
        } catch (error) {
          expect(error, `${name} at ${size} pt`).toBeInstanceOf(RenderError);
          const e = error as RenderError;
          expect(e.code, `${name} at ${size} pt: ${e.message}`).toBe('ASSET_INVALID');
          expect(e.details.asset).toBe('logo');
          refused += 1;
          continue;
        }
        const { content, patterns } = await writtenNumbers(result.pdf);
        // The composed numbers are bounded; what the page position adds is at most the page size.
        expect(largest(content), `${name} at ${size} pt`).toBeLessThanOrEqual(BOUND + 2 * 14_400);
        expect(largest(patterns), `${name} at ${size} pt`).toBeLessThanOrEqual(BOUND + 2 * 14_400);
        expect(largest([...content, ...patterns])).toBeLessThan(PDF_A_MAX_INTEGER);
        rendered += 1;
      }
    }
    expect(rendered + refused).toBe(SWEEP.length * BOXES.length);
    expect(rendered).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });
});

describe('other blocks that compose caller numbers', () => {
  it('write only numbers far inside the PDF/A range at the largest lengths the document allows', async () => {
    const png = encodePng({ width: 1, height: 1, colorType: 2, pixel: () => [10, 20, 30] });
    const content: Block[] = [
      image({ asset: 'pixel', maxWidth: 14_400, maxHeight: 14_400, alt: 'Pixel' }),
      box([paragraph(['Rahmen'])], { stroke: { width: 14_400, color: '#000000' }, radius: 14_400, inset: 14_400 / 3 }),
      qr({ payload: 'https://example.org', size: 14_400, alt: 'QR' }),
      placed({ x: -14_400, y: 14_400, width: 14_400, height: 14_400, pages: 'all', content: [qr({ payload: 'x', size: 14_400, alt: 'QR' })] }),
      placed({ x: 14_400, y: -14_400, width: 14_400, height: 14_400, content: [image({ asset: 'pixel', maxWidth: 14_400, maxHeight: 14_400, alt: 'Pixel' })] }),
    ];
    const result = await render(documentOf(content), { fonts, assets: { pixel: { type: 'png', data: png } } });
    const { content: numbers } = await writtenNumbers(result.pdf);
    expect(largest(numbers)).toBeLessThanOrEqual(4 * 14_400);
  });
});
