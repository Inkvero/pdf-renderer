// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as entry from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';

describe('the public entry', () => {
  it('exports exactly these values', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'A4', 'RenderError', 'box', 'checkbox', 'grid', 'group', 'heading', 'image', 'line', 'mm', 'pageBreak', 'pageCount',
      'pageNumber', 'paragraph', 'placed', 'qr', 'render', 'section', 'spacer', 'table', 'text', 'validateDocument', 'version',
    ]);
  });

  it('exports exactly these types', () => {
    const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const types = [...source.matchAll(/export type \{([^}]*)\}/g)].flatMap((m) => m[1]!.split(',').map((name) => name.trim()).filter(Boolean));
    expect(types.sort()).toEqual([
      'Band', 'Block', 'Column', 'DocumentNode', 'FontInput', 'Inline', 'Limits', 'PageSetup', 'ParagraphStyle', 'RenderErrorCode',
      'RenderOptions', 'RenderResult', 'Size', 'TextStyle',
    ]);
  });

  it('types a document style with a font as required, and a text run without a line height', () => {
    const meta = { title: 't', author: 'a', lang: 'en', creationDate: '2026-12-01' };
    const page = { ...entry.A4, margins: { top: 10, right: 10, bottom: 10, left: 10 } };
    // @ts-expect-error a document needs a style
    const noStyle: DocumentNode = { meta, page, content: [] };
    // @ts-expect-error the style needs a font
    const noFont: DocumentNode = { meta, page, style: { size: 10 }, content: [] };
    // @ts-expect-error a text run has no line height
    const run = entry.text('x', { lineHeight: 12 });
    expect([noStyle, noFont, run]).toHaveLength(3);
  });
});
