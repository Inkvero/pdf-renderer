// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { FontBook } from '../fonts.ts';
import { multiply } from '../path.ts';
import { qrRects } from '../qr.ts';
import { bidiRuns, firstMissing } from '../text/bidi-runs.ts';
import { checkRightToLeft, needsBidi, splitByFace } from '../text/faces.ts';
import { breakLines, capOf, MAX_LINE } from '../text/lines.ts';
import type { TextBound } from '../text/lines.ts';
import type { Run } from '../text/lines.ts';
import type { Block, DocumentNode, Inline, Inset } from '../tree.ts';
import { EPSILON, mm } from '../units.ts';
import { countItems, translate } from './items.ts';
import type { Item, ResolvedAssets, Shape, TagNode, TagRef, TagType, TokenLine } from './items.ts';
import { documentStyle, resolveStyle, spaceAfterOf, toPoints } from './style.ts';
import type { ResolvedStyle } from './style.ts';
import type { TokenReserve } from './page-tokens.ts';
import { CELL_SLACK, extent, gridNaturalWidth, layoutGrid, layoutTable } from './table.ts';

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
  /** A spacer with `keep`: never dropped, but passed over, like any spacer, by a keep with the next block. */
  keptSpacer?: true;
  /**
   * Set on a kept spacer that avoids a break only because the block before it keeps with the next one: when
   * no visible block follows, it gives that up, so a heading does not move for spacers alone.
   */
  carried?: true;
  /**
   * Shared, as the same array, by the rows of one table: its header rows as artifacts. When a row starts a
   * page and the fragment before it carries the same array, these are placed above it first.
   */
  repeat?: Fragment[];
  /**
   * Set while groups with `keepTogether: 'ifFits'` keep this fragment: the innermost of them (the ones around it
   * keep the fragment too), how many of them pagination has given up, outermost first, and how the fragment broke
   * before they kept it, which it gets back with the last one.
   */
  ifFits?: { kept: Kept; released: number; breakBefore: Fragment['breakBefore']; soft?: true };
  /** Named instead of `path` when a run of fragments kept together from this one fits on no page. */
  keepPath?: string;
  /**
   * Set on a row of a table with `splitRows`: cuts the row so that its first piece is at most `room` high.
   * Returns nothing when no cut is allowed there; with `force`, on a page that holds nothing else to move,
   * it gives up widow and orphan control and throws when even then no piece fits.
   */
  split?: (room: number, force: boolean) => SplitFragment | undefined;
  /**
   * The height the fragment needs on its page from its top, when that is more than its own height: the side of a
   * beside block, drawn by the content's first fragment, which the content runs beside. What follows the fragment is
   * still placed below its own height.
   */
  reserve?: number;
  /**
   * The last fragment of the content of a beside block: what follows it starts no higher than the bottom of any
   * reserve placed earlier on the same page, so it never comes up beside the side.
   */
  clearsSide?: true;
}

/** The two pieces of a fragment cut for a page break: `head` ends the page, `tail` starts the next. */
export interface SplitFragment {
  head: Fragment;
  tail: Fragment;
}

/** What a `placed` block draws: items in page coordinates, on the first page or on every page. */
export interface PlacedDrawing {
  pages: 'first' | 'all';
  items: Item[];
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
  /**
   * Called once per block laid out, once per page started and inside every loop whose length depends on
   * the input (lines, break opportunities, rows, drawn shapes); throws to stop the layout on a time limit
   * or an abort.
   */
  checkpoint(): void;
  /** Adds a structure element to `tags`, charged as one item, and returns its id. */
  newTag(type: TagType, parent: number, extra?: { lang?: string; alt?: string }): number;
  /**
   * Charges `items` positioned items and `segments` segments of path data to the render, before they are
   * made; throws `LIMIT_EXCEEDED` past `maxItems` or `maxPathSegments`.
   */
  charge(items: number, segments?: number): void;
  /** What has been charged so far, shared by every context made from this one. */
  budget: Budget;
  /** The structure tree so far, in document order; `tags[0]` is the `Document`. */
  tags: TagNode[];
  parent: TagParent;
  /** Path of the block being laid out, named in errors. */
  path: string;
  /** Filled while the content is laid out, in document order; pagination draws these on the pages. */
  placed: PlacedDrawing[];
  /** Set for headers and footers: items become pagination artifacts and no tags are made. */
  artifact?: 'pagination';
  /**
   * The height the lines of one paragraph cannot pass without the document failing anyway: in the flow,
   * `maxPages` page bodies; inside an unbreakable block, what that block may be. Line breaking stops there.
   */
  textBound?: TextBound;
  /** The height of the page body, while the content is laid out for pagination. */
  pageBody?: number;
  /**
   * Set when the document's `style.leading` is `'between'`: a line is a fragment from the cap top of its tallest
   * run to its baseline, and the extra line distance is the space after every line but the last. Absent for
   * `'around'`, the default.
   */
  leading?: 'between';
  /**
   * Set for headers and footers laid out once the page count is known: page tokens are measured as the numbers
   * the document prints (see `TokenReserve`) instead of `'000'`.
   * @internal
   */
  tokenReserve?: TokenReserve;
}

/**
 * The context for the content of an unbreakable block that fails with `fail` when taller than `height`.
 * The outermost such block decides: what fails first is the fragment the flow places.
 */
export const containedIn = (ctx: LayoutContext, height: number, fail: () => RenderError): LayoutContext =>
  ctx.textBound?.contained ? ctx : { ...ctx, textBound: { height, fail, contained: true } };

/**
 * The context for the content of an unbreakable fragment with path `path`, which pagination refuses when it is
 * taller than the page body.
 */
export const onOnePage = (ctx: LayoutContext, path: string): LayoutContext =>
  ctx.pageBody === undefined
    ? ctx
    : containedIn(ctx, ctx.pageBody + EPSILON, () => new RenderError('LAYOUT_IMPOSSIBLE', 'a part of the content is taller than the page body', { path }));

/** Items (and structure elements) and path segments charged so far. */
export interface Budget {
  items: number;
  segments: number;
  /** The limit `items` is charged against. */
  maxItems: number;
}

/**
 * A context for laying out `doc`, with a structure tree that holds only the `Document` element. `limits`
 * bounds the items and path segments the layout makes; without it, there is no bound.
 */
export function createLayoutContext(
  doc: DocumentNode,
  book: FontBook,
  options: { assets?: ResolvedAssets; checkpoint?: () => void; limits?: { maxItems?: number; maxPathSegments?: number } } = {},
): LayoutContext {
  const tags: TagNode[] = [{ id: 0, type: 'Document', parent: null, lang: doc.meta.lang }];
  const maxItems = options.limits?.maxItems ?? Infinity;
  const maxSegments = options.limits?.maxPathSegments ?? Infinity;
  const budget: Budget = { items: 0, segments: 0, maxItems };
  const charge = (items: number, segments = 0): void => {
    budget.items += items;
    if (budget.items > maxItems) {
      throw new RenderError('LIMIT_EXCEEDED', `the document needs more than ${maxItems} items`, { limit: 'maxItems', value: maxItems });
    }
    budget.segments += segments;
    if (budget.segments > maxSegments) {
      throw new RenderError('LIMIT_EXCEEDED', `the document needs more than ${maxSegments} path segments`, {
        limit: 'maxPathSegments',
        value: maxSegments,
      });
    }
  };
  return {
    book,
    assets: options.assets ?? {},
    style: documentStyle(doc),
    ...(doc.style.leading === 'between' ? { leading: 'between' as const } : {}),
    checkpoint: options.checkpoint ?? (() => {}),
    charge,
    budget,
    newTag(type, parent, extra = {}) {
      charge(1);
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
    placed: [],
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
    case 'beside':
      return layoutBeside(block, width, ctx);
    case 'pageBreak':
      return [{ height: 0, items: [], breakBefore: 'forced', spaceAfter: 0, path: ctx.path }];
    case 'spacer':
      // A kept spacer is an empty block of its height; an ordinary one is dropped where it would start a page.
      return [{ height: block.height, items: [], breakBefore: 'allowed', spaceAfter: 0, path: ctx.path, ...(block.keep ? { keptSpacer: true as const } : { discardable: true as const }) }];
    case 'table':
      return layoutTable(block, width, ctx);
    case 'grid':
      return layoutGrid(block, width, ctx);
    case 'box':
      return layoutBox(block, width, ctx);
    case 'line':
      return layoutLine(block, width, ctx);
    case 'checkbox':
      return layoutCheckbox(block, width, ctx);
    case 'choices':
      return layoutChoices(block, width, ctx);
    case 'image':
      return layoutImage(block, width, ctx);
    case 'qr':
      return layoutQr(block, width, ctx);
    case 'placed':
      layoutPlaced(block, ctx);
      return [];
  }
}

/**
 * Code units a line of a cell (text between forced breaks) may have when its natural width is measured for
 * an `auto` column. Such a line would need a column tens of thousands of points wide; refusing it before
 * it is shaped keeps that measurement bounded and changes no table that has shorter lines.
 */
const MAX_MEASURED_LINE = 20_000;

/**
 * The width a block takes when nothing limits it, used for `auto` table and grid columns: the widest line
 * of a paragraph or heading between forced breaks, the widest block of a group or section, a grid's
 * columns at their natural widths, the items of a `choices` block on one line. Block types without a
 * natural width count as 0. With `forColumn`, a paragraph line longer than `MAX_MEASURED_LINE` is
 * `LAYOUT_IMPOSSIBLE` at `ctx.path`, before it is shaped.
 */
export function naturalWidth(block: Block, ctx: LayoutContext, forColumn = false, inlines = `${ctx.path}.content`): number {
  const children = (content: Block[]): number[] =>
    content.map((child, i) => naturalWidth(child, { ...ctx, path: `${ctx.path}.content[${i}]` }, forColumn));
  switch (block.type) {
    case 'paragraph':
    case 'heading': {
      const style = resolveStyle(ctx.style, block);
      const runs = runsOf(block, ctx, inlines);
      if (forColumn) refuseLongLine(runs, ctx.path, ctx.tokenReserve?.longest ?? 3);
      const lines = breakLines(runs, Infinity, {
        align: 'left',
        lineHeight: style.lineHeight,
        hyphenate: false,
        book: ctx.book,
        fallback: { face: faceOf(ctx.book, style), size: style.size },
        checkpoint: ctx.checkpoint,
        natural: true,
        ...(ctx.tokenReserve ? { tokenText: ctx.tokenReserve.text } : {}),
      });
      return Math.max(0, ...lines.map((line) => line.width));
    }
    case 'group':
    case 'section':
      return Math.max(0, ...children(block.content));
    case 'grid':
      return gridNaturalWidth(block, ctx, forColumn);
    case 'box':
      return Math.max(0, ...children(block.content)) + 2 * insetAxes(block.inset ?? 0).x;
    case 'line':
      return block.width ?? 0;
    case 'checkbox': {
      const size = block.size ?? CHECKBOX_SIZE;
      const label = block.label ? naturalWidth({ type: 'paragraph', content: block.label }, ctx, forColumn, `${ctx.path}.label`) : 0;
      return label > 0 ? size + (block.gap ?? size * CHECKBOX_GAP) + label : size;
    }
    case 'choices': {
      // All items on one line, in the order the layout adds them up.
      const { size, gap, spacing } = choicesMetrics(block);
      let total = 0;
      block.items.forEach((choice, i) => {
        ctx.checkpoint();
        const label = naturalWidth({ type: 'paragraph', content: choice.label }, ctx, forColumn, `${ctx.path}.items[${i}].label`);
        if (i > 0) total += spacing;
        total += choiceWidth(size, gap, choice.label, label, ctx.book);
      });
      return total;
    }
    case 'image':
      return imageSize(block, assetOf(block, ctx), block.maxWidth).width;
    case 'qr':
      return block.size;
    default:
      return 0;
  }
}

/**
 * Throws when a line of the runs (between forced breaks) is longer than `MAX_MEASURED_LINE`; a page token counts as
 * `tokenLength` code units, the most its placeholder has.
 */
function refuseLongLine(runs: Run[], path: string, tokenLength: number): void {
  const tooLong = (): RenderError =>
    new RenderError(
      'LAYOUT_IMPOSSIBLE',
      `a line of this cell has more than 20,000 UTF-16 code units, too long for a content-measured (auto) column; give the column a fixed or fractional width`,
      { path },
    );
  let length = 0;
  for (const run of runs) {
    const text = run.token ? '0'.repeat(tokenLength) : run.text;
    let from = 0;
    for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', from)) {
      if (length + newline - from > MAX_MEASURED_LINE) throw tooLong();
      length = 0;
      from = newline + 1;
    }
    length += text.length - from;
    if (length > MAX_MEASURED_LINE) throw tooLong();
  }
}

/** Marks a fragment `avoid` for a keep; a forced break stays forced. */
export const avoidBreak = (fragment: Pick<Fragment, 'breakBefore' | 'soft'>): void => {
  if (fragment.breakBefore === 'forced') return;
  fragment.breakBefore = 'avoid';
  delete fragment.soft;
};

type TextBlock = Extract<Block, { type: 'paragraph' | 'heading' }>;

const DIGITS = '0123456789';
/** The placeholder at the start of a page token run's text: any hyphen added at a break after it follows. */
const PLACEHOLDER = /^[0-9]+/;

const faceOf = (book: FontBook, style: ResolvedStyle) => book.face(style.font, style.weight, style.italic);

/** The runs of a text block, text cleaned, each in its resolved style; `inlines` is the path of its inlines. */
function runsOf(block: TextBlock, ctx: LayoutContext, inlines: string): Run[] {
  const { book } = ctx;
  const blockStyle = resolveStyle(ctx.style, block);
  // With fallback fonts, the texts of one block are cut into at most `maxItems` pieces: nearly every piece
  // becomes an item or more, so a block of more could not be drawn anyway, and the bound holds before the
  // pieces are made, not after the lines are.
  const { maxItems } = ctx.budget;
  const pieceLimit = {
    left: maxItems,
    fail: () => new RenderError('LIMIT_EXCEEDED', `the document needs more than ${maxItems} items`, { limit: 'maxItems', value: maxItems }),
  };
  // A paragraph with right-to-left text is cut by its levels and scripts as well (see `bidiRuns`); every other
  // paragraph as it always was.
  const isToken = (inline: Inline): boolean => typeof inline === 'object' && !('text' in inline);
  const texts = block.content.map((inline) => (typeof inline === 'string' ? book.cleanText(inline) : 'text' in inline ? book.cleanText(inline.text) : ''));
  if (needsBidi(texts.join(''))) {
    // The errors in this order: first a character refused by the rules of right-to-left text, then inline by inline
    // its face and a character no font it may come from has (with a private-use character the font of its text does
    // not map); a style change inside a word (`bidiRuns`) after these, and a private-use character that this font maps
    // only when the lines are laid out.
    checkRightToLeft(block.content.map((inline, i) => (isToken(inline) ? '000' : texts[i])).join(''), ctx.path, ctx.checkpoint);
    const styled = block.content.map((inline, i): Run => {
      const style = typeof inline === 'object' && 'text' in inline ? resolveStyle(ctx.style, block, inline) : blockStyle;
      const run = { face: faceOf(book, style), size: style.size, color: style.color, features: style.features, lang: style.lang };
      if (typeof inline === 'object' && !('text' in inline)) return { ...run, text: '', token: 'pageNumber' in inline ? 'pageNumber' : 'pageCount' };
      const typed = { ...run, text: texts[i]! };
      firstMissing([typed], [typed.text], book);
      return typed;
    });
    return bidiRuns(styled, book, ctx.path, inlines, ctx.checkpoint, pieceLimit);
  }
  return block.content.flatMap((inline, i): Run[] => {
    const style = typeof inline === 'object' && 'text' in inline ? resolveStyle(ctx.style, block, inline) : blockStyle;
    const run = { face: faceOf(book, style), size: style.size, color: style.color, features: style.features, lang: style.lang };
    // A page token is never cut: its digits are drawn in the face of the run.
    if (typeof inline === 'object' && !('text' in inline)) return [{ ...run, text: '', token: 'pageNumber' in inline ? 'pageNumber' : 'pageCount' }];
    const text = texts[i]!;
    // Without fallback fonts the run is as it always was. With them, this is the one place a character
    // gets the face it is drawn in.
    if (book.chain(run.face).length === 1) return [{ ...run, text }];
    const pieces = splitByFace(book, run.face, text, ctx.checkpoint, pieceLimit);
    if (pieces.length === 0) return [{ ...run, text }];
    // A piece in a fallback face keeps the face its style names for the line's metrics (`Run.styleFace`).
    return pieces.map((piece) => (piece.face === run.face ? { ...run, ...piece } : { ...run, ...piece, styleFace: run.face }));
  });
}

/**
 * One fragment per line. The second and the last line avoid a break before them (no single first line at
 * the bottom of a page, no single last line at the top); a heading keeps with what follows. The tag is made
 * with the first item, so a paragraph without visible text has none.
 *
 * With `ctx.leading` `'between'` a line's fragment runs from the cap top of its tallest run to its baseline, and
 * every line but the last is followed by the gap: the line height, `{ em }` taken against the paragraph's own
 * size, less the cap height of the paragraph's face at that size, and never below 0. A line then fits a page
 * when its baseline fits, and a page break drops the gap with the rest of the space after a fragment.
 */
function layoutText(block: TextBlock, width: number, ctx: LayoutContext, inlines = `${ctx.path}.content`): Fragment[] {
  const { book } = ctx;
  const style = resolveStyle(ctx.style, block);
  let runs = runsOf(block, ctx, inlines);
  // Nothing visible: one empty line of the paragraph's line height.
  if (runs.every((run) => !run.token && book.visibleText(run.text).trim() === '')) runs = [];
  const bound = ctx.textBound;
  /**
   * The error of a paragraph stopped for its height. A character without a glyph anywhere in it is reported
   * first, as it is when the whole paragraph is laid out before its height counts.
   */
  const missingGlyphFirst = (all: Run[], { fail }: { fail: () => Error }): Error => {
    for (const run of all) book.assertGlyphs(run.face, run.token ? DIGITS : (run.shaping ? book.checkedText(run.text, run.shaping) : book.visibleText(run.text)).replace(/\n/g, ''));
    return fail();
  };
  const fallback = { face: faceOf(book, style), size: style.size };
  const gap = ctx.leading === 'between' ? Math.max(0, toPoints(style.lineHeight, style.size) - fallback.face.capHeight(style.size)) : 0;
  const lines = breakLines(runs, width, {
    align: style.align,
    lineHeight: style.lineHeight,
    hyphenate: style.hyphenate,
    book,
    fallback,
    checkpoint: ctx.checkpoint,
    ...(ctx.tokenReserve ? { tokenText: ctx.tokenReserve.text } : {}),
    ...(bound ? { bound: { ...bound, fail: () => missingGlyphFirst(runs, bound) } } : {}),
    ...(ctx.leading === 'between' ? { between: { gap } } : {}),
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
    // Half the leading above the line box, half below; or, between lines only, the baseline at the bottom.
    const baseline = ctx.leading === 'between' ? capOf(line, fallback) : (line.height - line.ascent - line.descent) / 2 + line.ascent;
    const tokenLine: TokenLine | undefined = line.runs.some((run) => run.token)
      ? { align: style.align, width }
      : undefined;
    const items: Item[] = [];
    // The runs of a line of a paragraph with right-to-left text share its text as typed, for the tag tree.
    const logical = line.logical === undefined ? undefined : { text: line.logical };
    for (const run of line.runs) {
      if (run.text === '') continue;
      // Exactly the text that is drawn; a page token may show any digits.
      book.assertGlyphs(run.face, run.token ? DIGITS + run.text.replace(PLACEHOLDER, '') : run.shaping ? book.checkedText(run.text, run.shaping) : run.text);
      ctx.charge(1);
      items.push({
        kind: 'text',
        x: run.x,
        baseline,
        text: run.text,
        face: run.face,
        size: run.size,
        color: run.color,
        features: run.features,
        ...(run.shaping ? { shaping: run.shaping } : {}),
        ...(run.script ? { script: run.script } : {}),
        ...(logical ? { logical } : {}),
        ...(run.token ? { token: run.token } : {}),
        ...(tokenLine ? { line: tokenLine } : {}),
        ...ref(),
      });
    }
    // The end of the line goes on its last drawn run. The space is drawn in that run's font, so the font
    // must have one.
    const lastItem = items[items.length - 1];
    if (line.end && lastItem?.kind === 'text') {
      if (line.end === 'space') book.assertGlyphs(lastItem.face, ' ');
      lastItem.end = line.end;
    }
    const last = index === lines.length - 1;
    const widowOrOrphan = index > 0 && (index === 1 || last);
    return {
      height: ctx.leading === 'between' ? baseline : line.height,
      items,
      breakBefore: widowOrOrphan ? 'avoid' : 'allowed',
      spaceAfter: last ? spaceAfterOf(style) : gap,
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
  const { fragments, fits } = layoutStacked(block.content, width, ctx, block.keepTogether === 'ifFits', false);
  if (block.keepTogether === true) {
    for (let k = 1; k < fragments.length; k += 1) {
      const fragment = fragments[k]!;
      avoidBreak(fragment);
      // Giving up a keep inside this one leaves the fragment kept by this one.
      if (fragment.ifFits) avoidBreak(fragment.ifFits);
    }
  } else if (block.keepTogether === 'ifFits' && fits) {
    const kept: Kept = {};
    for (const inner of keptIn.get(fragments) ?? []) inner.around = kept;
    keptIn.set(fragments, [kept]);
    // A fragment kept by a group inside this one is kept by this one through that group: only the others are
    // looked at.
    for (const part of loose.get(fragments) ?? [fragments]) {
      for (const fragment of part) {
        if (fragment === fragments[0] || fragment.ifFits) continue;
        fragment.ifFits = { kept, released: 0, breakBefore: fragment.breakBefore, ...(fragment.soft ? { soft: true as const } : {}) };
        avoidBreak(fragment);
      }
    }
    loose.set(fragments, [fragments.slice(0, 1)]);
  }
  const last = fragments[fragments.length - 1];
  // A row that may be split is never kept with what follows: it is cut where it does not fit.
  if (block.keepWithNext && last && !last.split) last.keepWithNext = true;
  return fragments;
}

/**
 * How fragments stack on an empty page, without looking at each of them again: the lowest bottom of the part
 * before the first forced break (from the top of its first content; -Infinity when it has none), its last content
 * and the top of that, and after a forced break the same for the last part. Added up from the stacks of the parts
 * inside, these are near the values pagination adds up piece by piece, not equal to them (sums in another order
 * round differently), so they decide only what is clear by more than `FIT_MARGIN`: `tooTall` when a part is
 * clearly taller than the page body, `near` when a bottom comes within the margin of it.
 */
type Stack = 'tooTall' | { reach: number; last?: Fragment; lastY: number; tail?: { last?: Fragment; lastY: number }; near: boolean };

/**
 * How far from the edge of the page body a stack decides whether fragments fit. The stack and the walk add up
 * the same non-negative heights and gaps, each in its own order; two sums of `n` such terms differ by at most
 * about `2 n` units in the last place of their total, which is below 2e-12 pt for each term on a page body of at
 * most 14,400 pt. Telling a fit apart by 1e-3 pt would need some 10^9 terms in one group, far beyond what a render
 * can lay out.
 */
const FIT_MARGIN = 1e-3;

/** The stack of the fragments of a group or section that holds a group with `keepTogether: 'ifFits'`. */
const stacks = new WeakMap<Fragment[], Stack>();

/** Where a walk of fragments ends: its last content and the top of that, or `tooTall` when it passed the page body. */
type Walk = 'tooTall' | { last?: Fragment; lastY: number };

/** The walks of fragments of groups with `keepTogether: 'ifFits'` that were walked, from the top of an empty page. */
const walks = new WeakMap<Fragment[], Walk>();

/**
 * Sees every decision of a group with `keepTogether: 'ifFits'` whether it fits, with the group's fragments.
 * @internal For tests.
 */
export const fitDecisions: { observe?: (fragments: Fragment[], fits: boolean) => void } = {};

/** A group with `keepTogether: 'ifFits'` that fits on a page and so keeps its fragments, and the next such group around it. */
export interface Kept {
  around?: Kept;
  levels?: number;
}

/** The outermost groups with `keepTogether: 'ifFits'` that keep fragments of a group or section. */
const keptIn = new WeakMap<Fragment[], Kept[]>();

/** For a group or section with fragments in `keptIn`: its fragments that no such group keeps, in pieces. */
const loose = new WeakMap<Fragment[], Fragment[][]>();

/** How many groups with `keepTogether: 'ifFits'` keep the fragments `kept` keeps: it and the ones around it. */
export const levelsOf = (kept: Kept): number => (kept.levels ??= 1 + (kept.around ? levelsOf(kept.around) : 0));

/**
 * Lays out the blocks of a group or section. For a group with `keepTogether: 'ifFits'`, and for one that holds
 * such a group, also notes how the fragments stack, from the stacks of the blocks noted before, and which groups
 * keep them: so each fragment is looked at once and kept once, however deep the groups. With `ifFits`, decides
 * whether the fragments fit in the page body exactly as pagination would place them from the top of an empty
 * page: from the stack where it is clear, otherwise by walking the fragments. A section starts a page, so its
 * stack starts with a forced break when it has fragments.
 */
function layoutStacked(blocks: Block[], width: number, ctx: LayoutContext, ifFits: boolean, section: boolean): { fragments: Fragment[]; fits: boolean } {
  const parts = blocks.map((block, index) => layoutBlock(block, width, { ...ctx, path: `${ctx.path}.content[${index}]` }));
  const fragments = parts.flat();
  if (parts.some((part) => keptIn.has(part))) {
    keptIn.set(fragments, parts.flatMap((part) => keptIn.get(part) ?? []));
    loose.set(fragments, parts.flatMap((part) => loose.get(part) ?? [part]));
  }
  const room = ctx.pageBody;
  if (room === undefined || !(ifFits || parts.some((part) => stacks.has(part)))) return { fragments, fits: true };
  const stack = stackOf(parts, room, ctx, section && fragments.length > 0);
  stacks.set(fragments, stack);
  if (!ifFits) return { fragments, fits: true };
  let fits: boolean;
  if (stack === 'tooTall') fits = false;
  else if (!stack.near) fits = true;
  else {
    const walk = walkOf(parts, room, ctx);
    walks.set(fragments, walk);
    fits = walk !== 'tooTall';
  }
  fitDecisions.observe?.(fragments, fits);
  return { fragments, fits };
}

/**
 * The stack of fragments as pagination places them from the top of an empty page: the gap after each content but
 * the last, no ordinary spacers, each part between forced breaks on a page of its own. Stops at the first part
 * that is clearly taller than the page body.
 */
function stackOf(parts: Fragment[][], room: number, ctx: LayoutContext, startsPage: boolean): Stack {
  let reach = -Infinity;
  let near = false;
  let forced = startsPage;
  let head: { last?: Fragment; lastY: number } = { lastY: 0 };
  // The last fragment that takes space or draws something, and its top: the next one goes below its gap.
  let last: Fragment | undefined;
  let lastY = 0;
  /** Whether a bottom is not clearly below the page body; notes it while in the first part. */
  const fits = (bottom: number): boolean => {
    if (bottom > room + EPSILON + FIT_MARGIN) return false;
    if (bottom > room + EPSILON - FIT_MARGIN) near = true;
    if (!forced) reach = Math.max(reach, bottom);
    return true;
  };
  const breakHere = (): void => {
    if (!forced) head = { ...(last ? { last } : {}), lastY };
    forced = true;
  };
  for (const part of parts) {
    ctx.checkpoint();
    const known = stacks.get(part);
    if (known === 'tooTall') return 'tooTall';
    if (known) {
      if (known.near) near = true;
      const y = last ? lastY + last.height + last.spaceAfter : 0;
      if (!fits(y + known.reach)) return 'tooTall';
      if (known.last) {
        last = known.last;
        lastY = y + known.lastY;
      }
      if (known.tail) {
        breakHere();
        last = known.tail.last;
        lastY = known.tail.lastY;
      }
      continue;
    }
    for (const fragment of part) {
      ctx.checkpoint();
      if (fragment.breakBefore === 'forced') {
        breakHere();
        last = undefined;
      }
      if (fragment.discardable) continue;
      const y = last ? lastY + last.height + last.spaceAfter : 0;
      if (!fits(y + fragment.height)) return 'tooTall';
      if (fragment.height > 0 || fragment.items.length > 0) {
        last = fragment;
        lastY = y;
      }
    }
  }
  const end = { ...(last ? { last } : {}), lastY };
  return forced ? { reach, ...head, tail: end, near } : { reach, ...end, near };
}

/**
 * Walks fragments one by one, added up exactly as pagination adds them when it places them from the top of an
 * empty page: the gap after each content, no ordinary spacers, each part between forced breaks on its own. A part
 * walked before is taken as it ended when the walk reaches it with nothing above it on the page: from there the
 * sums are the same. Stops at the first fragment that passes the page body.
 */
function walkOf(parts: Fragment[][], room: number, ctx: LayoutContext): Walk {
  let last: Fragment | undefined;
  let lastY = 0;
  for (const part of parts) {
    ctx.checkpoint();
    const known = last === undefined ? walks.get(part) : undefined;
    if (known === 'tooTall') return 'tooTall';
    if (known) {
      if (known.last) {
        last = known.last;
        lastY = known.lastY;
      }
      continue;
    }
    for (const fragment of part) {
      ctx.checkpoint();
      if (fragment.breakBefore === 'forced') last = undefined;
      if (fragment.discardable) continue;
      const y = last ? lastY + last.height + last.spaceAfter : 0;
      if (y + fragment.height > room + EPSILON) return 'tooTall';
      if (fragment.height > 0 || fragment.items.length > 0) {
        last = fragment;
        lastY = y;
      }
    }
  }
  return { ...(last ? { last } : {}), lastY };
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
  const { fragments } = layoutStacked(block.content, width, { ...ctx, parent, style }, false, true);
  const first = fragments[0];
  if (first) {
    first.breakBefore = 'forced';
    delete first.soft;
  }
  return fragments;
}

/**
 * Refuses a part of a beside block whose items leave its column, `width` wide from 0, on either side by more than
 * `CELL_SLACK`: a glyph or shape wider than its column would be drawn over the other column or past the body, at the
 * right or, aligned right or centred or set right to left, at the left.
 */
export function checkColumn(items: readonly Item[], width: number, ctx: LayoutContext, message: string, path: string): void {
  for (const item of items) {
    ctx.checkpoint();
    const { minX, maxX } = extent(item, ctx.book);
    if (minX < -CELL_SLACK || maxX > width + CELL_SLACK) {
      throw new RenderError('LAYOUT_IMPOSSIBLE', message, { path });
    }
  }
}

/**
 * Content at the left in the width the side and the gap leave, paginated like the body, and the side laid out whole
 * at the right, drawn at the top of the content's first fragment that is not a spacer.
 *
 * Spacers before that fragment, ordinary or kept, stay in front of the block as they are, so they push it down (and
 * an ordinary one is dropped at the top of a page) as in the body, and never stand between the side and the content's
 * start.
 *
 * When the content, stacked from its first fragment as it stands in one piece (every spacer after it at its height),
 * is no taller than the side, side and content are one unbreakable fragment as tall as the side, so what follows
 * starts below both. Otherwise the content's own fragments are returned as they are, the first one also drawing the
 * side and reserving its height (`reserve`): it is placed only where the side fits below its top, and if it moves to
 * the next page the side moves with it. A table row cut there carries the side on its first piece. The last fragment
 * is marked (`clearsSide`), so what follows starts below the side on the side's page even where the flow drops a
 * spacer of the content. The column stays empty on every page after the first.
 */
function layoutBeside(block: Extract<Block, { type: 'beside' }>, width: number, ctx: LayoutContext): Fragment[] {
  const gap = block.gap ?? 0;
  const narrow = width - block.width - gap;
  if (narrow <= EPSILON) {
    throw new RenderError('LAYOUT_IMPOSSIBLE', 'the side and the gap of a beside block leave no room for its content', { path: ctx.path });
  }
  // The content first and then the side: that is the reading order.
  const { fragments: laidOut } = layoutStacked(block.content, narrow, ctx, false, false);
  // Where the side stands: on the first fragment that is not a spacer. The spacers before it stay in front of the
  // block, so a spacer at the start of the content moves the whole block, side included.
  let lead = 0;
  while (lead < laidOut.length && (laidOut[lead]!.discardable || laidOut[lead]!.keptSpacer)) lead += 1;
  const leading = laidOut.slice(0, lead);
  const fragments = laidOut.slice(lead);
  const sidePath = `${ctx.path}.side`;
  const side = stack(layoutBlock(block.side, block.width, onOnePage({ ...ctx, path: sidePath }, sidePath)));
  if (ctx.pageBody !== undefined && side.height > ctx.pageBody + EPSILON) {
    throw new RenderError('LAYOUT_IMPOSSIBLE', 'a part of the content is taller than the page body', { path: sidePath });
  }
  for (const fragment of fragments) {
    checkColumn(fragment.items, narrow, ctx, 'the content beside a block is wider than its column', fragment.path);
  }
  checkColumn(side.items, block.width, ctx, 'the side of a beside block is wider than its column', sidePath);
  const sideItems = side.items.map((item) => translate(item, narrow + gap, 0));
  const spaceAfter = spaceAfterOf(ctx.style);

  const content = stackAtTop(fragments, ctx);
  if (content.height <= side.height + EPSILON) {
    return [
      ...leading,
      {
        height: Math.max(side.height, content.height),
        items: [...content.items, ...sideItems],
        breakBefore: 'allowed',
        spaceAfter,
        path: ctx.path,
      },
    ];
  }

  const first = fragments[0]!;
  first.items = [...first.items, ...sideItems];
  first.reserve = side.height;
  const split = first.split;
  if (split) {
    // The first piece of the row carries the side, so it is cut only where the side fits below its top.
    first.split = (room, force) => {
      if (side.height > room + EPSILON) return undefined;
      const parts = split(room, force);
      if (!parts) return undefined;
      parts.head.items = [...parts.head.items, ...sideItems];
      parts.head.reserve = side.height;
      return parts;
    };
  }
  const last = fragments[fragments.length - 1]!;
  last.spaceAfter = spaceAfter;
  last.clearsSide = true;
  return [...leading, ...fragments];
}

/**
 * Fragments stacked from the top of an empty page, as they stand in one piece: ordinary spacers before the first
 * content take no room, every later one its height, and the gap after a fragment counts only after content. Items
 * relative to the top.
 */
function stackAtTop(fragments: Fragment[], ctx: LayoutContext): { items: Item[]; height: number } {
  const items: Item[] = [];
  let started = false;
  let next = 0;
  let bottom = 0;
  for (const fragment of fragments) {
    ctx.checkpoint();
    const height = !started && fragment.discardable ? 0 : fragment.height;
    for (const item of fragment.items) items.push(translate(item, 0, next));
    bottom = Math.max(bottom, next + height);
    if (height > 0 || fragment.items.length > 0) {
      next = next + height + fragment.spaceAfter;
      started = true;
    }
  }
  return { items, height: bottom };
}

const CHECKBOX_SIZE = mm(4);
/** The gap between a checkbox and its label, relative to the size of the checkbox. */
const CHECKBOX_GAP = 0.5;
const DRAWING = { width: 0.5, color: '#000000' };
/** QR modules per point at the smallest module size, 0.1 pt. */
const QR_MODULES_PER_POINT = 10;

/** The artifact kind of an item drawn by a layout, which is a pagination artifact in a header or footer. */
const artifactOf = (ctx: LayoutContext): { artifact: 'layout' | 'pagination' } => ({ artifact: ctx.artifact ?? 'layout' });

/** Fragments stacked top to bottom, with the gap after each one but the last: items relative to the top. */
export function stack(fragments: Fragment[]): { items: Item[]; height: number } {
  const items: Item[] = [];
  let y = 0;
  fragments.forEach((fragment, index) => {
    if (index > 0) y += fragments[index - 1]!.spaceAfter;
    for (const item of fragment.items) items.push(translate(item, 0, y));
    y += fragment.height;
  });
  return { items, height: y };
}

/** An inset as the padding on each axis: a number is the same on both. */
export const insetAxes = (inset: Inset): { x: number; y: number } => (typeof inset === 'number' ? { x: inset, y: inset } : inset);

/** One unbreakable fragment: an optional frame, then the content inside the inset. */
function layoutBox(block: Extract<Block, { type: 'box' }>, width: number, ctx: LayoutContext): Fragment[] {
  const inset = insetAxes(block.inset ?? 0);
  const inner = layoutBlocks(block.content, Math.max(0, width - 2 * inset.x), onOnePage(ctx, ctx.path), `${ctx.path}.content`);
  const content = stack(inner);
  const height = content.height + 2 * inset.y;
  const items: Item[] = [];
  if (block.stroke) {
    ctx.charge(1);
    items.push({
      kind: 'rect',
      x: 0,
      y: 0,
      width,
      height,
      ...(block.radius !== undefined ? { radius: block.radius } : {}),
      stroke: block.stroke,
      ...artifactOf(ctx),
    });
  }
  for (const item of content.items) items.push(translate(item, inset.x, inset.y));
  return [{ height, items, breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

/** A horizontal line from the left edge, drawn in the middle of its thickness. */
function layoutLine(block: Extract<Block, { type: 'line' }>, width: number, ctx: LayoutContext): Fragment[] {
  const length = block.width ?? width;
  if (length > width + EPSILON) {
    throw new RenderError('LAYOUT_IMPOSSIBLE', 'a line is wider than the space available', { path: ctx.path });
  }
  const thickness = block.thickness ?? 0.5;
  const y = thickness / 2;
  ctx.charge(1);
  const item: Item = { kind: 'line', x1: 0, y1: y, x2: length, y2: y, thickness, color: block.color ?? '#000000', ...artifactOf(ctx) };
  return [{ height: thickness, items: [item], breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

/** How a square is placed and drawn: its side, the gap to its label, its drop and its strokes, defaults filled in. */
interface SquareMetrics {
  size: number;
  gap: number;
  /** How far the bottom edge of the square sits below the first baseline of the label. */
  drop: number;
  /** The stroke of the square; the default is the very object drawn when no thickness is given. */
  stroke: { width: number; color: string };
  /** The thickness of the two diagonals of a checked square. */
  markThickness: number;
}

/** The metrics of the square of a checkbox or of choices: `drop` 0 and strokes of 0.5 unless the block says otherwise. */
const squareMetrics = (block: { size?: number; gap?: number; drop?: number; thickness?: number; markThickness?: number }): SquareMetrics => {
  const size = block.size ?? CHECKBOX_SIZE;
  const thickness = block.thickness ?? DRAWING.width;
  return {
    size,
    gap: block.gap ?? size * CHECKBOX_GAP,
    drop: block.drop ?? 0,
    stroke: thickness === DRAWING.width ? DRAWING : { width: thickness, color: DRAWING.color },
    markThickness: block.markThickness ?? thickness,
  };
};

/**
 * A stroked square `size` wide, with two diagonals when checked, and a label `gap` to its right, laid out in
 * `room`. The first baseline of the label sits `drop` above the bottom edge of the square: the square moves
 * down when the label's first line needs more room above that point than the square is tall, otherwise the
 * label moves down. The fragment is tall enough for both. `baseline` is where the label's first baseline is,
 * from the top; a label that draws nothing leaves the square alone, with the baseline `drop` above its bottom
 * edge. `ctx` is the context of the unbreakable fragment it goes into.
 */
function squareWithLabel(
  { size, gap, drop, stroke, markThickness }: SquareMetrics,
  checked: boolean,
  content: Inline[] | undefined,
  room: number,
  ctx: LayoutContext,
  labelPath: string,
): { items: Item[]; height: number; baseline: number } {
  let label: { items: Item[]; height: number } | undefined;
  if (content) {
    const stacked = stack(layoutText({ type: 'paragraph', content }, room, ctx, labelPath));
    if (stacked.items.length > 0) label = stacked;
  }
  const first = label?.items.find((item): item is Extract<Item, { kind: 'text' }> => item.kind === 'text');
  const baseline = first?.baseline ?? 0;
  const squareY = Math.max(0, baseline + drop - size);
  const labelY = Math.max(0, size - drop - baseline);

  const mark = { thickness: markThickness, color: stroke.color, ...artifactOf(ctx) };
  ctx.charge(checked ? 3 : 1);
  const items: Item[] = [{ kind: 'rect', x: 0, y: squareY, width: size, height: size, stroke, ...artifactOf(ctx) }];
  if (checked) {
    const [near, far] = [squareY + 0.2 * size, squareY + 0.8 * size];
    items.push({ kind: 'line', x1: 0.2 * size, y1: near, x2: 0.8 * size, y2: far, ...mark });
    items.push({ kind: 'line', x1: 0.8 * size, y1: near, x2: 0.2 * size, y2: far, ...mark });
  }
  if (label) for (const item of label.items) items.push(translate(item, size + gap, labelY));
  const height = Math.max(squareY + size, label ? labelY + label.height : 0);
  return { items, height, baseline: squareY + size - drop };
}

/** A square with an optional label to its right, half the square's size away unless `gap` says otherwise. */
function layoutCheckbox(block: Extract<Block, { type: 'checkbox' }>, width: number, ctx: LayoutContext): Fragment[] {
  const metrics = squareMetrics(block);
  const room = width - metrics.size - metrics.gap;
  if (block.label && room <= 0) throw new RenderError('LAYOUT_IMPOSSIBLE', 'a checkbox label has no room next to its square', { path: ctx.path });
  const { items, height } = squareWithLabel(metrics, block.checked === true, block.label, room, onOnePage(ctx, ctx.path), `${ctx.path}.label`);
  return [{ height, items, breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

type ChoicesBlock = Extract<Block, { type: 'choices' }>;

/** The square, spacing and gap between lines of a `choices` block, defaults filled in. */
const choicesMetrics = (block: ChoicesBlock): SquareMetrics & { spacing: number; rowGap: number } => {
  const square = squareMetrics(block);
  return { ...square, spacing: block.spacing ?? square.size, rowGap: block.rowGap ?? 0 };
};

/** The UTF-16 code units of a label as written, a page number or count as three digits, counted without shaping. */
const labelLength = (label: Inline[]): number =>
  label.reduce((sum, inline) => sum + (typeof inline === 'string' ? inline.length : 'text' in inline ? inline.text.length : 3), 0);

/**
 * Whether a label draws anything: a page number or count, or a character that is not a space or never
 * drawn, as a paragraph decides. A mark without width of its own draws something.
 */
const drawsSomething = (label: Inline[], book: FontBook): boolean =>
  label.some((inline) =>
    typeof inline === 'object' && !('text' in inline)
      ? true
      : book.visibleText(book.cleanText(typeof inline === 'string' ? inline : inline.text)).trim() !== '',
  );

/** The width of an item whose label is `label` wide unbroken: the square alone when the label draws nothing. */
const choiceWidth = (size: number, gap: number, label: Inline[], natural: number, book: FontBook): number =>
  drawsSomething(label, book) ? size + gap + natural : size;

/**
 * One unbreakable fragment: squares with their labels, placed left to right like words. An item goes on the
 * current line when it fits the rest of it, `spacing` after the item before; otherwise it starts a new line,
 * `rowGap` below. An item wider than the whole width has a line of its own, and its label wraps in the width
 * right of its square, as a checkbox label does. The first baselines of the items of a line are on one
 * line, the lowest of them; a line is as tall as what it holds. Each label is measured once and laid out
 * once; one of more than `MAX_LINE` code units is not measured and counts as wider than the line.
 */
function layoutChoices(block: ChoicesBlock, width: number, ctx: LayoutContext): Fragment[] {
  const metrics = choicesMetrics(block);
  const { size, gap, spacing, rowGap } = metrics;
  const inner = onOnePage(ctx, ctx.path);
  const items: Item[] = [];
  /** The items of the line being filled, each with its left edge; `bottom` is where the lines above end. */
  let line: { x: number; laid: ReturnType<typeof squareWithLabel> }[] = [];
  let bottom = 0;
  let x = 0;
  const endLine = (): void => {
    const top = items.length > 0 ? bottom + rowGap : 0;
    const baseline = Math.max(...line.map(({ laid }) => laid.baseline));
    let height = 0;
    for (const { x: left, laid } of line) {
      const down = baseline - laid.baseline;
      for (const item of laid.items) items.push(translate(item, left, top + down));
      height = Math.max(height, down + laid.height);
    }
    bottom = top + height;
    line = [];
    x = 0;
  };
  for (const [index, choice] of block.items.entries()) {
    ctx.checkpoint();
    // A label longer than a line can hold is not measured: it is wider than any line, so it stands alone
    // and wraps, laid out once in a layout bounded by the page as a checkbox label is.
    const natural = labelLength(choice.label) <= MAX_LINE ? naturalWidth({ type: 'paragraph', content: choice.label }, ctx, false, `${ctx.path}.items[${index}].label`) : Infinity;
    const draws = drawsSomething(choice.label, ctx.book);
    const itemWidth = draws ? size + gap + natural : size;
    const fits = (from: number): boolean => from + itemWidth <= width + EPSILON;
    if (line.length > 0 && !fits(x + spacing)) endLine();
    const left = line.length > 0 ? x + spacing : 0;
    let room = natural;
    const wraps = !fits(left);
    // A label that draws something needs room right of its square, as a checkbox label does.
    if (wraps && draws) {
      room = width - size - gap;
      if (room <= 0) throw new RenderError('LAYOUT_IMPOSSIBLE', 'a choice label has no room next to its square', { path: ctx.path });
    }
    line.push({ x: left, laid: squareWithLabel(metrics, choice.checked === true, choice.label, room, inner, `${ctx.path}.items[${index}].label`) });
    x = left + itemWidth;
    // An item wider than a line stands alone on its own.
    if (wraps) endLine();
  }
  if (line.length > 0) endLine();
  return [{ height: bottom, items, breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

type ImageBlock = Extract<Block, { type: 'image' }>;
type Asset = ResolvedAssets[string];

/** The resolved asset an image names. Assets are checked before layout; here only a missing one can fail. */
function assetOf(block: ImageBlock, ctx: LayoutContext): Asset {
  if (!Object.hasOwn(ctx.assets, block.asset)) {
    throw new RenderError('ASSET_INVALID', `asset "${block.asset}" is not provided`, { asset: block.asset, reason: 'not provided' });
  }
  return ctx.assets[block.asset]!;
}

/** The largest size with the asset's aspect ratio that fits `maxWidth` (or less) by `maxHeight`. */
function imageSize(block: ImageBlock, asset: Asset, maxWidth: number): { width: number; height: number; scale: number } {
  const natural = asset.type === 'png' ? asset : asset.drawing;
  const scale = Math.min(Math.min(block.maxWidth, maxWidth) / natural.width, block.maxHeight / natural.height);
  return { width: natural.width * scale, height: natural.height * scale, scale };
}

/** The tag of a block drawn as a figure: `Figure` with its alt text, or an artifact. */
function figureRef(ctx: LayoutContext, alt: string | undefined, decorative: boolean): TagRef {
  if (ctx.artifact || decorative) return artifactOf(ctx);
  return { tag: ctx.newTag('Figure', ctx.parent.id(), { alt: alt ?? '' }) };
}

/**
 * The largest magnitude a number of a placed SVG drawing may have once the placement is composed with the
 * drawing's own transforms: every entry of an item's transform and of the matrix of each gradient it paints
 * with.
 *
 * PDF/A-2 (ISO 19005-2, 6.1.13) allows integers from -2,147,483,648 to 2,147,483,647 and reals up to about
 * 3.403e38 in magnitude, none closer to zero than about 1.175e-38 but 0. pdfkit rounds every number it
 * writes to six decimals and writes a whole number without a decimal point, so a large value can come out
 * as an integer token, which veraPDF holds to the integer range; past about 9e9 almost every value does.
 * Rounding also means no number between 0 and 1e-6 is ever written, so only the upper end matters. The
 * transform becomes the `cm` operands, and the gradient matrix the pattern's `/Matrix` after the page's own
 * transform and position, which add at most a few times 14,400. 1e9 leaves more than twice that room
 * below 2,147,483,647 and is far above anything an ordinary drawing needs: a group moved by 5,000 units in a
 * drawing 100 units wide, placed 14,400 points wide, gives 720,000.
 *
 * Every other number of a drawing is in its own coordinates and does not change with the placement: the
 * reader keeps path data, clip paths, gradient coordinates and stroke widths within 10,000,000 (shape
 * outlines up to twice that).
 */
const MAX_PLACED_NUMBER = 1e9;

const placedNumberInRange = (m: readonly number[]): boolean => m.every((v) => Number.isFinite(v) && Math.abs(v) <= MAX_PLACED_NUMBER);

/** The reason a placement is refused; the same drawing can be fine in a smaller box. */
const PLACEMENT_REASON = 'the drawing is too large or too small for the place it is drawn';

/**
 * One unbreakable fragment: the image scaled to fit its box and the available width, keeping its aspect
 * ratio (a small image is enlarged), aligned in the available width. With `valign` the fragment is
 * `maxHeight` high and the image sits at its top, middle or bottom; an image that fills the height (within
 * rounding) is placed as without it, so that rounding moves nothing. A PNG is one item; an SVG drawing gives
 * its paths with the placement composed into their transforms. A drawing whose composed numbers pass
 * `MAX_PLACED_NUMBER` is `ASSET_INVALID`, naming the asset and the block: the cause is in the file, whose
 * transforms reach millions of times its own size, and a caller that leaves out a refused asset can do so
 * here too.
 */
function layoutImage(block: ImageBlock, width: number, ctx: LayoutContext): Fragment[] {
  const asset = assetOf(block, ctx);
  const size = imageSize(block, asset, width);
  const align = block.align ?? 'left';
  const x = align === 'right' ? width - size.width : align === 'center' ? (width - size.width) / 2 : 0;
  const room = block.valign === undefined || block.maxHeight - size.height <= EPSILON ? 0 : block.maxHeight - size.height;
  const height = room > 0 ? block.maxHeight : size.height;
  const y = block.valign === 'bottom' ? room : block.valign === 'middle' ? room / 2 : 0;
  const ref = figureRef(ctx, block.alt, block.decorative === true);
  let items: Item[];
  if (asset.type === 'png') {
    ctx.charge(1);
    items = [{ kind: 'png', x, y, width: size.width, height: size.height, data: asset.data, asset: block.asset, ...ref }];
  } else {
    const placement = [size.scale, 0, 0, size.scale, x, y];
    // Every placement copies the drawing's shapes, those inside groups too: charged before they are copied.
    ctx.charge(countItems(asset.drawing.items), asset.drawing.segments);
    const refuse = (): RenderError =>
      new RenderError('ASSET_INVALID', `asset "${block.asset}" at ${ctx.path}: ${PLACEMENT_REASON}`, {
        asset: block.asset,
        reason: PLACEMENT_REASON,
        path: ctx.path,
      });
    const place = (shape: Shape): Shape => {
      ctx.checkpoint();
      if (shape.kind === 'group') {
        const group: Shape = { kind: 'group', opacity: shape.opacity, items: shape.items.map(place) };
        if (shape.mask) group.mask = { type: shape.mask.type, items: shape.mask.items.map(place) };
        return group;
      }
      const transform = multiply(placement, shape.transform);
      if (!placedNumberInRange(transform)) throw refuse();
      for (const paint of [shape.fill, shape.stroke?.color]) {
        if (typeof paint === 'object' && !placedNumberInRange(multiply(transform, paint.transform))) throw refuse();
      }
      return { ...shape, transform };
    };
    items = asset.drawing.items.map((item): Item => {
      const placed: Record<string, unknown> = { ...place(item) };
      delete placed.artifact;
      delete placed.tag;
      return { ...placed, ...ref } as Item;
    });
  }
  return [{ height, items, breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

/**
 * One unbreakable fragment `size` high: the dark modules as black rectangles, quiet zone included in the
 * size. Rows are placed on one grid, so the edges of neighbouring rows are the same numbers.
 */
function layoutQr(block: Extract<Block, { type: 'qr' }>, width: number, ctx: LayoutContext): Fragment[] {
  if (block.size > width + EPSILON) {
    throw new RenderError('LAYOUT_IMPOSSIBLE', 'a QR code is wider than the space available', { path: ctx.path });
  }
  let code: ReturnType<typeof qrRects>;
  try {
    code = qrRects(block.payload, block.ecc ?? 'M', block.quietZone ?? 4, ctx.checkpoint);
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError('DOCUMENT_INVALID', `${ctx.path}: the QR code payload cannot be encoded: ${(error as Error).message.trim()}`, {
      path: ctx.path,
    });
  }
  // A module smaller than 0.1 pt can be neither printed nor scanned.
  if (block.size * QR_MODULES_PER_POINT < code.modules) {
    const path = `${ctx.path}.size`;
    throw new RenderError(
      'DOCUMENT_INVALID',
      `${path}: the modules of this QR code would be smaller than 0.1 pt; it needs a size of at least ${code.modules / QR_MODULES_PER_POINT} pt`,
      { path },
    );
  }
  const unit = block.size / code.modules;
  const at = (modules: number): number => modules * unit;
  ctx.charge(code.rects.length);
  const ref = figureRef(ctx, block.alt, false);
  const items: Item[] = code.rects.map((r) => ({
    kind: 'rect',
    x: at(r.x),
    y: at(r.y),
    width: at(r.x + r.w) - at(r.x),
    height: at(r.y + r.h) - at(r.y),
    fill: '#000000',
    ...ref,
  }));
  return [{ height: block.size, items, breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

/**
 * Lays the content out in the block's own width and records its items, moved to the page position, for
 * pagination. It makes no fragment, so it takes no space. Content that does not fit the height is an error.
 */
function layoutPlaced(block: Extract<Block, { type: 'placed' }>, ctx: LayoutContext): void {
  const tooTall = (): RenderError =>
    new RenderError('LAYOUT_IMPOSSIBLE', 'the content of a placed block is taller than its height', { path: ctx.path });
  // The content takes no space in the flow: only its own height bounds it.
  const inner: LayoutContext = { ...ctx, textBound: { height: block.height + EPSILON, fail: tooTall, contained: true } };
  const content = stack(layoutBlocks(block.content, block.width, inner, `${ctx.path}.content`));
  if (content.height > block.height + EPSILON) throw tooTall();
  ctx.placed.push({ pages: block.pages ?? 'first', items: content.items.map((item) => translate(item, block.x, block.y)) });
}
