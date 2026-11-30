// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { FontBook } from '../fonts.ts';
import { breakLines } from '../text/lines.ts';
import type { Run } from '../text/lines.ts';
import type { Block, DocumentNode } from '../tree.ts';
import type { Item, LaidOut, TagNode } from './items.ts';
import { resolveStyle } from './style.ts';
import type { ResolvedStyle, StyledBlock } from './style.ts';

type TextBlock = Extract<Block, { type: 'paragraph' | 'heading' }>;

const isTextBlock = (block: Block): block is TextBlock => block.type === 'paragraph' || block.type === 'heading';

/** What page tokens show while the document has one page. */
const TOKEN_VALUES = { pageNumber: '1', pageCount: '1' } as const;

const faceOf = (book: FontBook, style: ResolvedStyle) => book.face(style.font, style.weight, style.italic);

/** The runs of a text block, text cleaned, each in its resolved style. */
function runsOf(doc: DocumentNode, block: TextBlock, book: FontBook): Run[] {
  const blockStyle = resolveStyle(doc, block as StyledBlock);
  return block.content.map((inline): Run => {
    const style = typeof inline === 'object' && 'text' in inline ? resolveStyle(doc, block as StyledBlock, inline) : blockStyle;
    const run = {
      face: faceOf(book, style),
      size: style.size,
      color: style.color,
      features: style.features,
      lang: style.lang,
    };
    if (typeof inline === 'string') return { ...run, text: book.cleanText(inline) };
    if ('text' in inline) return { ...run, text: book.cleanText(inline.text) };
    const token = 'pageNumber' in inline ? 'pageNumber' : 'pageCount';
    return { ...run, text: '', token };
  });
}

/** Throws MISSING_GLYPH for the first character of the document's text that its face cannot draw. */
export function checkGlyphs(doc: DocumentNode, book: FontBook): void {
  for (const block of doc.content) {
    if (!isTextBlock(block)) continue;
    const hyphen = resolveStyle(doc, block as StyledBlock).hyphenate;
    for (const run of runsOf(doc, block, book)) {
      if (run.token) book.assertGlyphs(run.face, '0123456789');
      book.assertGlyphs(run.face, run.text.replaceAll('\n', ''));
      if (hyphen || run.text.includes('­')) book.assertGlyphs(run.face, '-');
    }
  }
}

/** Places paragraphs and headings top to bottom on one page, from the top margin. */
export function layoutDocument(doc: DocumentNode, book: FontBook): LaidOut {
  const { width: pageWidth, height: pageHeight, margins } = doc.page;
  const bodyWidth = pageWidth - margins.left - margins.right;
  const tags: TagNode[] = [{ id: 0, type: 'Document', parent: null, lang: doc.meta.lang }];
  const items: Item[] = [];
  let y = margins.top;

  doc.content.forEach((block, index) => {
    if (!isTextBlock(block)) {
      throw new RenderError('DOCUMENT_INVALID', 'block type not supported yet', { path: `content[${index}]` });
    }
    const style = resolveStyle(doc, block as StyledBlock);
    const tag = tags.length;
    tags.push({
      id: tag,
      type: block.type === 'heading' ? (`H${block.level}` as const) : 'P',
      parent: 0,
      ...(style.lang !== doc.meta.lang ? { lang: style.lang } : {}),
    });

    const lines = breakLines(runsOf(doc, block, book), bodyWidth, {
      align: style.align,
      lineHeight: style.lineHeight,
      hyphenate: style.hyphenate,
      book,
      fallback: { face: faceOf(book, style), size: style.size },
    });
    for (const line of lines) {
      // Half the leading above the line box, half below.
      const baseline = y + (line.height - line.ascent - line.descent) / 2 + line.ascent;
      for (const run of line.runs) {
        items.push({
          kind: 'text',
          x: margins.left + run.x,
          baseline,
          text: run.token ? TOKEN_VALUES[run.token] : run.text,
          face: run.face,
          size: run.size,
          color: run.color,
          features: run.features,
          tag,
        });
      }
      y += line.height;
    }
    y += style.spaceAfter;
  });

  return { pages: [{ width: pageWidth, height: pageHeight, items }], tags };
}
