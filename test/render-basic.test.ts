// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { RenderError } from '../src/errors.ts';
import { render } from '../src/index.ts';
import type { RenderResult } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Item } from '../src/layout/items.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf, need, refusedNames, wordBoxes } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

const SPECIAL = 'äöüß € ğşıİ čćđšž';

/** The basic fixture with `change` applied to its document. */
const variant = (change: (doc: Record<string, any>) => void) => {
  const { document, fonts } = basicFixture();
  change(document as Record<string, any>);
  return { document, fonts };
};

const renderBasic = (): Promise<RenderResult> => {
  const { document, fonts } = basicFixture();
  return render(document, { fonts });
};

const expectRenderError = async (promise: Promise<unknown>, code: string, details: object = {}): Promise<void> => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RenderError);
  expect((error as RenderError).code).toBe(code);
  expect((error as RenderError).details).toMatchObject(details);
};

describe('the check for refused names', () => {
  it('finds a refused name in an object, and not the same bytes in the body of a stream', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.context.register(pdf.context.flateStream('/JS /JavaScript /Launch'));
    pdf.context.register(pdf.context.stream('/XFA /RichMedia binary', { Type: 'XObject' }));
    expect(await refusedNames(await pdf.save())).toEqual([]);
    pdf.catalog.set(PDFName.of('OpenAction'), pdf.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }));
    expect(await refusedNames(await pdf.save())).toEqual(['JavaScript', 'JS']);
  });

  it('finds no refused name in the basic document', async () => {
    expect(await refusedNames((await renderBasic()).pdf)).toEqual([]);
  });
});

describe('render, basic document', () => {
  it('writes a valid tagged PDF/A-2a with the text, title and metadata', { timeout: 60_000 }, async ({ skip }) => {
    const result = await renderBasic();
    const { text, pageCount } = await checkPdf(result.pdf);

    expect(result.pageCount).toBe(1);
    expect(pageCount).toBe(1);
    expect(result.renderer).toMatch(/^inkvero-pdf-renderer \d+\.\d+\.\d+ a-2a$/);
    expect(result.templateVersion).toBe('basic-1');
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);

    const pdf = await PDFDocument.load(result.pdf, { updateMetadata: false });
    expect(pdf.getTitle()).toBe('Abrechnung der Nebenkosten 2026');
    expect(pdf.getAuthor()).toBe('Muster Hausverwaltung');
    expect(pdf.getProducer()).toBe(result.renderer);
    expect(pdf.getCreator()).toBe(result.renderer);
    expect(pdf.getCreationDate()?.toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect(pdf.getModificationDate()?.toISOString()).toBe('2026-11-30T00:00:00.000Z');

    const extracted = need(text, skip, 'pdftotext');
    expect(extracted).toContain(SPECIAL);
    const order = ['Abrechnung der Nebenkosten', SPECIAL, 'Bitte prüfen Sie', 'Seite 1 von 1.', 'Hinweise', 'English'];
    const at = order.map((s) => extracted.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('gives the same bytes and sha256 when rendered twice', async () => {
    const a = await renderBasic();
    const b = await renderBasic();
    expect(b.sha256).toBe(a.sha256);
    expect(Buffer.from(b.pdf).equals(Buffer.from(a.pdf))).toBe(true);
  });

  it('draws a word where layout measured it, within 0.75 pt', async ({ skip }) => {
    const { document, fonts } = basicFixture();
    const result = await render(document, { fonts });
    const boxes = need(await wordBoxes(result.pdf), skip, 'pdftotext');

    const book = new FontBook(fonts);
    const doc = validateDocument(document);
    const laidOut = paginate(doc, createLayoutContext(doc, book));
    const texts = laidOut.pages[0]!.items.filter((i): i is Extract<Item, { kind: 'text' }> => i.kind === 'text');
    // The first word of the heading and the bold run, both starting a text item.
    for (const word of ['Abrechnung', 'Bitte']) {
      const item = texts.find((i) => i.text.startsWith(`${word} `))!;
      expect(item).toBeDefined();
      const width = book.measure(item.face, word, item.size, item.features);
      const box = boxes.find((b) => b.text === word && Math.abs(b.xMin - item.x) < 5)!;
      expect(box).toBeDefined();
      expect(Math.abs(box.xMin - item.x)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(box.xMax - box.xMin - width)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(box.yMin - (item.baseline - item.face.ascent(item.size)))).toBeLessThanOrEqual(0.75);
    }
  });
});

describe('render, layout and tags', () => {
  it('places blocks top to bottom from the top margin with tags in document order', () => {
    const { document, fonts } = basicFixture();
    const doc = validateDocument(document);
    const laidOut = paginate(doc, createLayoutContext(doc, new FontBook(fonts)));
    expect(laidOut.tags).toEqual([
      { id: 0, type: 'Document', parent: null, lang: 'de' },
      { id: 1, type: 'H1', parent: 0 },
      { id: 2, type: 'P', parent: 0 },
      { id: 3, type: 'H2', parent: 0 },
      { id: 4, type: 'P', parent: 0, lang: 'en' },
    ]);
    const items = laidOut.pages[0]!.items;
    expect(laidOut.pages).toHaveLength(1);
    expect(laidOut.pages[0]!.width).toBe(595.28);
    let last = 0;
    let lastTag = 1;
    for (const item of items) {
      if (item.kind !== 'text' || !('tag' in item)) throw new Error('only tagged text expected');
      expect(item.baseline).toBeGreaterThan(72);
      expect(item.baseline).toBeGreaterThanOrEqual(last);
      expect(item.tag).toBeGreaterThanOrEqual(lastTag);
      expect(item.x).toBeGreaterThanOrEqual(64);
      last = item.baseline;
      lastTag = item.tag;
    }
    const heading = items[0] as Extract<Item, { kind: 'text' }>;
    expect(heading.size).toBeCloseTo(14, 9);
    expect(heading.face.key).toBe('Inter-700-normal');
    expect(heading.x).toBe(64);
    const h2 = items.find((i) => 'tag' in i && i.tag === 3) as Extract<Item, { kind: 'text' }>;
    expect(h2.size).toBeCloseTo(11.5, 9);
    expect(h2.face.key).toBe('Inter-600-normal');
    expect(items.some((i) => i.kind === 'text' && i.text === '1')).toBe(true);
  });

  it('refuses a document without style.font', async () => {
    const { document, fonts } = variant((d) => delete d.style.font);
    await expectRenderError(render(document, { fonts }), 'DOCUMENT_INVALID', { path: 'style.font' });
  });

  it('reports a missing glyph', async () => {
    const { document, fonts } = variant((d) => d.content.push({ type: 'paragraph', content: ['日本'] }));
    await expectRenderError(render(document, { fonts }), 'MISSING_GLYPH', { char: 'U+65E5' });
  });

  it('refuses an image whose asset is not provided', async () => {
    const { document, fonts } = variant((d) => d.content.push({ type: 'image', asset: 'logo', maxWidth: 10, maxHeight: 10, alt: 'Logo' }));
    await expectRenderError(render(document, { fonts }), 'ASSET_INVALID', { asset: 'logo', reason: 'not provided' });
  });
});
