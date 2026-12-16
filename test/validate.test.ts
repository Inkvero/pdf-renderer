// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { A4, mm, render, RenderError, validateDocument } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { checkTextInput, checkTree } from '../src/validate.ts';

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
    const error = await render(doc as DocumentNode, { fonts: broken }).then(() => undefined, (e: unknown) => e);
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

  it('refuses a language tag that is not well formed, everywhere a language is set', () => {
    const where: [string, (doc: Record<string, any>, lang: unknown) => void][] = [
      ['meta.lang', (doc, lang) => (doc.meta.lang = lang)],
      ['style.lang', (doc, lang) => (doc.style.lang = lang)],
      ['content[0].lang', (doc, lang) => (doc.content[0].lang = lang)],
      ['content[0].content[0].lang', (doc, lang) => (doc.content[0].content = [{ text: 'x', lang }])],
      ['content[0].lang', (doc, lang) => (doc.content = [{ type: 'section', lang, content: [] }])],
    ];
    const bad = ['de_AT', 'en_US', 'de ', ' de', '123', 'abcdefghi', 'd', '', 'de--AT', 'de-', 'de-abcdefghi', 'dé', `en${'-abcdefgh'.repeat(7)}`];
    const good = ['de', 'deu', 'de-AT', 'en-GB', 'sr-Latn-RS', 'de-CH-1996', 'zh-Hant-TW', 'en-x-private', `en${'-abcdefgh'.repeat(6)}`];
    for (const [path, set] of where) {
      for (const lang of bad) {
        const doc = base();
        set(doc, lang);
        expect(pathOf(doc), `${path} = ${JSON.stringify(lang)}`).toBe(path);
      }
      for (const lang of good) {
        const doc = base();
        set(doc, lang);
        expect(() => validateDocument(doc), `${path} = ${lang}`).not.toThrow();
      }
    }
  });

  it('tells to use a hyphen instead of an underscore in a language tag', () => {
    const doc = base();
    doc.meta.lang = 'de_AT';
    expect(() => validateDocument(doc)).toThrow(/hyphen.*de-AT/);
  });

  it('bounds the title, the author, every alt text and the template version by the bytes the PDF writes', () => {
    // Plain ASCII is written one byte per character; anything else as UTF-16 with a byte order mark.
    const ascii = (n: number): string => 'a'.repeat(n);
    const wide = (n: number): string => 'Ä'.repeat(n);
    const fields: [string, (doc: Record<string, any>, value: string) => void][] = [
      ['meta.title', (doc, v) => (doc.meta.title = v)],
      ['meta.author', (doc, v) => (doc.meta.author = v)],
      ['meta.templateVersion', (doc, v) => (doc.meta.templateVersion = v)],
      ['content[0].alt', (doc, v) => (doc.content = [{ type: 'image', asset: 'logo', maxWidth: 10, maxHeight: 10, alt: v }])],
      ['content[0].alt', (doc, v) => (doc.content = [{ type: 'qr', payload: 'x', size: 50, alt: v }])],
    ];
    for (const [path, set] of fields) {
      for (const [value, ok] of [
        [ascii(32_767), true],
        [ascii(32_768), false],
        [wide(16_382), true],
        [wide(16_383), false],
        [`${ascii(16_381)}Ä`, true],
        [`${ascii(16_382)}Ä`, false],
      ] as const) {
        const doc = base();
        set(doc, value);
        if (ok) expect(() => validateDocument(doc), `${path} of ${value.length}`).not.toThrow();
        else expect(pathOf(doc), `${path} of ${value.length}`).toBe(path);
      }
    }
  });

  it('bounds the page size from 3 to 14,400 points and needs a page body', () => {
    for (const side of ['width', 'height'] as const) {
      for (const [value, ok] of [[2, false], [2.99, false], [3, true], [14_400, true], [14_400.5, false], [1.5e21, false]] as const) {
        const doc = base();
        doc.page[side] = value;
        doc.page.margins = { top: 0, right: 0, bottom: 0, left: 0 };
        if (ok) expect(() => validateDocument(doc), `${side} ${value}`).not.toThrow();
        else expect(pathOf(doc), `${side} ${value}`).toBe(`page.${side}`);
      }
    }
    const doc = base();
    doc.page.margins = { top: 50, right: 300, bottom: 50, left: 295.28 };
    expect(pathOf(doc)).toBe('page.margins');
    doc.page.margins = { top: 421, right: 50, bottom: 420.89, left: 50 };
    expect(pathOf(doc)).toBe('page.margins');
    doc.page.margins = { top: 14_401, right: 50, bottom: 0, left: 50 };
    expect(pathOf(doc)).toBe('page.margins.top');
    doc.page.margins = { top: 421, right: 50, bottom: 420, left: 50 };
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('needs at least one column in a table or a grid', () => {
    const doc = base();
    doc.content = [{ type: 'table', columns: [], rows: [] }];
    expect(pathOf(doc)).toBe('content[0].columns');
    doc.content = [{ type: 'grid', columns: [], cells: [] }];
    expect(pathOf(doc)).toBe('content[0].columns');
  });

  it('takes maxWidth from 0 to 14,400 on an auto column only, in a table and a grid', () => {
    const doc = base();
    const withColumn = (column: unknown, kind: 'table' | 'grid'): void => {
      doc.content = [kind === 'table' ? { type: 'table', columns: [{ fr: 1 }, column], rows: [] } : { type: 'grid', columns: [{ fr: 1 }, column], cells: [] }];
    };
    for (const kind of ['table', 'grid'] as const) {
      for (const maxWidth of [0, 1e-9, 72, 14_400]) {
        withColumn({ auto: true, maxWidth, align: 'right' }, kind);
        expect(() => validateDocument(doc), `${kind} ${maxWidth}`).not.toThrow();
      }
      for (const maxWidth of [-1, -1e-9, 14_400.5, Number.NaN, Infinity, '72', null, { mm: 72 }]) {
        withColumn({ auto: true, maxWidth }, kind);
        expect(pathOf(doc), `${kind} ${String(maxWidth)}`).toBe('content[0].columns[1].maxWidth');
      }
      // On a fixed or fr column it is refused with its path; without a kind the column is.
      withColumn({ width: 100, maxWidth: 50 }, kind);
      expect(pathOf(doc)).toBe('content[0].columns[1].maxWidth');
      withColumn({ fr: 1, maxWidth: 50 }, kind);
      expect(pathOf(doc)).toBe('content[0].columns[1].maxWidth');
      withColumn({ maxWidth: 50 }, kind);
      expect(pathOf(doc)).toBe('content[0].columns[1]');
      withColumn({ auto: false, maxWidth: 50 }, kind);
      expect(pathOf(doc)).toBe('content[0].columns[1].auto');
      // Other keys stay refused.
      withColumn({ auto: true, minWidth: 10 }, kind);
      expect(pathOf(doc)).toBe('content[0].columns[1].minWidth');
      withColumn({ auto: true, maxWidth: 10, max: 10 }, kind);
      expect(pathOf(doc)).toBe('content[0].columns[1].max');
    }
  });

  it('takes whole numbers for keepLastRows and quietZone, within bounds', () => {
    const doc = base();
    for (const [value, ok] of [[0, true], [1000, true], [1.5, false], [1001, false], [1e9, false]] as const) {
      doc.content = [{ type: 'table', columns: [{ fr: 1 }], rows: [], keepLastRows: value }];
      if (ok) expect(() => validateDocument(doc)).not.toThrow();
      else expect(pathOf(doc)).toBe('content[0].keepLastRows');
    }
    for (const [value, ok] of [[0, true], [100, true], [0.5, false], [101, false], [1e9, false]] as const) {
      doc.content = [{ type: 'qr', payload: 'x', size: 50, quietZone: value, alt: 'x' }];
      if (ok) expect(() => validateDocument(doc)).not.toThrow();
      else expect(pathOf(doc)).toBe('content[0].quietZone');
    }
  });

  it('takes a creation date from the year 1000 to the year 9999', () => {
    const doc = base();
    for (const [date, ok] of [['0099-01-01', false], ['0999-12-31', false], ['1000-01-01', true], ['9999-12-31', true]] as const) {
      doc.meta.creationDate = date;
      if (ok) expect(() => validateDocument(doc)).not.toThrow();
      else expect(pathOf(doc)).toBe('meta.creationDate');
    }
  });

  it('bounds font sizes, line heights, space after and fractions', () => {
    const doc = base();
    for (const [key, value, path, ok] of [
      ['size', 0, 'size', false],
      ['size', 0.1, 'size', true],
      ['size', 2000, 'size', true],
      ['size', 2000.5, 'size', false],
      ['lineHeight', 0.05, 'lineHeight', false],
      ['lineHeight', 0.1, 'lineHeight', true],
      ['lineHeight', 14_400, 'lineHeight', true],
      ['lineHeight', 14_401, 'lineHeight', false],
      ['lineHeight', { em: 0.05 }, 'lineHeight.em', false],
      ['lineHeight', { em: 100 }, 'lineHeight.em', true],
      ['lineHeight', { em: 101 }, 'lineHeight.em', false],
      ['spaceAfter', { em: 100 }, 'spaceAfter.em', true],
      ['spaceAfter', { em: 100.5 }, 'spaceAfter.em', false],
      ['spaceAfter', 14_400, 'spaceAfter', true],
      ['spaceAfter', 14_401, 'spaceAfter', false],
    ] as const) {
      doc.content = [{ type: 'paragraph', content: ['x'], [key]: value }];
      if (ok) expect(() => validateDocument(doc), `${key} ${JSON.stringify(value)}`).not.toThrow();
      else expect(pathOf(doc), `${key} ${JSON.stringify(value)}`).toBe(`content[0].${path}`);
    }
    for (const [fr, ok] of [[1e-9, true], [1000, true], [0, false], [1001, false]] as const) {
      doc.content = [{ type: 'grid', columns: [{ fr }], cells: [] }];
      if (ok) expect(() => validateDocument(doc)).not.toThrow();
      else expect(pathOf(doc)).toBe('content[0].columns[0].fr');
    }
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

describe('the accepted extremes', () => {
  const { fonts } = basicFixture();
  const logo = new Uint8Array(readFileSync(new URL('./assets/logo.svg', import.meta.url)));
  /** The longest language tag accepted: 64 characters. */
  const longTag = `en${'-abcdefgh'.repeat(6)}-abcdefg`;

  it('writes valid PDF/A-2a with the longest strings, a long language tag and the largest page', { timeout: 120_000 }, async () => {
    expect(longTag).toHaveLength(64);
    const doc = {
      meta: { title: 'T'.repeat(32_767), author: 'Ä'.repeat(16_382), lang: longTag, creationDate: '1000-01-01', templateVersion: 'v'.repeat(32_767) },
      page: { width: 14_400, height: 14_400, margins: { top: 0, right: 0, bottom: 0, left: 0 } },
      style: { font: 'Inter', size: 2_000, lineHeight: { em: 1.2 } },
      content: [
        { type: 'paragraph', content: ['Groß'], lang: 'de-AT' },
        { type: 'section', lang: 'sr-Latn-RS', content: [{ type: 'paragraph', content: ['Zdravo'] }] },
        { type: 'image', asset: 'logo', maxWidth: 14_400, maxHeight: 2_000, alt: 'Ä'.repeat(16_382) },
        { type: 'qr', payload: 'https://example.org/', size: 2_000, alt: 'q'.repeat(32_767) },
      ],
    } as DocumentNode;
    const result = await render(doc, { fonts, assets: { logo: { type: 'svg', data: logo } } });
    expect(result.pageCount).toBeGreaterThanOrEqual(1);
    await checkPdf(result.pdf);
  });

  it('writes valid PDF/A-2a on a small page that still holds a line', { timeout: 120_000 }, async () => {
    const doc = {
      meta: { title: 'Klein', author: 'Example Author', lang: 'de', creationDate: '9999-12-31' },
      page: { width: 30, height: 12, margins: { top: 1, right: 1, bottom: 1, left: 1 } },
      style: { font: 'Inter', size: 4, lineHeight: 5 },
      content: [{ type: 'paragraph', content: ['Ja'] }],
    } as DocumentNode;
    const result = await render(doc, { fonts });
    expect(result.pageCount).toBe(1);
    await checkPdf(result.pdf);
  });
});

describe('the checkpoint of a validation', () => {
  it('stays with a validation while another one runs from inside its checkpoint', () => {
    // A signal's `aborted` getter is read at every checkpoint, so a caller's code can render or check from inside
    // one: the validation it starts has its own checkpoint, and the outer one keeps its own for every entry left.
    const { document } = basicFixture();
    const nested: DocumentNode = { ...document, style: { ...document.style, features: ['kern', 'liga', 'tnum'] } };
    const features = Array.from({ length: 10 }, () => 'tnum');
    let outer = 0;
    let inner = 0;
    checkTextInput({ paragraph: { type: 'paragraph', content: [{ text: 'a', features }] }, options: { style: { font: 'Inter' }, lang: 'en' } }, () => {
      outer += 1;
      if (outer === 1) {
        checkTree(nested, { checkpoint: () => (inner += 1) });
        checkTextInput({ paragraph: { type: 'paragraph', content: [{ text: 'b', features: ['kern'] }] }, options: { style: { font: 'Inter' }, lang: 'en' } }, () => (inner += 1));
      }
    });
    expect(outer).toBe(10);
    expect(inner).toBeGreaterThanOrEqual(4);
  });
});
