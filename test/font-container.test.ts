// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The container of a font file, checked before the font library reads it: the kinds of file read, and a table
// directory whose tables lie inside the file. The files are built here from the repository's Inter.

import { describe, expect, it } from 'vitest';
import { RenderError, paragraph, render } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';

const document: DocumentNode = {
  meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [paragraph(['Seeds and bulbs, ready to plant.'])],
};

const refusal = async (data: Uint8Array): Promise<RenderError> => {
  try {
    await render(document, { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }] });
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected the render to fail');
};

/** Inter's bytes with the first four replaced by `tag`. */
const tagged = (tag: string): Uint8Array => {
  const data = new Uint8Array(loadFont('Inter-Regular.ttf'));
  for (let i = 0; i < 4; i += 1) data[i] = tag.charCodeAt(i);
  return data;
};

describe('the container of a font file', () => {
  it('refuses a WOFF2 file, naming what to pass instead', async () => {
    const error = await refusal(tagged('wOF2'));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.message).toBe('Font "Inter" cannot be used: a WOFF2 file is not read; pass the TrueType or OpenType file.');
  });

  it('refuses a font collection and a file of no known kind', async () => {
    for (const tag of ['ttcf', 'abcd']) expect((await refusal(tagged(tag))).code).toBe('DOCUMENT_INVALID');
  });

  it('refuses two tables of the same tag', async () => {
    const data = new Uint8Array(loadFont('Inter-Regular.ttf'));
    // The second record of the directory given the first one's tag.
    data.copyWithin(12 + 16, 12, 12 + 4);
    expect((await refusal(data)).code).toBe('DOCUMENT_INVALID');
  });

  it('reads the TrueType file itself', async () => {
    const result = await render(document, { fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') }] });
    expect(result.pdf.length).toBeGreaterThan(0);
  });
});
