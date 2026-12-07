// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Transparency in the written PDF: shape opacity through ExtGStates, gradient stop opacity, and groups as
// transparency group form XObjects. Every output is checked as PDF/A-2a.

import PDFDocument from 'pdfkit';
import { PDFArray, PDFDict, PDFDocument as PdfLib, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { image, paragraph, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { GROUP_COST, MASK_COST, SOFT_MASK_COST, SOFT_MASK_STOP_COST, countItems, translate } from '../src/layout/items.ts';
import type { GroupShape, Item, LaidOut, PathShape } from '../src/layout/items.ts';
import { Transparency } from '../src/transparency.ts';
import { PdfkitWriter } from '../src/writer-pdfkit.ts';
import type { Block } from '../src/tree.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

const { fonts } = basicFixture();
const NS = 'xmlns="http://www.w3.org/2000/svg"';

/** Drawings with every kind of transparency the reader accepts. */
const DRAWINGS: Record<string, string> = {
  fillOpacity: `<svg ${NS} viewBox="0 0 100 50"><rect width="60" height="40" fill="red" fill-opacity="0.5"/><circle cx="60" cy="25" r="20" fill="blue" opacity="0.4"/></svg>`,
  strokeOpacity: `<svg ${NS} viewBox="0 0 100 50"><path d="M 5 5 L 95 45" stroke="green" stroke-width="6" stroke-opacity="0.3"/></svg>`,
  stopOpacity: `<svg ${NS} viewBox="0 0 100 50"><linearGradient id="g"><stop offset="0" stop-color="#0000ff"/><stop offset="1" stop-color="#0000ff" stop-opacity="0"/></linearGradient><radialGradient id="r"><stop offset="0" stop-color="red" stop-opacity="0.8"/><stop offset="1" stop-color="yellow" stop-opacity="0.1"/></radialGradient><rect width="100" height="50" fill="url(#g)"/><circle cx="50" cy="25" r="20" fill="url(#r)" stroke="url(#g)"/></svg>`,
  group: `<svg ${NS} viewBox="0 0 100 50"><g opacity="0.5"><circle cx="40" cy="25" r="20" fill="red"/><circle cx="60" cy="25" r="20" fill="red"/></g><rect x="10" y="10" width="30" height="30" fill="yellow" stroke="black" stroke-width="4" opacity="0.6"/></svg>`,
  nested: `<svg ${NS} viewBox="0 0 100 50"><g opacity="0.8" transform="rotate(10 50 25)"><linearGradient id="g"><stop offset="0" stop-color="#0000ff"/><stop offset="1" stop-color="#00ff00" stop-opacity="0.2"/></linearGradient><rect width="80" height="40" fill="url(#g)"/><g opacity="0.5" clip-path="url(#c)"><clipPath id="c"><rect x="20" width="60" height="50"/></clipPath><circle cx="40" cy="25" r="20" fill="red"/><circle cx="60" cy="25" r="20" fill="red"/></g></g></svg>`,
  luminanceMask: `<svg ${NS} viewBox="0 0 100 50"><linearGradient id="g"><stop offset="0" stop-color="white"/><stop offset="1" stop-color="#3060f0" stop-opacity="0.2"/></linearGradient><mask id="m" fill="white"><rect width="100" height="25" fill="url(#g)"/><g opacity="0.5"><circle cx="70" cy="30" r="15"/><circle cx="80" cy="30" r="15" fill="#ff8000"/></g></mask><g mask="url(#m)" transform="rotate(5 50 25)"><rect width="100" height="50" fill="#c00000"/><circle cx="30" cy="25" r="20" fill="navy" opacity="0.5"/></g></svg>`,
  alphaMask: `<svg ${NS} viewBox="0 0 100 50"><mask id="m" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="80" height="50"><path d="M 0 0 L 100 50 L 0 50 Z" fill="#123456" fill-opacity="0.7"/></mask><defs><g id="pair"><rect width="60" height="40" fill="teal"/><rect x="30" y="10" width="60" height="40" fill="#ffa500"/></g></defs><use href="#pair" mask="url(#m)" opacity="0.8"/><rect x="5" y="5" width="20" height="20" fill="black" stroke="red" mask="url(#m)"/></svg>`,
  useAndStyle:`<svg ${NS} viewBox="0 0 100 50"><style>.a { fill: #c00000; opacity: 0.5 } #b { stroke: navy; stroke-width: 3 }</style><defs><g id="pair"><circle cx="20" cy="25" r="15"/><circle cx="35" cy="25" r="15"/></g><symbol id="s"><rect width="20" height="20" class="a"/></symbol></defs><use href="#pair" class="a"/><use href="#pair" x="45" id="b" fill="teal" opacity="0.7"/><use href="#s" x="70" y="5"/></svg>`,
};

type Assets = NonNullable<RenderOptions['assets']>;
const assets: Assets = Object.fromEntries(
  Object.entries(DRAWINGS).map(([name, text]) => [name, { type: 'svg', data: new TextEncoder().encode(text) }]),
);

const documentOf = (content: Block[], extra: Partial<DocumentNode> = {}): DocumentNode => ({
  meta: { title: 'Transparency', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 400, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
  style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 4 },
  content,
  ...extra,
});

const logos = (decorative: boolean): Block[] =>
  Object.keys(DRAWINGS).flatMap((name) => [
    paragraph([name]),
    image({ asset: name, maxWidth: 300, maxHeight: 120, ...(decorative ? { decorative: true } : { alt: name }) }),
  ]);

/** Every key and value name of the indirect objects of the file, and the form XObjects with their groups. */
const inspect = async (pdf: Uint8Array): Promise<{ names: Set<string>; groups: string[]; content: string }> => {
  const doc = await PdfLib.load(pdf);
  const names = new Set<string>();
  const groups: string[] = [];
  const visit = (value: unknown): void => {
    if (value instanceof PDFName) names.add(value.decodeText());
    else if (value instanceof PDFArray) for (const item of value.asArray()) visit(item);
    else if (value instanceof PDFDict) {
      for (const [key, item] of value.entries()) {
        names.add(key.decodeText());
        visit(item);
      }
    }
  };
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream) {
      visit(object.dict);
      if (object.dict.get(PDFName.of('Subtype')) === PDFName.of('Form')) {
        const group = object.dict.lookupMaybe(PDFName.of('Group'), PDFDict);
        if (group) groups.push(`${group.get(PDFName.of('S'))} ${group.get(PDFName.of('CS'))}`);
      }
    } else visit(object);
  }
  let content = '';
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
    for (const stream of streams) content += new TextDecoder('latin1').decode(decodePDFRawStream(stream as PDFRawStream).decode());
  }
  return { names, groups, content };
};

describe('transparency in the written PDF', () => {
  it('writes figures with transparency as valid PDF/A-2a, the same bytes every time', { timeout: 120_000 }, async () => {
    const first = await render(documentOf(logos(false)), { fonts, assets });
    const second = await render(documentOf(logos(false)), { fonts, assets });
    expect(second.sha256).toBe(first.sha256);
    const { names, groups, content } = await inspect(first.pdf);
    // Groups as isolated transparency groups in DeviceRGB, painted from the page; no blend mode or transfer function.
    expect(groups.length).toBeGreaterThanOrEqual(5);
    for (const group of groups.filter((g) => g.startsWith('/Transparency /DeviceRGB'))) expect(group).toBe('/Transparency /DeviceRGB');
    expect(names.has('BM')).toBe(false);
    expect(names.has('TR')).toBe(false);
    expect(names.has('SMask')).toBe(true);
    expect(content).toMatch(/\/Eg\d+ gs \/Xg\d+ Do/);
    // The marked content of a figure wraps the painting of the form.
    expect(content).toMatch(/\/Figure <<\s*\/MCID \d+\s*>> BDC[^]*?\/Xg1 Do[^]*?EMC/);
    await checkPdf(first.pdf);
  });

  it('writes transparency in artifacts and in a header repeated on every page as valid PDF/A-2a', { timeout: 120_000 }, async () => {
    const header = { content: [image({ asset: 'group', maxWidth: 40, maxHeight: 10, decorative: true })] };
    const base = documentOf([...logos(true), ...logos(false)]);
    const doc = { ...base, page: { ...base.page, margins: { ...base.page.margins, top: 50 }, header } };
    const result = await render(doc, { fonts, assets });
    expect(result.pageCount).toBeGreaterThan(1);
    await checkPdf(result.pdf);
  });

  it('charges the shapes inside groups to maxItems, and the group and each soft mask by their cost', async () => {
    const pair = '<rect width="1" height="1"/><circle r="1"/>'.repeat(10);
    /** The smallest maxItems with which the drawing renders. */
    const needed = async (body: string): Promise<number> => {
      const data = new TextEncoder().encode(`<svg ${NS} viewBox="0 0 10 10">${body}</svg>`);
      const doc = documentOf([image({ asset: 'logo', maxWidth: 50, maxHeight: 50, alt: 'Logo' })]);
      for (let maxItems = 1; ; maxItems += 1) {
        try {
          await render(doc, { fonts, assets: { logo: { type: 'svg', data } }, limits: { maxItems } });
          return maxItems;
        } catch (error) {
          expect(error).toMatchObject({ code: 'LIMIT_EXCEEDED' });
        }
      }
    };
    const flat = await needed(pair);
    expect(await needed(`<g opacity="0.5">${pair}</g>`)).toBe(flat + 1 + GROUP_COST);
    expect(await needed(`<g opacity="0.5">${pair}<g opacity="0.5">${pair}</g></g>`)).toBe(flat + 20 + 2 * (1 + GROUP_COST));
    // A gradient with stop opacity, of 2 stops: its soft mask and its stops.
    const gradient = (opacity: string): string =>
      `<linearGradient id="g"><stop stop-color="red"/><stop offset="1" stop-color="blue" ${opacity}/></linearGradient>`;
    const painted = `<rect width="1" height="1" fill="url(#g)"/>${pair.slice(0, pair.length - '<circle r="1"/>'.length)}`;
    const plain = await needed(`${gradient('')}${painted}`);
    expect(plain).toBe(flat);
    expect(await needed(`${gradient('stop-opacity="0.5"')}${painted}`)).toBe(flat + SOFT_MASK_COST + 2 * SOFT_MASK_STOP_COST);
    // A masked group counts as a group and MASK_COST more, plus the shapes of its content and its mask.
    const mask = '<mask id="m"><rect width="10" height="10" fill="white"/></mask>';
    expect(await needed(`${mask}<g mask="url(#m)">${pair}</g>`)).toBe(flat + 1 + GROUP_COST + MASK_COST + 1);
    expect(await needed(`${mask}<g mask="url(#m)" opacity="0.5">${pair}</g><g opacity="0.5">${pair}</g>`)).toBe(
      flat + 20 + 2 * (1 + GROUP_COST) + MASK_COST + 1,
    );
  });
});

describe('Transparency', () => {
  it('draws a group into a form without writing to the page stream, nested too', () => {
    const doc = new PDFDocument({ autoFirstPage: false, compress: false });
    doc.addPage({ size: [100, 100], margin: 0 });
    const page = (doc.page as unknown as { content: { uncompressedLength: number } }).content;
    const groups = new Transparency(doc);
    let during = -1;
    const before = page.uncompressedLength;
    groups.group(0.5, () => {
      doc.rect(0, 0, 10, 10).fill('#ff0000');
      groups.group(0.5, () => {
        doc.rect(2, 2, 5, 5);
        doc.fillOpacity(0.5).fill('#00ff00');
        doc.linearGradient(0, 0, 10, 0);
      });
      doc.save().transform(2, 0, 0, 2, 0, 0).rect(0, 0, 1, 1).fill('#0000ff').restore();
      during = page.uncompressedLength;
    });
    // Nothing of the drawing went to the page while the forms were drawn; afterwards only the painting.
    expect(during).toBe(before);
    expect(page.uncompressedLength).toBeGreaterThan(before);
    expect(Object.hasOwn(doc, 'addContent')).toBe(false);
    // Named when finished: the inner form first.
    expect(Object.keys(doc.page.xobjects)).toEqual(['Xg1', 'Xg2']);
    expect(Object.keys(doc.page.ext_gstates)).toEqual(expect.arrayContaining(['Eg1', 'Gs1']));
    doc.end();
  });

  it('puts the page back when drawing a group fails', () => {
    const doc = new PDFDocument({ autoFirstPage: false });
    doc.addPage({ size: [100, 100], margin: 0 });
    expect(() =>
      new Transparency(doc).group(0.5, () => {
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(Object.hasOwn(doc, 'addContent')).toBe(false);
    doc.end();
  });

  it('draws a soft mask and its content into two forms, painted under one ExtGState, nothing on the page meanwhile', () => {
    const doc = new PDFDocument({ autoFirstPage: false, compress: false });
    doc.addPage({ size: [100, 100], margin: 0 });
    const page = (doc.page as unknown as { content: { uncompressedLength: number } }).content;
    const groups = new Transparency(doc);
    const before = page.uncompressedLength;
    let during = -1;
    groups.masked(
      0.5,
      'alpha',
      () => {
        doc.rect(0, 0, 50, 50).fill('#ffffff');
        during = page.uncompressedLength;
      },
      () => {
        doc.rect(0, 0, 100, 100).fill('#ff0000');
        expect(page.uncompressedLength).toBe(before);
      },
    );
    expect(during).toBe(before);
    expect(Object.hasOwn(doc, 'addContent')).toBe(false);
    // The mask first, then the content; one state with the mask and the opacity.
    expect(Object.keys(doc.page.xobjects)).toEqual(['Xg1', 'Xg2']);
    expect(Object.keys(doc.page.ext_gstates)).toEqual(['Eg1']);
    doc.end();
  });

  it('writes luminance and alpha masks as valid PDF/A-2a, the same bytes every time', { timeout: 120_000 }, async () => {
    const square = (fill: string, x: number): PathShape => ({ kind: 'path', d: `M ${x} 20 L ${x + 60} 20 L ${x + 60} 80 L ${x} 80 Z`, transform: [1, 0, 0, 1, 0, 0], fill });
    const masked = (type: 'luminance' | 'alpha', opacity: number): Item => ({
      kind: 'group',
      opacity,
      items: [square('#c00000', 20), square('#0000c0', 50)],
      mask: { type, items: [{ ...square('#ffffff', 30), fillOpacity: 0.5 }, { kind: 'group', opacity: 0.5, items: [square('#808080', 60)] }] },
      tag: 1,
    });
    const laidOut: LaidOut = {
      pages: [{ width: 200, height: 100, items: [masked('luminance', 1), { ...masked('alpha', 0.5), tag: 2 }] }],
      tags: [
        { id: 0, type: 'Document', parent: null, lang: 'en' },
        { id: 1, type: 'Figure', parent: 0, alt: 'Luminance' },
        { id: 2, type: 'Figure', parent: 0, alt: 'Alpha' },
      ],
    };
    const write = (): Promise<Uint8Array> =>
      new PdfkitWriter().write(laidOut, { title: 'Masks', author: 'a', lang: 'en', creationDate: '2026-12-01', producer: 'p' });
    const pdf = await write();
    expect(Buffer.from(await write()).equals(Buffer.from(pdf))).toBe(true);
    const { names, content } = await inspect(pdf);
    expect(names.has('Luminosity')).toBe(true);
    expect(names.has('Alpha')).toBe(true);
    expect(names.has('BM')).toBe(false);
    expect(names.has('TR')).toBe(false);
    expect(content).toMatch(/\/Figure <<\s*\/MCID \d+\s*>> BDC[^]*?\/Eg\d+ gs \/Xg\d+ Do[^]*?EMC/);
    await checkPdf(pdf);
  });

  it('counts and moves the shapes of a mask with those of its group', () => {
    const shape: PathShape = { kind: 'path', d: 'M 0 0 L 1 1', transform: [1, 0, 0, 1, 2, 3], stroke: { width: 1, color: '#000000' } };
    const group: Item = { kind: 'group', opacity: 1, items: [shape], mask: { type: 'alpha', items: [shape, shape] }, artifact: 'layout' };
    expect(countItems([group])).toBe(1 + GROUP_COST + MASK_COST + 1 + 2);
    const moved = translate(group, 10, 20) as GroupShape;
    expect((moved.items[0] as PathShape).transform).toEqual([1, 0, 0, 1, 12, 23]);
    expect(moved.mask!.items.map((s) => (s as PathShape).transform)).toEqual([[1, 0, 0, 1, 12, 23], [1, 0, 0, 1, 12, 23]]);
    expect(moved.mask!.type).toBe('alpha');
  });

  it('writes the opacity into the ExtGState as ca and CA', async () => {
    const result = await render(documentOf([image({ asset: 'group', maxWidth: 100, maxHeight: 50, alt: 'Group' })]), { fonts, assets });
    const doc = await PdfLib.load(result.pdf);
    const states = doc.getPages()[0]!.node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict);
    const values = [...states.entries()]
      .filter(([key]) => key.decodeText().startsWith('Eg'))
      .map(([, ref]) => doc.context.lookup(ref, PDFDict))
      .map((d) => [(d.get(PDFName.of('ca')) as PDFNumber).asNumber(), (d.get(PDFName.of('CA')) as PDFNumber).asNumber()]);
    expect(values).toEqual(expect.arrayContaining([[0.5, 0.5], [0.6, 0.6]]));
  });
});
