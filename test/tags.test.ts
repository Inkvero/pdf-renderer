// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFHexString, PDFString, decodePDFRawStream } from 'pdf-lib';
import type { PDFObject } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  box, checkbox, grid, group, heading, image, line, pageBreak, pageCount, pageNumber, paragraph, placed, qr, render, section, spacer, table,
} from '../src/index.ts';
import type { DocumentNode, RenderResult } from '../src/index.ts';
import { checkPdf, need } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { encodePng } from './support/png.ts';
import { flatten, pdfinfoStructTypes, readPdf } from './support/struct.ts';
import type { PdfStructure, StructNode } from './support/struct.ts';

const { fonts } = basicFixture();

const META = { title: 'Jahresübersicht Werkstatt', author: 'Muster Werkstatt GmbH', lang: 'de-AT', creationDate: '2026-12-01' };
const PNG_ALT = 'Stempel der Werkstatt';
const QR_ALT = 'Link zur Terminbuchung';

const words = (n: number): string => Array.from({ length: n }, (_, i) => `wort${i}`).join(' ');

/** A small page, so that the table and the last paragraph run over page breaks. */
const documentOf = (): DocumentNode => ({
  meta: META,
  page: {
    width: 300,
    height: 360,
    margins: { top: 50, right: 24, bottom: 50, left: 24 },
    header: { content: [paragraph(['Werkstatt Bericht'], { size: 8 })] },
    footer: { content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { size: 8, align: 'right' })] },
  },
  style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
  content: [
    heading(1, ['Jahresübersicht']),
    paragraph(['Erster Absatz mit kurzem Text.']),
    heading(2, ['Zahlen']),
    placed({ x: 200, y: 8, width: 80, height: 20, pages: 'all', content: [paragraph(['Entwurf'], { size: 8 })] }),
    section([paragraph(['Bu bölüm Türkçe yazılmıştır: şğıöüç.'])], { lang: 'tr' }),
    group([paragraph(['Gruppe eins.']), paragraph(['Gruppe zwei.'])], { keepTogether: true }),
    table({
      columns: [{ fr: 1 }, { width: 70, align: 'right' }],
      header: [[paragraph(['Posten']), paragraph(['Betrag'])]],
      rows: Array.from({ length: 14 }, (_, i) => [paragraph([`Leistung ${i + 1}`]), paragraph(i === 3 ? [] : [`${i + 1},00 €`])]),
      rules: true,
    }),
    grid({ columns: [{ fr: 1 }, { fr: 1 }], cells: [[paragraph(['Links']), paragraph(['Rechts'])]] }),
    box([paragraph(['Im Rahmen.'])], { stroke: { width: 1, color: '#333333' } }),
    line({ thickness: 1 }),
    checkbox({ label: ['Erledigt'], checked: true }),
    checkbox({}),
    spacer(10),
    image({ asset: 'stempel', maxWidth: 40, maxHeight: 40, alt: PNG_ALT }),
    image({ asset: 'logo', maxWidth: 40, maxHeight: 20, decorative: true }),
    qr({ payload: 'https://example.org/termin', size: 50, alt: QR_ALT }),
    pageBreak(),
    paragraph([words(150)]),
  ],
});

const assets = {
  stempel: { type: 'png' as const, data: encodePng({ width: 8, height: 8, colorType: 2, pixel: (x, y) => [x * 30, y * 30, 120] }) },
  logo: { type: 'svg' as const, data: new Uint8Array(readFileSync(new URL('./assets/logo.svg', import.meta.url))) },
};

/** Types of the children of `node`. */
const typesOf = (node: StructNode): string[] => node.children.map((child) => child.type);

const rawStream = (object: PDFObject | undefined): PDFRawStream => {
  if (!(object instanceof PDFRawStream)) throw new Error('expected a stream');
  return object;
};

const utf8 = (stream: PDFRawStream): string => new TextDecoder().decode(decodePDFRawStream(stream).decode());

const xmpTag = (xmp: string, tag: string): string | undefined => new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`).exec(xmp)?.[1]?.trim();

describe('tag structure and metadata', { timeout: 120_000 }, () => {
  let result: RenderResult;
  let pdf: PdfStructure;
  let root: StructNode;
  let all: StructNode[];

  beforeAll(async () => {
    result = await render(documentOf(), { fonts, assets });
    pdf = await readPdf(result.pdf);
    root = pdf.root!;
    all = flatten(root);
  });

  it('is a document of several pages with a tree', () => {
    expect(result.pageCount).toBeGreaterThanOrEqual(4);
    expect(root).not.toBeNull();
    expect(root.type).toBe('Document');
  });

  it('uses exactly the structure types of the contract', () => {
    expect([...new Set(all.map((node) => node.type))].sort()).toEqual(['Document', 'Figure', 'H1', 'H2', 'P', 'Sect', 'TD', 'TH', 'TR', 'Table']);
    expect(all.filter((node) => node.type === 'Document')).toHaveLength(1);
  });

  it('follows the document in shape and order', () => {
    // Document order: heading 1, paragraph, heading 2, the placed block, the section, two group paragraphs,
    // the table, the grid cells, the box, the checkbox label, both figures and the last paragraph.
    expect(typesOf(root)).toEqual(['H1', 'P', 'H2', 'P', 'Sect', 'P', 'P', 'Table', 'P', 'P', 'P', 'P', 'Figure', 'Figure', 'P']);
    const sect = root.children[4]!;
    expect(typesOf(sect)).toEqual(['P']);
    // Neither the grid, the box nor the group, the line, the label-less checkbox nor the spacer make elements of their own.
    expect(all.filter((node) => node.type === 'Sect')).toHaveLength(1);
    expect(all.filter((node) => node.type === 'P')).toHaveLength(
      1 + // the first paragraph
        1 + // the placed block
        1 + // the paragraph of the section
        2 + // the paragraphs of the group
        2 + // the header cells
        14 * 2 - 1 + // the body cells, one of them empty
        4 + // grid cells, box, checkbox label
        1, // the last paragraph
    );
  });

  it('builds the table from rows and cells, with the header once', () => {
    const tableNode = root.children[7]!;
    expect(tableNode.type).toBe('Table');
    expect(typesOf(tableNode)).toEqual(Array(15).fill('TR'));
    const [head, ...body] = tableNode.children;
    expect(typesOf(head!)).toEqual(['TH', 'TH']);
    for (const row of body) expect(typesOf(row)).toEqual(['TD', 'TD']);
    // Every cell holds its content as a paragraph, except the one empty cell.
    const cells = tableNode.children.flatMap((row) => row.children);
    const empty = cells.filter((cell) => cell.children.length === 0);
    expect(empty).toHaveLength(1);
    expect(empty[0]!.content).toEqual([]);
    for (const cell of cells.filter((c) => c !== empty[0])) {
      expect(typesOf(cell)).toEqual(['P']);
      expect(cell.content).toEqual([]);
      expect(cell.children[0]!.content).toHaveLength(1);
    }
    // The header is drawn on the page where the table starts and again on the next, but tagged once.
    const headPages = head!.children.flatMap((cell) => cell.children[0]!.content.map((c) => c.page));
    expect(headPages).toEqual([1, 1]);
    const rowPages = new Set(body.flatMap((row) => row.children.flatMap((cell) => cell.children.flatMap((p) => p.content.map((c) => c.page)))));
    expect(rowPages).toEqual(new Set([1, 2]));
  });

  it('keeps a paragraph that spans a page break as one element', () => {
    const last = root.children.at(-1)!;
    expect(last.type).toBe('P');
    expect(last.content).toHaveLength(2);
    expect(new Set(last.content.map((c) => c.page)).size).toBe(2);
  });

  it('tags the label of a checkbox, and nothing for a checkbox without one', () => {
    // Only "Erledigt" makes a paragraph: Links, Rechts, Im Rahmen and Erledigt follow the table.
    expect(typesOf(root).slice(8, 12)).toEqual(['P', 'P', 'P', 'P']);
  });

  it('gives every figure its alt text and none to the decorative image', () => {
    const figures = all.filter((node) => node.type === 'Figure');
    expect(figures.map((figure) => figure.alt)).toEqual([PNG_ALT, QR_ALT]);
    for (const figure of figures) expect(figure.alt).not.toBe('');
    expect(all.filter((node) => node.type !== 'Figure').filter((node) => node.alt !== undefined)).toEqual([]);
  });

  it('writes the language on the catalog and only where it changes', () => {
    expect(pdf.doc.catalog.lookup(PDFName.of('Lang'), PDFString).decodeText()).toBe(META.lang);
    const carriers = (node: StructNode, parentLang: string): string[] => {
      const lang = node.lang ?? parentLang;
      const own = node.lang !== undefined ? [`${node.type}:${node.lang}`] : [];
      if (node.lang !== undefined) expect(node.lang, `${node.type} repeats the language of its parent`).not.toBe(parentLang);
      return [...own, ...node.children.flatMap((child) => carriers(child, lang))];
    };
    expect(carriers(root, META.lang)).toEqual(['Sect:tr']);
  });

  it('marks everything on the pages as tagged content of the tree or as an artifact', () => {
    // Nothing is drawn outside a marked-content sequence.
    expect(pdf.unmarked.flat()).toEqual([]);
    const owners = new Map<string, StructNode>();
    for (const node of all) for (const { page, mcid } of node.content) {
      expect(owners.has(`${page}:${mcid}`), `mcid ${mcid} on page ${page} is in two elements`).toBe(false);
      owners.set(`${page}:${mcid}`, node);
    }
    const seen = new Set<string>();
    pdf.sequences.forEach((sequences, page) => {
      for (const sequence of sequences) {
        if (sequence.tag === 'Artifact') {
          expect(sequence.mcid, 'an artifact carries no id').toBeUndefined();
          continue;
        }
        expect(sequence.mcid, `a ${sequence.tag} sequence on page ${page} has no id`).toBeDefined();
        const key = `${page}:${sequence.mcid}`;
        const owner = owners.get(key);
        expect(owner, `mcid ${sequence.mcid} on page ${page} belongs to no element`).toBeDefined();
        expect(sequence.tag).toBe(owner!.type);
        expect(sequence.operators.length).toBeGreaterThan(0);
        expect(seen.has(key), `mcid ${sequence.mcid} occurs twice on page ${page}`).toBe(false);
        seen.add(key);
      }
    });
    expect([...seen].sort()).toEqual([...owners.keys()].sort());
  });

  it('draws furniture as artifacts: bands, rules, repeated header, frame, line, squares, decorative image, placed copies', () => {
    const pages = pdf.sequences;
    const artifacts = pages.map((sequences) => sequences.filter((s) => s.tag === 'Artifact'));
    const layout = artifacts.map((list) => list.filter((s) => s.artifactType === 'Layout'));
    const withText = (list: { operators: string[] }[]): number => list.filter((s) => s.operators.some((op) => op === 'TJ' || op === 'Tj')).length;
    // Header and footer on every page, with page x of y.
    for (const list of artifacts) expect(list.filter((s) => s.artifactType === 'Pagination' && withText([s]) === 1)).toHaveLength(2);
    // The placed block is tagged on the first page only; the copies after it are layout artifacts with text.
    expect(layout.map(withText)).toEqual([0, 1, 2, 1, 1, 1]);
    // Table rules on the pages of the table (strokes between the rows), the first sequence of a layout artifact on page 2 is the
    // repeated header: text under the rules.
    expect(layout[1]!.filter((s) => s.operators.includes('S')).length).toBeGreaterThan(5);
    expect(layout[2]![0]!.operators).toContain('TJ');
    // Frame, line, squares and the decorative drawing: strokes and fills on the page of the figures, none of them tagged.
    const furniture = new Set(layout[2]!.flatMap((s) => s.operators));
    for (const op of ['S', 'f', 'B']) expect(furniture.has(op), `no ${op} in the artifacts of page 3`).toBe(true);
    // The tagged figures are an image and the QR modules, nothing else.
    const figures = pages.flat().filter((s) => s.tag === 'Figure');
    expect(figures).toHaveLength(2);
    expect(figures[0]!.operators).toContain('Do');
    expect(figures[1]!.operators).toContain('f');
  });

  it('writes no outline', () => {
    const outlines = pdf.doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
    if (outlines) expect(outlines.get(PDFName.of('First'))).toBeUndefined();
  });

  it('writes the same title, author, dates and producer in /Info and in the XMP packet', () => {
    const { doc } = pdf;
    const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
    const string = (key: string): PDFString | PDFHexString => {
      const value = info.lookup(PDFName.of(key));
      if (!(value instanceof PDFString || value instanceof PDFHexString)) throw new Error(`/Info /${key} is not a string`);
      return value;
    };
    const read = (key: string): string => string(key).decodeText();
    expect(read('Title')).toBe(META.title);
    expect(read('Author')).toBe(META.author);
    expect(read('Producer')).toBe(result.renderer);
    expect(read('Creator')).toBe(result.renderer);
    const raw = (key: string): string => string(key).decodeText();
    expect(raw('CreationDate')).toBe('D:20261201000000Z');
    expect(raw('ModDate')).toBe('D:20261201000000Z');
    const metadata = rawStream(doc.catalog.lookup(PDFName.of('Metadata')));
    const xmp = utf8(metadata);
    expect(xmpTag(xmp, 'pdfaid:part')).toBe('2');
    expect(xmpTag(xmp, 'pdfaid:conformance')).toBe('A');
    expect(/<dc:title>[\s\S]*?<rdf:li[^>]*>([^<]*)<\/rdf:li>/.exec(xmp)?.[1]).toBe(META.title);
    expect(xmpTag(xmp, 'pdf:Producer')).toBe(result.renderer);
    expect(xmpTag(xmp, 'xmp:CreatorTool')).toBe(result.renderer);
    expect(xmpTag(xmp, 'xmp:CreateDate')).toBe('2026-12-01T00:00:00Z');
    expect(xmpTag(xmp, 'xmp:ModifyDate')).toBe('2026-12-01T00:00:00Z');
  });

  it('has one PDF/A output intent with an sRGB profile', () => {
    const intents = pdf.doc.catalog.lookup(PDFName.of('OutputIntents'), PDFArray);
    expect(intents.size()).toBe(1);
    const intent = intents.lookup(0, PDFDict);
    expect(intent.lookup(PDFName.of('S'), PDFName).decodeText()).toBe('GTS_PDFA1');
    const profile = rawStream(intent.lookup(PDFName.of('DestOutputProfile')));
    expect(profile.dict.lookup(PDFName.of('N'), PDFNumber).asNumber()).toBe(3);
    const bytes = decodePDFRawStream(profile).decode();
    // ICC header: colour space at offset 16, profile signature at offset 36.
    expect(Buffer.from(bytes.subarray(16, 20)).toString('latin1')).toBe('RGB ');
    expect(Buffer.from(bytes.subarray(36, 40)).toString('latin1')).toBe('acsp');
    expect(Buffer.from(bytes).toString('latin1')).toContain('sRGB');
  });

  it('asks the viewer to show the title and marks the file as tagged', () => {
    const prefs = pdf.doc.catalog.lookup(PDFName.of('ViewerPreferences'), PDFDict);
    expect(prefs.lookup(PDFName.of('DisplayDocTitle'), PDFBool)).toBe(PDFBool.True);
    const mark = pdf.doc.catalog.lookup(PDFName.of('MarkInfo'), PDFDict);
    expect(mark.lookup(PDFName.of('Marked'), PDFBool)).toBe(PDFBool.True);
  });

  it('is read the same way by poppler', async ({ skip }) => {
    const types = need(await pdfinfoStructTypes(result.pdf), skip, 'pdfinfo');
    expect(types).toEqual(all.map((node) => node.type));
  });

  it('passes the PDF/A-2a and tool checks and renders to the same bytes twice', async () => {
    const again = await render(documentOf(), { fonts, assets });
    expect(again.sha256).toBe(result.sha256);
    expect(Buffer.from(again.pdf).equals(Buffer.from(result.pdf))).toBe(true);
    await checkPdf(result.pdf);
  });
});
