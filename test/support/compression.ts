// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Documents that make the writer compress every kind of stream it writes: page content, form XObjects,
// every face of the test fonts, ToUnicode maps, the colour profile, and PNGs on every path (embedded as
// they are, split into colour and alpha, palette with alpha, and rewritten first).

import { inflateSync } from 'node:zlib';
import { loadFonts } from '../../examples/files.ts';
import { form } from '../../examples/form.ts';
import { invoice } from '../../examples/invoice.ts';
import { letter } from '../../examples/letter.ts';
import type { DocumentNode, RenderOptions } from '../../src/index.ts';
import { basicFixture, loadFont } from './fixtures.ts';
import { encodePng, encodeTwoValuedPng } from './png.ts';

export interface Sample {
  name: string;
  document: DocumentNode;
  options: RenderOptions;
}

/** The fixture `basic` and the three examples. */
export function samples(): Sample[] {
  const fixture = basicFixture();
  const fonts = loadFonts();
  return [
    { name: 'basic', document: fixture.document, options: { fonts: fixture.fonts } },
    ...[letter, invoice, form].map((build) => {
      const { document, assets } = build();
      return { name: build.name, document, options: { fonts, assets } };
    }),
  ];
}

/** The one-page form `copies` times, a page break between the copies. */
export function longForm(copies = 112): Sample {
  const { document, assets } = form();
  const content: DocumentNode['content'] = [];
  for (let i = 0; i < copies; i += 1) {
    if (i > 0) content.push({ type: 'pageBreak' });
    content.push(...document.content);
  }
  return {
    name: `form-${copies}`,
    document: { ...document, content },
    options: { fonts: loadFonts(), assets, limits: { maxItems: 200_000 }, timeoutMs: 600_000 },
  };
}

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const svg = (body: string): Uint8Array => new TextEncoder().encode(`<svg ${NS} viewBox="0 0 100 50">${body}</svg>`);

/** The test fonts that are static faces, each under a family of its own. */
const FACES = [
  'Inter-Regular.ttf',
  'Inter-Italic.ttf',
  'Inter-SemiBold.ttf',
  'Inter-Bold.ttf',
  'Inter-BoldItalic.ttf',
  'DejaVuSansMono.ttf',
] as const;

/**
 * One page with text in every static face of the test fonts, drawings with transparency, a soft mask and a
 * gradient, and a PNG of every kind the writer handles differently. `variant` changes the text, so that
 * documents made with different variants have different bytes.
 */
export function everyKind(variant = 0): Sample {
  const fonts = FACES.map((file) => ({ family: file.replace('.ttf', ''), weight: 400 as const, style: 'normal' as const, data: loadFont(file) }));
  const PALETTE: [number, number, number][] = [
    [255, 0, 0],
    [0, 160, 0],
    [0, 0, 255],
  ];
  const png = {
    rgb: encodePng({ width: 24, height: 12, colorType: 2, pixel: (x, y) => [x * 10, y * 20, 128] }),
    rgba: encodePng({ width: 24, height: 12, colorType: 6, pixel: (x, y) => [200, 20, 20, (x * 9 + y * 5) % 256] }),
    greyAlpha: encodePng({ width: 24, height: 12, colorType: 4, pixel: (x, y) => [x * 10, y * 20] }),
    paletteAlpha: encodePng({ width: 24, height: 12, colorType: 3, palette: PALETTE, trns: [0, 128], pixel: (x) => [x % 3] }),
    palette: encodePng({ width: 24, height: 12, colorType: 3, bitDepth: 4, palette: PALETTE, pixel: (x, y) => [(x + y) % 3] }),
    interlaced: encodePng({ width: 24, height: 12, colorType: 2, interlace: true, pixel: (x, y) => [x * 10, 255 - y * 20, 60] }),
    deep: encodePng({ width: 24, height: 12, colorType: 2, bitDepth: 16, pixel: (x, y) => [x * 2000, y * 4000, 30000] }),
    colourKey: encodePng({ width: 24, height: 12, colorType: 2, trns: [0, 0, 0, 0, 0, 0], pixel: (x) => (x % 4 ? [10, 120, 200] : [0, 0, 0]) }),
  };
  const document: DocumentNode = {
    meta: { title: `Alle Arten ${variant}`, author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
    page: { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
    style: { font: fonts[0]!.family, size: 10 },
    content: [
      ...fonts.map((font) => ({
        type: 'paragraph' as const,
        content: [{ text: `${font.family} ${variant}: äöüß € ğşıİ čćđšž, Ölkännchen und Straßenbahn.`, font: font.family }],
      })),
      ...Object.keys(png).map((asset) => ({ type: 'image' as const, asset, maxWidth: 48, maxHeight: 24, alt: asset })),
      { type: 'image', asset: 'drawing', maxWidth: 200, maxHeight: 100, alt: 'Zeichnung' },
    ],
  };
  const drawing = svg(
    '<linearGradient id="g"><stop offset="0" stop-color="#0000ff"/><stop offset="1" stop-color="#00ff00" stop-opacity="0.2"/></linearGradient>' +
      '<mask id="m"><rect width="100" height="25" fill="white"/></mask>' +
      `<g opacity="0.5"><circle cx="${40 + variant}" cy="25" r="20" fill="red"/><circle cx="60" cy="25" r="20" fill="red"/></g>` +
      '<rect width="80" height="40" fill="url(#g)" mask="url(#m)"/>',
  );
  const assets: NonNullable<RenderOptions['assets']> = { drawing: { type: 'svg', data: drawing } };
  for (const [name, data] of Object.entries(png)) assets[name] = { type: 'png', data };
  return { name: `every-kind-${variant}`, document, options: { fonts, assets } };
}

/** One page with a 2048 by 2048 two-valued image the writer embeds as it is: RGBA, or a palette with transparency. */
export function largeImage(kind: 'rgba' | 'indexed'): Sample {
  const fonts = loadFonts();
  const document: DocumentNode = {
    meta: { title: `Bild ${kind}`, author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
    page: { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
    style: { font: 'Inter', size: 10 },
    content: [{ type: 'image', asset: 'picture', maxWidth: 400, maxHeight: 400, alt: 'Bild' }],
  };
  return {
    name: `large-${kind}`,
    document,
    options: { fonts, assets: { picture: { type: 'png', data: encodeTwoValuedPng(2048, 2048, kind) } }, timeoutMs: 600_000 },
  };
}

/** An indirect object of a PDF: its dictionary and, for a stream, its raw bytes. */
export interface PdfObject {
  id: number;
  dict: string;
  stream: Buffer | null;
}

/** The indirect objects of a PDF the writer wrote (no object streams, one object per `obj` ... `endobj`). */
export function objectsOf(pdf: Uint8Array): PdfObject[] {
  const text = Buffer.from(pdf).toString('latin1');
  const objects: PdfObject[] = [];
  const start = /(\d+) 0 obj\n/g;
  let match: RegExpExecArray | null;
  while ((match = start.exec(text))) {
    const at = match.index + match[0].length;
    const end = text.indexOf('\nendobj', at);
    const body = text.slice(at, end);
    const s = body.startsWith('<<') ? body.indexOf('>>\nstream\n') : -1;
    if (s >= 0) {
      const dict = body.slice(0, s + 2);
      const length = Number(/\/Length (\d+)/.exec(dict)![1]);
      const from = at + s + '>>\nstream\n'.length;
      objects.push({ id: Number(match[1]), dict, stream: Buffer.from(text.slice(from, from + length), 'latin1') });
    } else {
      objects.push({ id: Number(match[1]), dict: body, stream: null });
    }
    start.lastIndex = end;
  }
  return objects;
}

/** The contents of every Flate stream of a PDF, inflated. */
export const inflatedStreams = (pdf: Uint8Array): Buffer[] =>
  objectsOf(pdf)
    .filter((o) => o.stream && o.dict.includes('/Filter /FlateDecode'))
    .map((o) => inflateSync(o.stream!));
