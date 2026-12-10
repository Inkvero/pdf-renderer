// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The bytes of every checkbox shape, pinned, so that a change to how a checkbox is laid out shows.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { box, checkbox, grid, mm, paragraph, placed, render, table, text } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { DocumentNode } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { renderer } from '../src/version.ts';
import { basicFixture } from './support/fixtures.ts';

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/**
 * The sha256 of a PDF without what names the version that wrote it (the producer and the file identifier).
 * The pinned bytes stay the same from one release to the next only while the version string keeps its
 * length: a longer one, such as 0.10.0, moves the offsets of the cross-reference table and the length of the
 * XMP metadata.
 */
const unnamedHash = (pdf: Uint8Array): string => {
  const bytes = Buffer.from(pdf).toString('latin1');
  const unnamed = bytes.replaceAll(renderer, 'inkvero-pdf-renderer').replace(/\/ID \[<[0-9a-f]{32}> <[0-9a-f]{32}>\]/, '/ID []');
  return createHash('sha256').update(unnamed, 'latin1').digest('hex');
};

const LONG = Array.from({ length: 14 }, (_, i) => `Wort${i + 1}`).join(' ');
const SMALL = { width: 300, height: 260, margins: { top: 40, right: 20, bottom: 20, left: 20 } };
const documentOf = (content: DocumentNode['content'], page: Partial<DocumentNode['page']> = {}): DocumentNode => ({
  meta: { title: 'Ankreuzfelder', author: 'Example Author', lang: 'de', creationDate: '2026-12-10' },
  page: { ...SMALL, ...page },
  style: { font: 'Inter', size: 10 },
  content,
});

const inGrid = grid({
  columns: [{ auto: true }, { auto: true }, { fr: 1 }],
  cells: [[checkbox({ label: ['Ja'] }), checkbox({ label: ['Haustier'], checked: true }), paragraph(['Rest'])]],
  gutter: mm(3),
});
const inTable = table({ columns: [{ auto: true }, { auto: true }], rows: [[checkbox({ label: ['Verloren'] }), checkbox({ label: ['Sonstiges'] })]], rules: true });

describe('the bytes of every checkbox shape', () => {
  const shapes: [string, DocumentNode['content'], Partial<DocumentNode['page']>?][] = [
    ['without a label', [checkbox()]],
    ['with a label', [checkbox({ label: ['Einverstanden'] })]],
    ['checked', [checkbox({ checked: true, size: 10, label: ['Gelesen'] }), checkbox({ checked: true })]],
    ['with a wrapped label', [checkbox({ size: 9, label: [LONG] }), paragraph(['Danach'])]],
    ['in an auto column of a grid', [inGrid]],
    ['in an auto column of a table', [inTable]],
    ['in a box', [box([checkbox({ label: ['Im Rahmen'] })], { stroke: { width: 0.5, color: '#333333' }, inset: 4 })]],
    ['in a header band', [paragraph(['Text'])], { header: { content: [checkbox({ size: 8, checked: true, label: ['Kopf'] })] } }],
    ['in a placed block', [placed({ x: 150, y: 10, width: 120, height: 30, content: [checkbox({ label: ['Platziert'] })] }), paragraph(['Text'])]],
    ['with a label taller than the square', [checkbox({ size: 6, label: [text('Gross', { size: 20 })] })]],
    ['with a label shorter than the square', [checkbox({ size: 30, label: [text('Klein', { size: 7 })] })]],
  ];
  // As version 0.4.0 wrote them.
  const PINNED: Record<string, string> = {
    'without a label': 'df6cd8f039491e7259e473ba776c78d77eef081001e410467feeb6b4776677cf',
    'with a label': '2233c6554b1aa98538158029fc22103df18c632ece7f9abb2efbad667cbed010',
    checked: '25a22d56c9a4cee1dfc6143fb904aec9b2ffecf50d79d716456b9da579233d6d',
    'with a wrapped label': 'e4a7e87d85eb4da25ce8ef022119310ad9684f4957849641b3e3794f84866d6c',
    'in an auto column of a grid': '338d02c73f7687cadd275687ef95b6f437cda18a023fd3d426ac3952410cf281',
    'in an auto column of a table': '2ee192640cf84e8eccb72c4b18d3c0978fca825f28c72130276a490646ac326e',
    'in a box': 'b37c0e1f47a183aff1cb8254fef1edae70d6da6da36adaf5730033c82623e981',
    'in a header band': '1834666dff7307751d65521d2b2e33e6c51a0226296d614281c6b3ff2cc6a3c8',
    'in a placed block': '4029b4822cbaf1b16fce6cda4b29c7edb8471cd152fc5f83f22d3f10ec390f75',
    'with a label taller than the square': 'cbfc2ed4fd3efbc2824a7a6c3efa406093c98ed0d84251d38e7afc535e3a98ad',
    'with a label shorter than the square': '712266d9cafbdf5bec82b5ce4dbbc72b19a6ae9243ef768c731f518f938f4a49',
  };

  it.each(shapes)('stay as they were: %s', { timeout: 30_000 }, async (name, content, page = {}) => {
    const { pdf } = await render(documentOf(content, page), { fonts });
    expect(unnamedHash(pdf)).toBe(PINNED[name]);
  });

  it('pin auto columns whose labels are each on one line', () => {
    for (const block of [inGrid, inTable]) {
      const doc = validateDocument(documentOf([block]));
      const [page] = paginate(doc, createLayoutContext(doc, book)).pages;
      const lines = new Map<number, Set<number>>();
      for (const item of page!.items) {
        if (item.kind !== 'text' || !('tag' in item) || item.text === 'Rest') continue;
        lines.set(item.tag, (lines.get(item.tag) ?? new Set()).add(item.baseline));
      }
      expect([...lines.values()].map((baselines) => baselines.size)).toEqual([1, 1]);
    }
  });
});
