// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { FontBook } from '../fonts.ts';
import { runSteps } from '../guard.ts';
import { TYPED_TOKEN } from '../text/lines.ts';
import type { Band, DocumentNode } from '../tree.ts';
import { EPSILON } from '../units.ts';
import { avoidBreak, layoutBlock, layoutBlocks, levelsOf } from './blocks.ts';
import type { Fragment, LayoutContext, SplitFragment } from './blocks.ts';
import { asLayoutArtifact, chargeByAsset, translate } from './items.ts';
import { createTokenReserve } from './page-tokens.ts';
import { checkTokenLines } from './table.ts';
import type { Item, LaidOut, Page, TokenLine } from './items.ts';

/** Share of the margin used as the band offset when a band sets none. */
const DEFAULT_OFFSET = 0.4;

type BandKey = 'header' | 'footer' | 'firstHeader' | 'firstFooter';

interface Placed {
  fragment: Fragment;
  /** Index into the document's fragment list. */
  index: number;
  /** Top of the fragment, from the top of the page body. */
  y: number;
  /** 0 for a fragment dropped at the top of a page. */
  height: number;
  /** Repeated header rows and the row below them: the page never breaks before them. */
  glued?: true;
}

const impossible = (message: string, path: string): RenderError =>
  new RenderError('LAYOUT_IMPOSSIBLE', message, { path });

/** Visible or space-taking: anything but page breaks and dropped spacers. */
const isContent = (placed: Placed): boolean => placed.height > 0 || placed.fragment.items.length > 0;

export interface PaginateOptions {
  /** More pages than this is `LIMIT_EXCEEDED`, raised as soon as the page after the last one gets content. */
  maxPages?: number;
  /**
   * Lays out every top-level block before pagination starts, instead of each one when pagination needs its
   * fragments. The result is the same; tests use it to show that.
   * @internal
   */
  layoutAllFirst?: boolean;
}

/**
 * Lays out the document's content over pages, then each page's header and footer as pagination artifacts,
 * and resolves page tokens. Always makes at least one page.
 */
export function paginate(doc: DocumentNode, ctx: LayoutContext, options: PaginateOptions = {}): LaidOut {
  return runSteps(paginateSteps(doc, ctx, options));
}

/**
 * `paginate` in steps: the generator yields after each top-level block and each page, where a render
 * may give way to the rest of the process. Everything between two steps is synchronous, so a single very
 * large block (a table of many thousand rows) is laid out in one step; the checkpoints inside it still
 * stop it on a time limit or an abort.
 *
 * Top-level blocks are laid out only when pagination needs their fragments, so a document that passes
 * `maxPages` stops without laying out the rest. Pagination looks back only within the page it fills and
 * keeps with the next fragment need only the fragment before, so the pages are the same as when every
 * block is laid out first.
 */
export function* paginateSteps(doc: DocumentNode, ctx: LayoutContext, options: PaginateOptions = {}): Generator<void, LaidOut, void> {
  const maxPages = options.maxPages ?? Infinity;
  const { width: pageWidth, height: pageHeight, margins } = doc.page;
  const bodyWidth = pageWidth - margins.left - margins.right;
  const bodyHeight = pageHeight - margins.top - margins.bottom;

  // The bands are laid out first with page tokens as `000`, so that their errors come before those of the content,
  // in the same order as when that was their only layout. A band with a page token is laid out again once the page
  // count is known (below); one without keeps these items.
  const bandKeys = ['header', 'footer', 'firstHeader', 'firstFooter'] as const;
  const bands: Partial<Record<BandKey, Item[]>> = {};
  const charged: Partial<Record<BandKey, { items: number; segments: number }>> = {};
  for (const key of bandKeys) {
    const band = doc.page[key];
    if (band) {
      const before = { items: ctx.budget.items, segments: ctx.budget.segments };
      bands[key] = layoutBand(doc, band, key, bodyWidth, ctx);
      charged[key] = { items: ctx.budget.items - before.items, segments: ctx.budget.segments - before.segments };
    }
    yield;
  }

  // The top-level blocks one by one, as `layoutBlocks` would lay them out, each when it is needed.
  const fragments: Fragment[] = [];
  let nextBlock = 0;
  // A paragraph whose lines alone fill more than `maxPages` page bodies needs more pages whatever comes
  // before it: line breaking stops there instead of breaking the rest of its text.
  const flowCtx: LayoutContext = {
    ...ctx,
    pageBody: bodyHeight,
    ...(Number.isFinite(maxPages) ? { textBound: { height: maxPages * (bodyHeight + EPSILON), fail: () => tooManyPages(maxPages) } } : {}),
  };
  const layOutNext = (): Fragment[] => {
    const index = nextBlock;
    nextBlock += 1;
    return layoutBlock(doc.content[index]!, bodyWidth, { ...flowCtx, path: `content[${index}]` });
  };
  if (options.layoutAllFirst) {
    while (nextBlock < doc.content.length) {
      for (const fragment of layOutNext()) fragments.push(fragment);
      yield;
    }
    applyKeepWithNext(fragments);
  }
  /** Lays out blocks until fragment `index` exists; false once the content has none left. */
  function* reach(index: number): Generator<void, boolean, void> {
    while (fragments.length <= index && nextBlock < doc.content.length) {
      for (const fragment of layOutNext()) {
        keepWithPrevious(fragments[fragments.length - 1], fragment);
        fragments.push(fragment);
      }
      yield;
    }
    return index < fragments.length;
  }
  const bodies = yield* flow(fragments, reach, bodyHeight, ctx, maxPages);
  if (bodies.length > maxPages) throw tooManyPages(maxPages);

  // The page count is final: the content never depends on the bands. Each band with a page token is laid out again
  // with its tokens as wide as the numbers the document prints, the same items on every page. It is charged only
  // for what it makes beyond its first layout.
  const reserve = createTokenReserve(bodies.length, ctx.book, ctx.checkpoint);
  for (const key of bandKeys) {
    const band = doc.page[key];
    const first = bands[key];
    if (band && first?.some(hasToken)) {
      let items = 0;
      let segments = 0;
      const reserveCtx: LayoutContext = {
        ...ctx,
        tokenReserve: reserve,
        charge: (more: number, moreSegments = 0): void => {
          items += more;
          segments += moreSegments;
        },
      };
      const laidOut = layoutBand(doc, band, key, bodyWidth, reserveCtx);
      const before = charged[key]!;
      ctx.charge(Math.max(0, items - before.items), Math.max(0, segments - before.segments));
      bands[key] = laidOut;
    }
    yield;
  }

  const pages: Page[] = [];
  for (const [index, placed] of bodies.entries()) {
    ctx.checkpoint();
    const first = index === 0;
    const header = first && doc.page.firstHeader ? bands.firstHeader : bands.header;
    const footer = first && doc.page.firstFooter ? bands.firstFooter : bands.footer;
    // What is drawn on this page again: the bands, the header rows a table repeats and, after the first
    // page, the blocks placed on every page. Charged before the page's items are made, in the order they are
    // drawn, each drawing in the name of its asset.
    const repeated: Item[][] = [header ?? []];
    for (const { fragment, index: at } of placed) if (fragment !== fragments[at]) repeated.push(fragment.items);
    if (!first) for (const drawing of ctx.placed) if (drawing.pages === 'all') repeated.push(drawing.items);
    repeated.push(footer ?? []);
    chargeByAsset(ctx, repeated);
    const body = placed.flatMap(({ fragment, y }) =>
      fragment.items.map((item) => translate(item, margins.left, margins.top + y)),
    );
    // A block placed on every page is drawn tagged on the first one and as artifacts on the others.
    const drawings = ctx.placed.flatMap(({ pages, items: drawn }) =>
      index === 0 ? drawn : pages === 'all' ? drawn.map(asLayoutArtifact) : [],
    );
    const items = [...(header ?? []), ...body, ...drawings, ...(footer ?? [])];
    pages.push({
      width: pageWidth,
      height: pageHeight,
      items: resolveTokens(items, index + 1, bodies.length, ctx.book),
    });
    yield;
  }
  return { pages, tags: ctx.tags };
}

/** Whether an item shows a page number or count. */
const hasToken = (item: Item): boolean => item.kind === 'text' && item.token !== undefined;

/** The placeholder at the start of a page token run's text. */
const PLACEHOLDER = /^[0-9]+/;

const tooManyPages = (maxPages: number): RenderError =>
  new RenderError('LIMIT_EXCEEDED', `the document has more than ${maxPages} pages`, { limit: 'maxPages', value: maxPages });

/** A header or footer laid out in page coordinates, its page tokens still placeholders. */
function layoutBand(doc: DocumentNode, band: Band, key: BandKey, width: number, ctx: LayoutContext): Item[] {
  const { height: pageHeight, margins } = doc.page;
  const path = `page.${key}`;
  const header = key === 'header' || key === 'firstHeader';
  const reaches = (): RenderError => impossible(`the ${key} reaches into the page body`, path);
  // The height the band may take before it reaches into the body: its text stops there with the same error.
  const room = header
    ? margins.top - (band.offset ?? DEFAULT_OFFSET * margins.top)
    : margins.bottom - (band.offset ?? DEFAULT_OFFSET * margins.bottom);
  const bandCtx: LayoutContext = {
    ...ctx,
    artifact: 'pagination',
    path,
    textBound: { height: room + EPSILON, fail: reaches, contained: true },
  };
  const fragments = layoutBlocks(band.content, width, bandCtx, `${path}.content`);
  const items: Item[] = [];
  let y = 0;
  fragments.forEach((fragment, index) => {
    if (index > 0) y += fragments[index - 1]!.spaceAfter;
    for (const item of fragment.items) items.push(translate(item, 0, y));
    y += fragment.height;
  });
  // A page number or count wider than the band, at either side, outside a cell (which checks its own column).
  checkTokenLines(items, width, bandCtx, `the ${key} is wider than the page body`, path);

  let top: number;
  if (header) {
    top = band.offset ?? DEFAULT_OFFSET * margins.top;
    if (top + y > margins.top + EPSILON) throw reaches();
  } else {
    top = pageHeight - (band.offset ?? DEFAULT_OFFSET * margins.bottom) - y;
    if (top < pageHeight - margins.bottom - EPSILON) throw reaches();
  }
  return items.map((item) => translate(item, margins.left, top));
}

/** Turns each `keepWithNext` into an `avoid` on the fragment after it, carried through spacers. */
function applyKeepWithNext(fragments: Fragment[]): void {
  for (let i = 1; i < fragments.length; i += 1) keepWithPrevious(fragments[i - 1], fragments[i]!);
}

/** A spacer, kept or not. */
const isSpacer = (fragment: Fragment): boolean => fragment.discardable === true || fragment.keptSpacer === true;

/**
 * Applies the `keepWithNext` of `previous` to `fragment`, which comes right after it. A spacer passes the
 * keep on to what follows it, so a heading stays with the first block after its spacers.
 */
function keepWithPrevious(previous: Fragment | undefined, fragment: Fragment): void {
  if (!previous?.keepWithNext) return;
  const avoidedBefore = fragment.breakBefore === 'avoid';
  avoidBreak(fragment);
  if (isSpacer(fragment) && fragment.breakBefore === 'avoid') fragment.keepWithNext = true;
  if (fragment.keptSpacer && !avoidedBefore && fragment.breakBefore === 'avoid') fragment.carried = true;
}

/**
 * Places fragments top to bottom and returns the fragments of each page. When a fragment does not fit, the
 * page breaks before it, or before the nearest earlier fragment on the page that allows a break. Each new
 * page starts at a later fragment than the one before, so the loop ends after at most one page per fragment.
 * A table row that starts a page after an earlier row of its table gets the table's header placed above it
 * first; the row is placed on that page or the layout fails, so the repeat never stands alone or loops.
 * Content placed on page `maxPages + 1` is `LIMIT_EXCEEDED` at once: a page that ends up empty is dropped
 * at the end, so only content makes a page count. `reach(i)` lays out blocks until fragment `i` exists and
 * says whether it does. Yields after each page and each block laid out. Exported for tests.
 * @internal
 */
export function* flow(
  fragments: Fragment[],
  reach: (index: number) => Generator<void, boolean, void>,
  bodyHeight: number,
  ctx: LayoutContext,
  maxPages: number,
): Generator<void, Placed[][], void> {
  let page: Placed[] = [];
  /** For each position on the page, the position of the last content at or before it, or -1. */
  let lastContent: number[] = [];
  const pages: Placed[][] = [page];
  ctx.checkpoint();
  const newPage = (): void => {
    page = [];
    lastContent = [];
    pages.push(page);
    ctx.checkpoint();
  };
  /** Removes the fragments from position `at` on. */
  const cut = (at: number): void => {
    page.splice(at);
    lastContent.length = at;
  };
  /** Whether the page has content before position `at`. */
  const contentBefore = (at: number): boolean => at > 0 && lastContent[at - 1]! !== -1;
  const put = (placed: Placed): void => {
    page.push(placed);
    lastContent.push(isContent(placed) ? page.length - 1 : (lastContent[lastContent.length - 1] ?? -1));
    if (pages.length > maxPages && isContent(placed)) throw tooManyPages(maxPages);
  };

  /** Whether a fragment that is not a spacer follows fragment `index`; lays out blocks as far as needed. */
  function* visibleAfter(index: number): Generator<void, boolean, void> {
    for (let k = index + 1; yield* reach(k); k += 1) {
      if (!isSpacer(fragments[k]!)) return true;
    }
    return false;
  }

  let i = 0;
  /** Ordinary spacers given up by a kept run that was too tall only because of them, with their heights. */
  const dropped = new Map<Fragment, number>();
  /**
   * Gives up `keepTogether: 'ifFits'` keeps of the run that fits on no page (the page and fragment `i`): the
   * outermost one of each fragment, and as many more as change nothing on their own, so that at least one fragment
   * gets its break back. The spacers the run gave up get their heights back, so what is no longer kept is laid out
   * as unkept content. The page is laid out again from the first fragment that changed. False when no fragment of
   * the run is kept that way.
   */
  const release = (): boolean => {
    // The fragments of the run, each once: a table's repeated header rows stand at the index of their row.
    const run = page.filter((placed) => placed.fragment === fragments[placed.index]).map((placed) => placed.index);
    run.push(i);
    const left = (held: NonNullable<Fragment['ifFits']>): number => levelsOf(held.kept) - held.released;
    let fewest = Infinity;
    for (const at of run) {
      const held = fragments[at]!.ifFits;
      if (held) fewest = Math.min(fewest, left(held));
    }
    if (fewest === Infinity) return false;
    let from = Infinity;
    for (const at of run) {
      ctx.checkpoint();
      const fragment = fragments[at]!;
      const held = fragment.ifFits;
      if (held) {
        held.released += fewest;
        if (left(held) === 0) {
          fragment.ifFits = undefined;
          fragment.breakBefore = held.breakBefore;
          if (held.soft) fragment.soft = true;
          else delete fragment.soft;
          keepWithPrevious(fragments[at - 1], fragment);
          from = Math.min(from, at);
        }
      }
      const height = dropped.get(fragment);
      if (height !== undefined) {
        fragment.height = height;
        dropped.delete(fragment);
        from = Math.min(from, at);
      }
    }
    // Everything before the first fragment that changed is placed as it was.
    const at = page.findIndex((placed) => placed.index >= from);
    if (at !== -1) {
      i = page[at]!.index;
      cut(at);
    }
    return true;
  };
  /** Puts the first piece of row `i` in the row's place and the rest after it; the page ends with the piece. */
  const endPageWith = (parts: SplitFragment, placed?: { y: number }): void => {
    fragments[i] = parts.head;
    fragments.splice(i + 1, 0, parts.tail);
    if (placed) put({ fragment: parts.head, index: i, y: placed.y, height: parts.head.height });
    i += 1;
    newPage();
  };
  let started = pages.length;
  while (yield* reach(i)) {
    if (pages.length !== started) {
      started = pages.length;
      yield;
    }
    ctx.checkpoint();
    const fragment = fragments[i]!;
    if (fragment.breakBefore === 'forced' && contentBefore(page.length)) newPage();
    const last = contentBefore(page.length) ? page[lastContent[page.length - 1]!] : undefined;
    if (!last && fragment.discardable) {
      put({ fragment, index: i, y: 0, height: 0 });
      i += 1;
      continue;
    }
    if (!last && fragment.repeat && fragments[i - 1]?.repeat === fragment.repeat) {
      const parts = placeWithRepeat(put, fragment, i, bodyHeight);
      if (parts) endPageWith(parts);
      else i += 1;
      continue;
    }
    // A spacer taller than the page body that a keep ties to its neighbours cannot take a break: it is dropped
    // where it stands, so a keep never makes its height an error.
    if (fragment.discardable && fragment.breakBefore === 'avoid' && fragment.height > bodyHeight + EPSILON) {
      if (fragment.clearsSide && last) {
        // The end of a beside block's content: what follows still starts below the side.
        const at = last.y + last.height + last.fragment.spaceAfter;
        put({ fragment, index: i, y: at, height: clearedHeight(page, fragment, at, 0) });
      } else put({ fragment, index: i, y: 0, height: 0 });
      i += 1;
      continue;
    }
    // Nothing is added at the top of a page: the gap counts only after content.
    const y = last ? last.y + last.height + last.fragment.spaceAfter : 0;
    // A fragment may need more room on the page than its own height (`reserve`); what follows it does not.
    const needs = fragment.reserve === undefined ? fragment.height : Math.max(fragment.height, fragment.reserve);
    if (y + needs <= bodyHeight + EPSILON) {
      put({ fragment, index: i, y, height: fragment.clearsSide ? clearedHeight(page, fragment, y, fragment.height) : fragment.height });
      i += 1;
      continue;
    }
    // Too tall for any page: named by its own path, whatever it is kept with. A spacer is dropped at the top
    // of the next page instead. This also covers every fragment that does not fit on an empty page.
    if (!fragment.discardable && !fragment.split && needs > bodyHeight + EPSILON) {
      throw impossible('a part of the content is taller than the page body', fragment.path);
    }
    // A row that may be split is cut in the room left, also one kept with the header rows, a heading or a group
    // before it (`cutWhereItStands`) when the cut leaves what every cell must keep, where the run it closes could
    // move. Otherwise a kept row moves first, as every kept fragment does, and is cut only where nothing can move
    // (below): there the run's ordinary spacers are dropped first, so the row may fit whole.
    const movable = fragment.cutWhereItStands && breakIndex(page, fragment, contentBefore) !== undefined;
    if (fragment.split && (!last || fragment.breakBefore !== 'avoid' || movable)) {
      const parts = fragment.split(bodyHeight - y, !last);
      if (parts) {
        endPageWith(parts, { y });
        continue;
      }
      if (!last) throw impossible('a part of the content is taller than the page body', fragment.path);
    }

    // A kept spacer held only by the keep of the block before it lets go when nothing visible follows it.
    const free = fragment.carried === true && !(yield* visibleAfter(i));
    // When no break is allowed, a paragraph gives up its own widow or orphan mark on the line that does not
    // fit and breaks right there. A hard `avoid` from a keep is never given up.
    const at = free ? page.length : (breakIndex(page, fragment, contentBefore) ?? (fragment.soft ? page.length : undefined));
    if (at === undefined) {
      // The kept run is too tall only because of its spacers: they give up their height and the page is
      // laid out again from its first fragment. Each pass empties at least one spacer, so this ends.
      const run = [...page.map((placed) => placed.fragment), fragment];
      const spacers = run.filter((f) => f.discardable && f.height > 0);
      if (spacers.length > 0 && heightWithout(run) <= bodyHeight + EPSILON) {
        for (const spacer of spacers) {
          if (!dropped.has(spacer)) dropped.set(spacer, spacer.height);
          spacer.height = 0;
        }
        i = page[0]!.index;
        cut(0);
        continue;
      }
      // The run starts the page and cannot move: a row that may be split is cut below what it is kept with.
      if (fragment.split) {
        const room = bodyHeight - y;
        const parts = fragment.split(room, false);
        if (parts) {
          endPageWith(parts, { y });
          continue;
        }
        // Kept with the row before it (`keepLastRows`), and no cut fits below that row: the keep is given
        // up and the row starts the next page, where it is cut if it has to be. Below the header rows there
        // is nothing to give up, so the row is cut there or fails.
        if (fragments[i - 1]?.split) {
          newPage();
          continue;
        }
        let forced: SplitFragment | undefined;
        try {
          forced = fragment.split(room, true);
        } catch (error) {
          // No piece of the row fits below what it is kept with: a keep that holds only when it fits is given up.
          if (error instanceof RenderError && error.code === 'LAYOUT_IMPOSSIBLE' && release()) continue;
          throw error;
        }
        if (forced) {
          endPageWith(forced, { y });
          continue;
        }
        // Nothing of the row can be cut off (it has no content): it fails as a row that is never split.
      }
      // Content kept together only when it fits on a page does not fit with what it is kept with.
      if (release()) continue;
      // A line a table repeats above its rows takes no room and is not what failed to fit.
      const first = (page.find((placed) => isContent(placed) && !(placed.glued && placed.height === 0)) ?? page.find(isContent)!).fragment;
      throw impossible('content kept together is taller than the page body', first.keepPath ?? first.path);
    }
    if (at < page.length) {
      i = page[at]!.index;
      cut(at);
    }
    newPage();
  }

  // A page that ended up holding only page breaks or dropped spacers, after the last content.
  while (pages.length > 1 && !pages[pages.length - 1]!.some(isContent)) pages.pop();
  return pages;
}

/**
 * The height a fragment placed at `y` takes on its page when what follows must start below every reserve placed
 * before it there: `height` (its own, or 0 where it is dropped), or more, down to the lowest bottom of those reserves.
 */
function clearedHeight(page: Placed[], fragment: Fragment, y: number, height: number): number {
  let bottom = y + height;
  for (const placed of page) {
    const { reserve } = placed.fragment;
    if (reserve !== undefined) bottom = Math.max(bottom, placed.y + reserve);
  }
  if (fragment.reserve !== undefined) bottom = Math.max(bottom, y + fragment.reserve);
  return bottom - y;
}

/** The height of kept fragments stacked, with the gaps between them and without the spacers. */
function heightWithout(run: Fragment[]): number {
  const kept = run.filter((f) => !f.discardable);
  return kept.reduce((sum, f, k) => sum + f.height + (k < kept.length - 1 ? f.spaceAfter : 0), 0);
}

/**
 * Starts a page with the rows a table repeats (its header) and then `fragment`, the row the table continues
 * with, all glued together so the header never stands alone. Both have to fit on the empty page.
 */
function placeWithRepeat(put: (placed: Placed) => void, fragment: Fragment, index: number, bodyHeight: number): SplitFragment | undefined {
  if (!fragment.split && fragment.height > bodyHeight + EPSILON) {
    throw impossible('a part of the content is taller than the page body', fragment.path);
  }
  let y = 0;
  for (const repeated of fragment.repeat!) {
    put({ fragment: repeated, index, y, height: repeated.height, glued: true });
    y += repeated.height + repeated.spaceAfter;
  }
  if (y + fragment.height > bodyHeight + EPSILON) {
    // A row that may be split continues below the repeated rows as far as the page goes.
    const parts = fragment.split?.(bodyHeight - y, true);
    if (!parts) throw impossible('the header rows and a row of a table are taller than the page body', fragment.repeat![0]!.path);
    put({ fragment: parts.head, index, y, height: parts.head.height, glued: true });
    return parts;
  }
  put({ fragment, index, y, height: fragment.height, glued: true });
  return undefined;
}

/**
 * Where the page breaks when `fragment` does not fit: `page.length` to break right before it, or the
 * position of a placed fragment to move it and everything after it to the next page. Only positions with
 * content before them on the page (`contentBefore`) count, so the next page always starts later.
 */
function breakIndex(page: Placed[], fragment: Fragment, contentBefore: (at: number) => boolean): number | undefined {
  if (fragment.breakBefore !== 'avoid') return page.length;
  for (let at = page.length - 1; at > 0; at -= 1) {
    const placed = page[at]!;
    if (!placed.glued && placed.fragment.breakBefore !== 'avoid' && contentBefore(at)) return at;
  }
  return undefined;
}

type TextItem = Extract<Item, { kind: 'text' }>;

/**
 * Puts the page number and count into token runs and places each line that holds one again: the runs keep
 * their order and the line keeps its alignment, with every run measured as drawn.
 */
function resolveTokens(items: Item[], pageNumber: number, pageCount: number, book: FontBook): Item[] {
  const lines = new Map<TokenLine, number[]>();
  items.forEach((item, index) => {
    if (item.kind !== 'text' || !item.line) return;
    const list = lines.get(item.line) ?? [];
    list.push(index);
    lines.set(item.line, list);
  });
  if (lines.size === 0) return items;

  const out = [...items];
  // As the runs were measured when the line was made: a run of a paragraph with right-to-left text with its shaping,
  // a run without a script of its own with its script.
  const widthOf = (item: TextItem, text: string): number => book.measure(item.face, text, item.size, item.features, item.shaping, item.script);
  for (const [line, indexes] of lines) {
    const runs = indexes.map((index) => out[index] as TextItem);
    const offset = (width: number): number =>
      line.align === 'right' ? line.width - width : line.align === 'center' ? (line.width - width) / 2 : 0;
    const oldWidth = runs.reduce((sum, run) => sum + widthOf(run, run.text), 0);
    const left = runs[0]!.x - offset(oldWidth);
    const texts = runs.map((run) => {
      if (!run.token) return run.text;
      // The placeholder is digits (`000`, or the reserve of a header or footer), followed by a hyphen when the line
      // was hyphenated right after it.
      return String(run.token === 'pageNumber' ? pageNumber : pageCount) + run.text.replace(PLACEHOLDER, '');
    });
    const widths = runs.map((run, k) => widthOf(run, texts[k]!));
    let x = left + offset(widths.reduce((sum, w) => sum + w, 0));
    // The typed text of a line of a paragraph with right-to-left text gets the digits too.
    const typed = runs[0]!.logical;
    const logical = typed && {
      text: typed.text.replaceAll(TYPED_TOKEN.pageNumber, String(pageNumber)).replaceAll(TYPED_TOKEN.pageCount, String(pageCount)),
    };
    indexes.forEach((index, k) => {
      out[index] = { ...runs[k]!, text: texts[k]!, x, ...(logical ? { logical } : {}) };
      x += widths[k]!;
    });
  }
  return out;
}
