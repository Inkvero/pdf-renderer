// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A model of where `beside` places its parts, written from the rules of the block and of the ordinary flow
// (spacers, keeps, page breaks) as the docs state them, not from the layout code. Tests compare the library
// with it; it never calls the library.
//
// Input
//
// - `content`: the content as laid out alone at the narrow width, as a list of fragments in order. A
//   fragment is a piece the flow places whole: a line of a paragraph, a row of a table, any other block.
//     - `height`: its height in points.
//     - `spaceAfter` (default 0): the space below it before the next fragment; dropped when the next one
//       starts a page.
//     - `discardable` (default false): an ordinary spacer (not `keep: true`), which the flow drops when it
//       would be the first thing on a page, and which, when it does not fit where it stands, goes to the
//       next page and is dropped there.
//     - `keepWithNext` (default false): must stand on the same page as the next fragment that is not a
//       discardable spacer (a heading, or a line kept by widow and orphan control, or a group's keep).
//     - `splittable` (default false): a row of a `splitRows` table that may be cut across pages. Where it
//       has to be cut, the model does not know where the cuts fall (see "Open cases").
// - `sideHeight`: the height of the side, laid out whole at its width.
// - `bodyHeight`: the height of the page body, the same on every page.
// - `startY`: where the block starts on its first page, from the top of the body (0 is the top: nothing
//   stands before the block on that page, for example because a spacer before it was dropped there).
//
// Output
//
// - `form`: 'onePiece' or 'flow', or 'impossible' (`LAYOUT_IMPOSSIBLE`) with a reason.
// - `side`: the page (0 is the block's first page) and y of the side's top edge.
// - `content`: per fragment, its page and y, or 'dropped'.
// - `after`: the page and y of the bottom of the taller of side and content, where what follows starts
//   (plus the block's own space after, which the ordinary flow adds and drops at a page top).
// - `open`: the open cases the input ran into; empty when every value is given by the rules. A value the
//   rules leave open is 'unspecified', never a guess.
//
// The rules
//
// 1. One piece exactly when the content, measured as one piece holds it, is no taller than the side. The
//    measure is the content as laid out alone from the top of an empty column: leading ordinary spacers
//    dropped, every later fragment counted (inner and trailing ordinary spacers included) with the
//    `spaceAfter` between fragments, without the last one's. One piece is unbreakable and as tall as the
//    side; it starts at `startY` when it fits there, else at the top of the next page.
// 2. Otherwise the content flows as it does alone, and the side stands at the top of the first page that
//    holds the content's first fragment that is not discardable (the "first fragment"). That fragment is
//    placed only where the side fits beside it too (its fit test uses the larger of its height and the
//    side's); leading spacers move with it and never separate it from the side. The column stays reserved
//    on later pages, which does not change where the narrow content goes.
// 3. When the side does not fit in what is left of the page, the whole block (side and the first fragment)
//    starts on the next page.
// 4. What follows starts below the taller of the two.
// 5. A side taller than the body, or a fragment that cannot be cut and is taller than the body, is
//    `LAYOUT_IMPOSSIBLE`.
//
// Open cases (returned as 'unspecified', listed in `open`)
//
// - A leading ordinary spacer that stays in the middle of a page (the block does not start at a page top
//   and the spacer and the first fragment fit there). The rules say the side goes with the first fragment
//   and also that the side's top edge is the block's top; with a spacer between, these differ. The model
//   computes both readings: where they agree (the pages, the content's positions) the value is given, and
//   where they differ (the side's y, and in the one-piece form whether the spacer takes room) it is
//   'unspecified'.
// - A row that has to be cut. Where the cuts fall depends on the row's lines, which this input does not
//   carry. For the first fragment, the rule is that the block starts on the current page when the side
//   fits there and on the next when it does not, never a piece without the side: the side and the row's
//   first piece are given, everything after is 'unspecified'. Any other cut row and everything after it
//   are 'unspecified'.
// - A run kept together (`keepWithNext`) that does not fit even from the top of a page: how the flow gives
//   up the keep is outside these rules; from that run on, everything is 'unspecified'.
// - The last fragment's `keepWithNext` reaches what follows the block, which is outside the model.

export interface Fragment {
  readonly height: number;
  readonly spaceAfter?: number;
  readonly discardable?: boolean;
  readonly keepWithNext?: boolean;
  readonly splittable?: boolean;
}

export interface BesideInput {
  readonly content: readonly Fragment[];
  readonly sideHeight: number;
  readonly bodyHeight: number;
  readonly startY: number;
}

export type Unspecified = 'unspecified';

export interface At {
  readonly page: number | Unspecified;
  readonly y: number | Unspecified;
}

export type FragmentAt = At | 'dropped' | Unspecified;

export interface BesidePlaced {
  readonly form: 'onePiece' | 'flow';
  readonly side: At;
  readonly content: readonly FragmentAt[];
  readonly after: At;
  readonly open: readonly string[];
}

export interface BesideImpossible {
  readonly form: 'impossible';
  readonly reason: string;
  /** The fragment that cannot be placed; absent when the side is the cause. */
  readonly index?: number;
}

export type BesideModel = BesidePlaced | BesideImpossible;

const OPEN_LEADING = 'a leading ordinary spacer in the middle of a page: side at the block top or beside the first fragment';
const OPEN_CUT_FIRST = 'the first fragment is cut: positions after its first piece depend on where the row is cut';
const OPEN_CUT = 'a row is cut: positions from it on depend on where the row is cut';
const OPEN_KEEP = 'a run kept together does not fit from the top of a page';

const UNSPEC: At = { page: 'unspecified', y: 'unspecified' };

/** Where `beside` places its parts, from the rules above. */
export function besideModel(input: BesideInput): BesideModel {
  check(input);
  const { content, sideHeight, bodyHeight } = input;
  if (sideHeight > bodyHeight) return { form: 'impossible', reason: 'the side is taller than the page body' };
  const first = firstIndex(content);
  const measured = first < 0 ? 0 : stack(content, first).height;
  if (measured <= sideHeight) {
    return merge(onePiece(input, first, false), onePiece(input, first, true));
  }
  const a = flow(input, first, 'sideAtBlockTop');
  const b = flow(input, first, 'sideWithFirst');
  if (a.form === 'impossible') return a;
  if (b.form === 'impossible') return b;
  return merge(a, b);
}

function check(input: BesideInput): void {
  const finite = (v: number, name: string): void => {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`${name} must be a finite number of at least 0`);
  };
  finite(input.sideHeight, 'sideHeight');
  finite(input.bodyHeight, 'bodyHeight');
  finite(input.startY, 'startY');
  if (input.startY > input.bodyHeight) throw new RangeError('startY must not be below the page body');
  input.content.forEach((f, i) => {
    finite(f.height, `content[${i}].height`);
    finite(f.spaceAfter ?? 0, `content[${i}].spaceAfter`);
  });
}

function firstIndex(content: readonly Fragment[]): number {
  return content.findIndex((f) => f.discardable !== true);
}

/** Offsets of the fragments from `from` on, stacked from 0, and the height of the stack. */
function stack(content: readonly Fragment[], from: number): { offsets: number[]; height: number } {
  const offsets: number[] = [];
  let y = 0;
  let height = 0;
  for (let i = from; i < content.length; i++) {
    const f = content[i]!;
    offsets[i] = y;
    height = y + f.height;
    y = height + (f.spaceAfter ?? 0);
  }
  return { offsets, height };
}

/**
 * The one-piece form. `countLeading` is the reading in which a leading ordinary spacer in the middle of a
 * page takes room as it would in the ordinary flow; at a page top both readings drop it.
 */
function onePiece(input: BesideInput, first: number, countLeading: boolean): BesidePlaced {
  const { content, sideHeight, bodyHeight, startY } = input;
  const at = (from: number): { offsets: number[]; height: number } =>
    from >= content.length ? { offsets: [], height: 0 } : stack(content, from);
  const firstOrEnd = first < 0 ? content.length : first;
  let from = countLeading && startY > 0 ? 0 : firstOrEnd;
  let laid = at(from);
  let page = 0;
  let top = startY;
  if (startY + Math.max(sideHeight, laid.height) > bodyHeight) {
    page = 1;
    top = 0;
    from = firstOrEnd;
    laid = at(from);
  }
  const height = Math.max(sideHeight, laid.height);
  const placed: FragmentAt[] = content.map((_, i) => (i < from ? 'dropped' : { page, y: top + laid.offsets[i]! }));
  return { form: 'onePiece', side: { page, y: top }, content: placed, after: { page, y: top + height }, open: [] };
}

type Reading = 'sideAtBlockTop' | 'sideWithFirst';

/** The flow form under one reading of where the side stands when a leading spacer stays mid-page. */
function flow(input: BesideInput, first: number, reading: Reading): BesideModel {
  const { content, sideHeight, bodyHeight, startY } = input;
  const n = content.length;
  const placed: FragmentAt[] = new Array<FragmentAt>(n).fill('unspecified');
  const open: string[] = [];
  let page = 0;
  let y = startY;
  // Nothing placed on this page yet: a spacer here is dropped and no space after counts.
  let pageStart = startY === 0;
  let prevSpace = 0;
  // Index of the first fragment placed on this page, or -1.
  let firstOnPage = -1;
  let side: At = UNSPEC;
  let stopped = false;

  const newPage = (): void => {
    page++;
    y = 0;
    pageStart = true;
    prevSpace = 0;
    firstOnPage = -1;
  };
  const put = (i: number, at: number): void => {
    const f = content[i]!;
    placed[i] = { page, y: at };
    y = at + f.height;
    prevSpace = f.spaceAfter ?? 0;
    pageStart = false;
    if (firstOnPage < 0) firstOnPage = i;
  };
  // Leading spacers placed on this page before the first fragment.
  const leadingPlaced = (): boolean => {
    for (let i = 0; i < first; i++) {
      const p = placed[i]!;
      if (typeof p === 'object' && p.page === page) return true;
    }
    return false;
  };
  // Where the run that `j` closes starts: back over fragments kept with the next one, and over spacers
  // between them; a run that reaches the first fragment takes the leading spacers along.
  const runStart = (j: number): number => {
    let k = j;
    for (;;) {
      let q = k - 1;
      while (q >= 0 && content[q]!.discardable === true) q--;
      if (q < 0 || content[q]!.keepWithNext !== true) break;
      const p = placed[q]!;
      if (typeof p !== 'object' || p.page !== page) break;
      k = q;
    }
    return k <= first ? 0 : k;
  };
  // A run can move to the next page when something stands before it on this page.
  const movable = (k: number): boolean => (page === 0 && startY > 0) || (firstOnPage >= 0 && firstOnPage < k);

  let i = 0;
  let guard = 0;
  while (i < n) {
    if (++guard > 1_000_000) throw new Error('the model did not end');
    const f = content[i]!;
    if (f.discardable === true) {
      if (pageStart) {
        placed[i] = 'dropped';
      } else if (y + prevSpace + f.height <= bodyHeight) {
        put(i, y + prevSpace);
      } else {
        placed[i] = 'dropped';
        newPage();
      }
      i++;
      continue;
    }
    const at = pageStart ? y : y + prevSpace;
    const isFirst = i === first;
    const blockTop = isFirst && leadingPlaced() ? startY : at;
    const sideFits = reading === 'sideWithFirst' ? at + sideHeight <= bodyHeight : blockTop + sideHeight <= bodyHeight;
    const fits = at + f.height <= bodyHeight && (!isFirst || sideFits);
    if (fits) {
      if (isFirst) side = { page, y: reading === 'sideWithFirst' ? at : blockTop };
      put(i, at);
      i++;
      continue;
    }
    if (f.splittable === true && (!isFirst || sideFits)) {
      // The row is cut here. For the first fragment the side fits, so the block starts on this page with
      // the row's first piece at `at`; where the cuts fall (and whether a piece of any other row fits
      // here) is not given by this input.
      if (isFirst) {
        side = { page, y: reading === 'sideWithFirst' ? at : blockTop };
        placed[i] = { page, y: at };
        open.push(OPEN_CUT_FIRST);
      } else {
        open.push(OPEN_CUT);
      }
      stopped = true;
      break;
    }
    const k = runStart(i);
    if (movable(k)) {
      for (let m = k; m < n; m++) placed[m] = 'unspecified';
      if (k <= first) side = UNSPEC;
      newPage();
      i = k;
      continue;
    }
    if (k === i || (k === 0 && i === first)) {
      // Nothing to move: the fragment alone is too tall for a page (the side fits on any page).
      return { form: 'impossible', reason: 'a fragment taller than the page body', index: i };
    }
    open.push(OPEN_KEEP);
    for (let m = k; m < n; m++) placed[m] = 'unspecified';
    if (k <= first) side = UNSPEC;
    stopped = true;
    break;
  }

  let after: At = UNSPEC;
  if (!stopped && typeof side.page === 'number' && typeof side.y === 'number') {
    const sideBottom = side.y + sideHeight;
    after = page > side.page ? { page, y } : { page, y: Math.max(y, sideBottom) };
  }
  return { form: 'flow', side, content: placed, after, open };
}

function mergeAt(a: At, b: At): At {
  if (a.page !== b.page) return UNSPEC;
  return { page: a.page, y: a.y === b.y ? a.y : 'unspecified' };
}

function mergeFragment(a: FragmentAt, b: FragmentAt): FragmentAt {
  if (a === 'dropped' && b === 'dropped') return 'dropped';
  if (typeof a === 'object' && typeof b === 'object') return mergeAt(a, b);
  return 'unspecified';
}

/** Two readings of an open case: what they agree on is given, the rest is 'unspecified'. */
function merge(a: BesidePlaced, b: BesidePlaced): BesidePlaced {
  const side = mergeAt(a.side, b.side);
  const content = a.content.map((f, i) => mergeFragment(f, b.content[i]!));
  const after = mergeAt(a.after, b.after);
  const open = [...new Set([...a.open, ...b.open])];
  const differs =
    JSON.stringify(side) !== JSON.stringify(a.side) ||
    JSON.stringify(content) !== JSON.stringify(a.content) ||
    JSON.stringify(after) !== JSON.stringify(a.after);
  if (differs) open.push(OPEN_LEADING);
  return { form: a.form, side, content, after, open };
}
