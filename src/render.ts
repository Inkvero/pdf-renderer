// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { FontBook } from './fonts.ts';
import type { FontInput } from './fonts.ts';
import { sha256 } from './hash.ts';
import { createLayoutContext } from './layout/blocks.ts';
import { paginate } from './layout/paginate.ts';
import { validateDocument } from './validate.ts';
import { renderer } from './version.ts';
import { PdfkitWriter } from './writer-pdfkit.ts';

export interface Limits {
  maxPages: number;
  maxInputBytes: number;
}

export interface RenderOptions {
  fonts: FontInput[];
  assets?: Record<string, { type: 'png' | 'svg'; data: Uint8Array }>;
  signal?: AbortSignal;
  timeoutMs?: number;
  limits?: Partial<Limits>;
}

export interface RenderResult {
  pdf: Uint8Array;
  /** SHA-256 of `pdf`, lower-case hex. */
  sha256: string;
  pageCount: number;
  /** Names the renderer, version and conformance level; also written as the PDF producer. */
  renderer: string;
  /** `meta.templateVersion` of the document, when it has one. */
  templateVersion?: string;
}

/** Lays out a document description and writes it as tagged PDF/A-2a. The same input gives the same bytes. */
export async function render(document: unknown, options: RenderOptions): Promise<RenderResult> {
  const doc = validateDocument(document);
  const book = new FontBook(options.fonts);
  // Glyphs are checked as text is laid out, on exactly the text that is drawn.
  const ctx = createLayoutContext(doc, book, { checkpoint: () => {} });
  const laidOut = paginate(doc, ctx);
  const pdf = await new PdfkitWriter().write(laidOut, {
    title: doc.meta.title,
    author: doc.meta.author,
    lang: doc.meta.lang,
    creationDate: doc.meta.creationDate,
    producer: renderer,
  });
  return {
    pdf,
    sha256: sha256(pdf),
    pageCount: laidOut.pages.length,
    renderer,
    ...(doc.meta.templateVersion !== undefined ? { templateVersion: doc.meta.templateVersion } : {}),
  };
}
