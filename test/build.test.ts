// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import {
  A4,
  box,
  checkbox,
  grid,
  group,
  heading,
  image,
  line,
  mm,
  pageBreak,
  pageCount,
  pageNumber,
  paragraph,
  placed,
  qr,
  section,
  spacer,
  table,
  text,
  validateDocument,
  type DocumentNode,
} from '../src/index.ts';

describe('builders', () => {
  it('produce a document that passes validation', () => {
    const doc: DocumentNode = {
      meta: { title: 'Sample', author: 'Example Author', lang: 'en', creationDate: '2026-11-30' },
      page: {
        width: A4.width,
        height: A4.height,
        margins: { top: mm(20), right: mm(20), bottom: mm(20), left: mm(20) },
        footer: { content: [paragraph(['Page ', pageNumber(), ' of ', pageCount()], { align: 'center' })] },
      },
      style: { font: 'Inter' },
      content: [
        heading(1, ['Overview']),
        paragraph(['Plain and ', text('bold', { weight: 700 }), ' words.'], { spaceAfter: { em: 1 } }),
        table({
          columns: [{ fr: 1 }, { width: 80, align: 'right' }, { auto: true }],
          header: [[paragraph(['Item']), paragraph(['Qty']), paragraph(['Note'])]],
          rows: [[paragraph(['Pens']), paragraph(['3']), box([paragraph(['ok'])], { inset: 2 })]],
          keepLastRows: 1,
        }),
        grid({ columns: [{ fr: 1 }, { fr: 1 }], cells: [[paragraph(['A']), paragraph(['B'])]], gutter: 8 }),
        line({ thickness: 0.5, color: '#999999' }),
        checkbox({ checked: true, label: ['Agreed'] }),
        image({ asset: 'logo', maxWidth: 100, maxHeight: 40, alt: 'Company logo' }),
        qr({ payload: 'https://example.com', size: mm(25), ecc: 'M', alt: 'Link to example.com' }),
        placed({ x: 10, y: 10, width: 100, height: 20, pages: 'first', content: [paragraph(['Draft'])] }),
        section([group([paragraph(['Kept together'])], { keepTogether: true })], { lang: 'de' }),
        pageBreak(),
        spacer(12),
        spacer(12, { keep: true }),
      ],
    };
    expect(validateDocument(doc)).toBe(doc);
  });
});
