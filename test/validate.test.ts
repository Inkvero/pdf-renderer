// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { A4, mm, render, RenderError, validateDocument } from '../src/index.ts';

function base(): Record<string, any> {
  return {
    meta: { title: 'Report', author: 'Example Author', lang: 'en', creationDate: '2026-11-30' },
    page: { width: A4.width, height: A4.height, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
    style: { font: 'Inter' },
    content: [{ type: 'paragraph', content: ['Hello'] }],
  };
}

function pathOf(input: unknown): string | undefined {
  try {
    validateDocument(input);
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
    return (error as RenderError).details.path as string;
  }
  throw new Error('expected validateDocument to throw');
}

describe('units', () => {
  it('defines A4 and converts millimetres', () => {
    expect(A4).toEqual({ width: 595.28, height: 841.89 });
    expect(mm(25.4)).toBeCloseTo(72, 10);
  });
});

describe('validateDocument', () => {
  it('returns a minimal valid document unchanged', () => {
    const doc = base();
    expect(validateDocument(doc)).toBe(doc);
  });

  it('reports a missing creationDate', () => {
    const doc = base();
    delete doc.meta.creationDate;
    expect(pathOf(doc)).toBe('meta.creationDate');
  });

  it('rejects a malformed or impossible creationDate', () => {
    const doc = base();
    doc.meta.creationDate = '30.11.2026';
    expect(pathOf(doc)).toBe('meta.creationDate');
    doc.meta.creationDate = '2026-02-30';
    expect(pathOf(doc)).toBe('meta.creationDate');
    doc.meta.creationDate = '2024-02-29';
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('rejects an unknown block type', () => {
    const doc = base();
    doc.content = [{ type: 'carousel' }];
    expect(pathOf(doc)).toBe('content[0].type');
  });

  it('rejects unknown keys', () => {
    const doc = base();
    doc.content[0].colour = '#000000';
    expect(pathOf(doc)).toBe('content[0].colour');
  });

  it('rejects a table inside a table cell, also through a box', () => {
    const inner = { type: 'table', columns: [{ fr: 1 }], rows: [] };
    const doc = base();
    doc.content = [{ type: 'table', columns: [{ fr: 1 }], rows: [[{ type: 'box', content: [inner] }]] }];
    expect(pathOf(doc)).toBe('content[0].rows[0][0].content[0]');
    doc.content = [{ type: 'grid', columns: [{ fr: 1 }], cells: [[inner]] }];
    expect(pathOf(doc)).toBe('content[0].cells[0][0]');
    doc.content = [{ type: 'table', columns: [{ fr: 1 }, { fr: 1 }], rows: [[{ type: 'spacer', height: 1 }]] }];
    expect(pathOf(doc)).toBe('content[0].rows[0]');
  });

  it('requires alt on an image unless decorative', () => {
    const doc = base();
    doc.content = [{ type: 'image', asset: 'logo', maxWidth: 100, maxHeight: 50 }];
    expect(pathOf(doc)).toBe('content[0].alt');
    doc.content[0].decorative = true;
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('rejects a colour that is not #rrggbb', () => {
    const doc = base();
    doc.content = [{ type: 'paragraph', content: ['x'], color: 'red' }];
    expect(pathOf(doc)).toBe('content[0].color');
  });

  it('rejects text that is a number', () => {
    const doc = base();
    doc.content = [{ type: 'paragraph', content: [42] }];
    expect(pathOf(doc)).toBe('content[0].content[0]');
  });

  it('rejects a negative keepLastRows', () => {
    const doc = base();
    doc.content = [{ type: 'table', columns: [{ fr: 1 }], rows: [], keepLastRows: -1 }];
    expect(pathOf(doc)).toBe('content[0].keepLastRows');
  });

  it('rejects a __proto__ own key', () => {
    const doc = JSON.parse(
      '{"meta":{"title":"a","author":"b","lang":"en","creationDate":"2026-11-30"},' +
        '"page":{"width":1,"height":1,"margins":{"top":0,"right":0,"bottom":0,"left":0}},' +
        '"content":[],"__proto__":{"x":1}}',
    );
    expect(pathOf(doc)).toBe('__proto__');
  });

  it('checks weight, heading level, columns and page bands', () => {
    const doc = base();
    doc.content = [{ type: 'heading', level: 3, content: ['x'] }];
    expect(pathOf(doc)).toBe('content[0].level');
    doc.content = [{ type: 'paragraph', content: ['x'], weight: 500 }];
    expect(pathOf(doc)).toBe('content[0].weight');
    doc.content = [{ type: 'grid', columns: [{ width: 1, fr: 1 }], cells: [] }];
    expect(pathOf(doc)).toBe('content[0].columns[0]');
    const paged = base();
    paged.page.header = { content: [{ type: 'paragraph', content: [{ pageNumber: true }, { pageCount: true }] }] };
    expect(() => validateDocument(paged)).not.toThrow();
    paged.page.margins.top = -1;
    expect(pathOf(paged)).toBe('page.margins.top');
  });

  it('rejects an empty grid row', () => {
    const doc = base();
    doc.content = [{ type: 'grid', columns: [{ fr: 1 }], cells: [[]] }];
    expect(pathOf(doc)).toBe('content[0].cells[0]');
  });

  it('refuses a page break or a section inside a table or grid cell, nested or not', () => {
    const para = { type: 'paragraph', content: ['x'] };
    const doc = base();
    doc.content = [{ type: 'table', columns: [{ fr: 1 }], rows: [[{ type: 'pageBreak' }]] }];
    expect(pathOf(doc)).toBe('content[0].rows[0][0]');
    doc.content = [{ type: 'grid', columns: [{ fr: 1 }], cells: [[{ type: 'section', content: [para] }]] }];
    expect(pathOf(doc)).toBe('content[0].cells[0][0]');
    doc.content = [{ type: 'grid', columns: [{ fr: 1 }], cells: [[{ type: 'group', content: [para, { type: 'pageBreak' }] }]] }];
    expect(pathOf(doc)).toBe('content[0].cells[0][0].content[1]');
    doc.content = [
      { type: 'table', columns: [{ fr: 1 }], header: [[{ type: 'box', content: [{ type: 'group', content: [{ type: 'section', content: [] }] }] }]], rows: [] },
    ];
    expect(pathOf(doc)).toBe('content[0].header[0][0].content[0].content[0]');
    doc.content = [{ type: 'section', content: [para, { type: 'pageBreak' }] }, { type: 'group', content: [{ type: 'pageBreak' }] }];
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('refuses a page break or a section inside a box or a placed block, also through a group', () => {
    const para = { type: 'paragraph', content: ['x'] };
    const at = { x: 0, y: 0, width: 100, height: 100 };
    const doc = base();
    doc.content = [{ type: 'box', content: [para, { type: 'pageBreak' }] }];
    expect(pathOf(doc)).toBe('content[0].content[1]');
    doc.content = [{ type: 'box', content: [{ type: 'group', content: [{ type: 'section', content: [para] }] }] }];
    expect(pathOf(doc)).toBe('content[0].content[0].content[0]');
    doc.content = [{ type: 'placed', ...at, content: [{ type: 'pageBreak' }] }];
    expect(pathOf(doc)).toBe('content[0].content[0]');
    doc.content = [{ type: 'section', content: [{ type: 'placed', ...at, content: [{ type: 'group', content: [{ type: 'section', content: [] }] }] }] }];
    expect(pathOf(doc)).toBe('content[0].content[0].content[0].content[0]');
    doc.content = [{ type: 'group', content: [{ type: 'section', content: [para, { type: 'pageBreak' }] }] }];
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('requires a style with a font that is not empty', () => {
    const doc = base();
    delete doc.style;
    expect(pathOf(doc)).toBe('style');
    doc.style = { size: 10 };
    expect(pathOf(doc)).toBe('style.font');
    doc.style = { font: '' };
    expect(pathOf(doc)).toBe('style.font');
  });

  it('reports a missing style before it reads any font', async () => {
    const doc = base();
    delete doc.style;
    const broken = [{ family: 'Broken', weight: 400 as const, style: 'normal' as const, data: Uint8Array.of(1, 2, 3) }];
    const error = await render(doc, { fonts: broken }).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).details).toEqual({ path: 'style' });
  });

  it('checks the keep field of a spacer', () => {
    const doc = base();
    doc.content = [{ type: 'spacer', height: 10, keep: 'yes' }];
    expect(pathOf(doc)).toBe('content[0].keep');
    doc.content = [{ type: 'spacer', height: 10, keep: true }, { type: 'spacer', height: 10, keep: false }];
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('refuses a line height on a text run, and keeps it on paragraphs, headings and the document style', () => {
    const doc = base();
    doc.content = [{ type: 'paragraph', content: [{ text: 'x', lineHeight: 12 }] }];
    expect(pathOf(doc)).toBe('content[0].content[0].lineHeight');
    doc.content = [{ type: 'heading', level: 1, content: ['x'], lineHeight: 20 }];
    doc.style = { font: 'Inter', lineHeight: { em: 1.2 } };
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('rejects sparse arrays', () => {
    const doc = base();
    doc.content = new Array(3);
    expect(pathOf(doc)).toBe('content[0]');
    doc.content = [{ type: 'table', columns: [{ fr: 1 }, { fr: 1 }], rows: [new Array(2)] }];
    expect(pathOf(doc)).toBe('content[0].rows[0][0]');
  });

  it('checks lineHeight and spaceAfter ranges', () => {
    const doc = base();
    for (const [key, value, bad] of [
      ['lineHeight', -5, true],
      ['lineHeight', { em: 0 }, true],
      ['spaceAfter', -100, true],
      ['spaceAfter', { em: -1 }, true],
      ['lineHeight', { em: 1.4 }, false],
      ['spaceAfter', 0, false],
    ] as const) {
      doc.content = [{ type: 'paragraph', content: ['x'], [key]: value }];
      if (bad) expect(pathOf(doc)).toBe(`content[0].${key}${typeof value === 'object' ? '.em' : ''}`);
      else expect(() => validateDocument(doc)).not.toThrow();
    }
  });
});
