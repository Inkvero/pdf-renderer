// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every number of the document tree, set to values at and far beyond its bounds: each case is refused as
// DOCUMENT_INVALID with the path of the field, or renders. A value the tree accepts may still give content
// that cannot be placed (a header in a margin of 0), which is LAYOUT_IMPOSSIBLE. No case may end in another
// error.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { render, validateDocument } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { basicFixture } from './support/fixtures.ts';

const { fonts } = basicFixture();
const logo = new Uint8Array(readFileSync(new URL('./assets/logo.svg', import.meta.url)));
const assets = { logo: { type: 'svg' as const, data: logo } };

const p = (text: string): Record<string, unknown> => ({ type: 'paragraph', content: text === '' ? [] : [text] });

/** One page that holds every number the tree has. */
function documentOf(): Record<string, any> {
  return {
    meta: { title: 'Zahlen', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
    page: {
      width: 595.28,
      height: 841.89,
      margins: { top: 72, right: 56, bottom: 72, left: 64 },
      header: { content: [p('Kopf')], offset: 20 },
      footer: { content: [p('Fuß')], offset: 20 },
    },
    style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 4 },
    content: [
      { type: 'paragraph', content: [{ text: 'Text', size: 10 }], size: 10, lineHeight: { em: 1.4 }, spaceAfter: { em: 1 } },
      { type: 'heading', level: 1, content: ['Titel'], weight: 700 },
      {
        type: 'table',
        // The first column holds no text, so a width of 0 leaves nothing without room.
        columns: [{ width: 100 }, { fr: 1 }, { auto: true }],
        header: [[p(''), p('Posten'), p('Betrag')]],
        rows: [[p(''), p('Wartung'), p('45,00')]],
        inset: 2,
        gutter: 4,
        keepLastRows: 1,
      },
      { type: 'grid', columns: [{ fr: 1 }], cells: [[p('Zelle')]], gutter: 0 },
      { type: 'box', content: [p('Rahmen')], stroke: { width: 0.5, color: '#000000' }, radius: 2, inset: 3 },
      { type: 'line', width: 100, thickness: 0.5 },
      { type: 'checkbox', size: 10, label: ['Ja'] },
      { type: 'image', asset: 'logo', maxWidth: 50, maxHeight: 20, alt: 'Logo' },
      { type: 'qr', payload: 'x', size: 60, quietZone: 4, alt: 'QR-Code' },
      { type: 'placed', x: 10, y: 10, width: 100, height: 30, content: [] },
      { type: 'spacer', height: 10 },
    ],
  };
}

/** The path of every number in `documentOf()`, `lineHeight` and `spaceAfter` as points and as `em`. */
const FIELDS = [
  'page.width', 'page.height', 'page.margins.top', 'page.margins.right', 'page.margins.bottom', 'page.margins.left',
  'page.header.offset', 'page.footer.offset',
  'style.size', 'style.lineHeight', 'style.lineHeight.em', 'style.spaceAfter', 'style.spaceAfter.em',
  'content[0].size', 'content[0].lineHeight', 'content[0].lineHeight.em', 'content[0].spaceAfter', 'content[0].spaceAfter.em',
  'content[0].content[0].size', 'content[1].level', 'content[1].weight',
  'content[2].columns[0].width', 'content[2].columns[1].fr', 'content[2].inset', 'content[2].gutter', 'content[2].keepLastRows',
  'content[3].gutter', 'content[4].stroke.width', 'content[4].radius', 'content[4].inset',
  'content[5].width', 'content[5].thickness', 'content[6].size', 'content[7].maxWidth', 'content[7].maxHeight',
  'content[8].size', 'content[8].quietZone', 'content[9].x', 'content[9].y', 'content[9].width', 'content[9].height',
  'content[10].height',
];

const VALUES = [0, -0, -1, 1e-300, 0.5, 1e7, 1e21, 1.5e21, 1e300, Number.NaN, Infinity, -Infinity];
/** Beyond every bound of the tree. */
const ALWAYS_REFUSED = new Set([1e7, 1e21, 1.5e21, 1e300, Number.NaN, Infinity, -Infinity]);

/** Sets the number at `path` (`a.b[2].c`), making `{ em }` where the path ends in `.em`. */
function set(doc: Record<string, any>, path: string, value: number): void {
  const keys = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  let at: any = doc;
  for (const key of keys.slice(0, -1)) {
    if (typeof at[key] !== 'object') at[key] = {};
    at = at[key];
  }
  at[keys[keys.length - 1]!] = value;
}

describe('every number of the tree', () => {
  it('is refused with its path or renders, for values far beyond its bounds too', { timeout: 300_000 }, async () => {
    expect(validateDocument(documentOf())).toBeTruthy();
    const outcomes = { refused: 0, rendered: 0, impossible: 0 };
    const unexpected: string[] = [];
    for (const field of FIELDS) {
      for (const value of VALUES) {
        const doc = documentOf();
        set(doc, field, value);
        const name = `${field} = ${String(value)}`;
        let valid = true;
        try {
          validateDocument(doc);
        } catch {
          valid = false;
        }
        try {
          await render(doc as DocumentNode, { fonts, assets });
          if (ALWAYS_REFUSED.has(value)) unexpected.push(`${name}: rendered`);
          outcomes.rendered += 1;
        } catch (error) {
          if (!(error instanceof RenderError)) {
            unexpected.push(`${name}: ${String(error)}`);
          } else if (valid && error.code === 'LAYOUT_IMPOSSIBLE') {
            outcomes.impossible += 1;
          } else if (error.code !== 'DOCUMENT_INVALID' || error.details.path !== field) {
            unexpected.push(`${name}: ${error.code} ${JSON.stringify(error.details)} ${error.message}`);
          } else {
            outcomes.refused += 1;
          }
        }
      }
    }
    expect(unexpected).toEqual([]);
    expect(outcomes.refused + outcomes.rendered + outcomes.impossible).toBe(FIELDS.length * VALUES.length);
    if (process.env.NUMBER_FUZZ_REPORT) process.stdout.write(`number fuzz: ${JSON.stringify(outcomes)}\n`);
  });

  it('refuses an SVG whose view box is too small to place as ASSET_INVALID', async () => {
    const tiny = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1e-20 1e-20"><rect width="1e-20" height="1e-20"/></svg>');
    const doc = documentOf();
    const error = await render(doc as DocumentNode, { fonts, assets: { logo: { type: 'svg', data: tiny } } }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('ASSET_INVALID');
    expect((error as RenderError).details).toEqual({ asset: 'logo', reason: 'the SVG width and height must each be from 0.01 to 100000' });
  });
});
