// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { FontBook } from '../fonts.ts';
import { breakLines } from '../text/lines.ts';
import type { Run } from '../text/lines.ts';
import type { Block, DocumentNode } from '../tree.ts';
import type { Item, ResolvedAssets, TagNode, TagRef, TagType, TokenLine } from './items.ts';
import { documentStyle, resolveStyle, spaceAfterOf } from './style.ts';
import type { ResolvedStyle } from './style.ts';
import { gridNaturalWidth, layoutGrid, layoutTable } from './table.ts';

/**
 * A piece of a block that pagination places as a whole: a line of a paragraph, a table row, an image.
 * Item coordinates are relative to the fragment: x from the left edge of the column, y from its top.
 */
export interface Fragment {
  height: number;
  items: Item[];
  /** `avoid`: do not start a page with this fragment if it can be helped; `forced`: always start one. */
  breakBefore: 'allowed' | 'avoid' | 'forced';
  /** The gap to the next fragment on the same page; dropped when the next fragment starts a page. */
  spaceAfter: number;
  lang?: string;
  /** Path of the block that owns the fragment, for example `content[2].content[0]`. */
  path: string;
  /** Set on an `avoid` that only keeps widows and orphans away; it is given up when it cannot be honoured. */
  soft?: true;
  /** The fragment that follows is kept on the same page as this one. */
  keepWithNext?: true;
  /** Dropped (laid out with height 0) when it would be the first thing on a page, like a spacer. */
  discardable?: true;
  /**
   * Shared, as the same array, by the rows of one table: its header rows as artifacts. When a row starts a
   * page and the fragment before it carries the same array, these are placed above it first.
   */
  repeat?: Fragment[];
  /** Named instead of `path` when a run of fragments kept together from this one fits on no page. */
  keepPath?: string;
}

/** The structure element new tags go under. Created on first use, so an empty section leaves no tag. */
export interface TagParent {
  /** The language in effect for the element: tags in another language carry their own `lang`. */
  lang: string;
  id(): number;
}

export interface LayoutContext {
  book: FontBook;
  assets: ResolvedAssets;
  /** The style blocks inherit: the document's, with the language of the enclosing section. */
  style: ResolvedStyle;
  /** Called once per block laid out and once per page started. */
  checkpoint(): void;
  /** Adds a structure element to `tags` and returns its id. */
  newTag(type: TagType, parent: number, extra?: { lang?: string; alt?: string }): number;
  /** The structure tree so far, in document order; `tags[0]` is the `Document`. */
  tags: TagNode[];
  parent: TagParent;
  /** Path of the block being laid out, named in errors. */
  path: string;
  /** Set for headers and footers: items become pagination artifacts and no tags are made. */
  artifact?: 'pagination';
}

/** A context for laying out `doc`, with a structure tree that holds only the `Document` element. */
export function createLayoutContext(
  doc: DocumentNode,
  book: FontBook,
  options: { assets?: ResolvedAssets; checkpoint?: () => void } = {},
): LayoutContext {
  const tags: TagNode[] = [{ id: 0, type: 'Document', parent: null, lang: doc.meta.lang }];
  return {
    book,
    assets: options.assets ?? {},
    style: documentStyle(doc),
    checkpoint: options.checkpoint ?? (() => {}),
    newTag(type, parent, extra = {}) {
      const id = tags.length;
      tags.push({
        id,
        type,
        parent,
        ...(extra.lang !== undefined ? { lang: extra.lang } : {}),
        ...(extra.alt !== undefined ? { alt: extra.alt } : {}),
      });
      return id;
    },
    tags,
    parent: { lang: doc.meta.lang, id: () => 0 },
    path: '',
  };
}

/** The fragments of a list of blocks, one after the other; `base` is the path of the list. */
export function layoutBlocks(blocks: Block[], width: number, ctx: LayoutContext, base: string): Fragment[] {
  return blocks.flatMap((block, index) => layoutBlock(block, width, { ...ctx, path: `${base}[${index}]` }));
}

/** Lays out one block in a column of `width` points. `ctx.path` is the block's path. */
export function layoutBlock(block: Block, width: number, ctx: LayoutContext): Fragment[] {
  ctx.checkpoint();
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return layoutText(block, width, ctx);
    case 'group':
      return layoutGroup(block, width, ctx);
    case 'section':
      return layoutSection(block, width, ctx);
    case 'pageBreak':
      return [{ height: 0, items: [], breakBefore: 'forced', spaceAfter: 0, path: ctx.path }];
    case 'spacer':
      return [{ height: block.height, items: [], breakBefore: 'allowed', spaceAfter: 0, path: ctx.path, discardable: true }];
    case 'table':
      return layoutTable(block, width, ctx);
    case 'grid':
      return layoutGrid(block, width, ctx);
    default:
      throw new RenderError('DOCUMENT_INVALID', 'block type not supported yet', { path: ctx.path });
  }
}

/**
 * The width a block takes when nothing limits it, used for `auto` table and grid columns: the widest line
 * of a paragraph or heading between forced breaks, the widest block of a group or section, a grid's
 * columns at their natural widths. Block types without a natural width count as 0.
 */
export function naturalWidth(block: Block, ctx: LayoutContext): number {
  switch (block.type) {
    case 'paragraph':
    case 'heading': {
      const style = resolveStyle(ctx.style, block);
      const lines = breakLines(runsOf(block, ctx), Infinity, {
        align: 'left',
        lineHeight: style.lineHeight,
        hyphenate: false,
        book: ctx.book,
        fallback: { face: faceOf(ctx.book, style), size: style.size },
      });
      return Math.max(0, ...lines.map((line) => line.width));
    }
    case 'group':
    case 'section':
      return Math.max(0, ...block.content.map((child) => naturalWidth(child, ctx)));
    case 'grid':
      return gridNaturalWidth(block, ctx);
    default:
      return 0;
  }
}

/** Marks a fragment `avoid` for a keep; a forced break stays forced. */
export const avoidBreak = (fragment: Fragment): void => {
  if (fragment.breakBefore === 'forced') return;
  fragment.breakBefore = 'avoid';
  delete fragment.soft;
};

type TextBlock = Extract<Block, { type: 'paragraph' | 'heading' }>;

const DIGITS = '0123456789';

const faceOf = (book: FontBook, style: ResolvedStyle) => book.face(style.font, style.weight, style.italic);

/** The runs of a text block, text cleaned, each in its resolved style. */
function runsOf(block: TextBlock, ctx: LayoutContext): Run[] {
  const { book } = ctx;
  const blockStyle = resolveStyle(ctx.style, block);
  return block.content.map((inline): Run => {
    const style = typeof inline === 'object' && 'text' in inline ? resolveStyle(ctx.style, block, inline) : blockStyle;
    const run = { face: faceOf(book, style), size: style.size, color: style.color, features: style.features, lang: style.lang };
    if (typeof inline === 'string') return { ...run, text: book.cleanText(inline) };
    if ('text' in inline) return { ...run, text: book.cleanText(inline.text) };
    return { ...run, text: '', token: 'pageNumber' in inline ? 'pageNumber' : 'pageCount' };
  });
}

/**
 * One fragment per line. The second and the last line avoid a break before them (no single first line at
 * the bottom of a page, no single last line at the top); a heading keeps with what follows. The tag is made
 * with the first item, so a paragraph without visible text has none.
 */
function layoutText(block: TextBlock, width: number, ctx: LayoutContext): Fragment[] {
  const { book } = ctx;
  const style = resolveStyle(ctx.style, block);
  let runs = runsOf(block, ctx);
  // Nothing visible: one empty line of the paragraph's line height.
  if (runs.every((run) => !run.token && book.visibleText(run.text).trim() === '')) runs = [];
  const lines = breakLines(runs, width, {
    align: style.align,
    lineHeight: style.lineHeight,
    hyphenate: style.hyphenate,
    book,
    fallback: { face: faceOf(book, style), size: style.size },
  });

  let tag: number | undefined;
  const ref = (): TagRef => {
    if (ctx.artifact) return { artifact: ctx.artifact };
    tag ??= ctx.newTag(
      block.type === 'heading' ? `H${block.level}` : 'P',
      ctx.parent.id(),
      style.lang !== ctx.parent.lang ? { lang: style.lang } : {},
    );
    return { tag };
  };

  const fragments = lines.map((line, index): Fragment => {
    // Half the leading above the line box, half below.
    const baseline = (line.height - line.ascent - line.descent) / 2 + line.ascent;
    const tokenLine: TokenLine | undefined = line.runs.some((run) => run.token)
      ? { align: style.align, width }
      : undefined;
    const items: Item[] = [];
    for (const run of line.runs) {
      if (run.text === '') continue;
      // Exactly the text that is drawn; a page token may show any digits.
      book.assertGlyphs(run.face, run.token ? DIGITS + run.text.slice(3) : run.text);
      items.push({
        kind: 'text',
        x: run.x,
        baseline,
        text: run.text,
        face: run.face,
        size: run.size,
        color: run.color,
        features: run.features,
        ...(run.token ? { token: run.token } : {}),
        ...(tokenLine ? { line: tokenLine } : {}),
        ...ref(),
      });
    }
    const last = index === lines.length - 1;
    const widowOrOrphan = index > 0 && (index === 1 || last);
    return {
      height: line.height,
      items,
      breakBefore: widowOrOrphan ? 'avoid' : 'allowed',
      spaceAfter: last ? spaceAfterOf(style) : 0,
      lang: style.lang,
      path: ctx.path,
      ...(widowOrOrphan ? { soft: true as const } : {}),
    };
  });
  if (block.type === 'heading') fragments[fragments.length - 1]!.keepWithNext = true;
  return fragments;
}

/** A group adds no tag; it can keep its content together and with what follows. */
function layoutGroup(block: Extract<Block, { type: 'group' }>, width: number, ctx: LayoutContext): Fragment[] {
  const fragments = layoutBlocks(block.content, width, ctx, `${ctx.path}.content`);
  if (block.keepTogether) fragments.slice(1).forEach(avoidBreak);
  const last = fragments[fragments.length - 1];
  if (block.keepWithNext && last) last.keepWithNext = true;
  return fragments;
}

/** A section starts a page and is tagged `Sect`, with its language when it sets another one. */
function layoutSection(block: Extract<Block, { type: 'section' }>, width: number, ctx: LayoutContext): Fragment[] {
  const outer = ctx.parent;
  let id: number | undefined;
  const parent: TagParent = {
    lang: block.lang ?? outer.lang,
    id: () =>
      (id ??= ctx.newTag('Sect', outer.id(), block.lang !== undefined && block.lang !== outer.lang ? { lang: block.lang } : {})),
  };
  const style = block.lang !== undefined ? { ...ctx.style, lang: block.lang } : ctx.style;
  const fragments = layoutBlocks(block.content, width, { ...ctx, parent, style }, `${ctx.path}.content`);
  const first = fragments[0];
  if (first) {
    first.breakBefore = 'forced';
    delete first.soft;
  }
  return fragments;
}
