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
//       would be the first thing on a page, which, when it does not fit where it stands, goes to the next
//       page and is dropped there, and which is dropped in place from a run kept together that would not
//       fit on a page with it (rules 4 and 4a).
//     - `keptSpacer` (default false): a spacer with `keep: true`. It is never dropped and behaves like an
//       empty block of its height, except that it is a spacer for the rules below: it never carries the
//       side, and a keep passes over it. Not together with `discardable`.
//     - `keepWithNext` (default false): must stand on the same page as the next fragment that is not a
//       spacer (a heading, or a line kept by widow and orphan control, or a group's keep); spacers between
//       them, kept or not, belong to the run. Ignored on a spacer.
//     - `splittable` (default false): a row of a `splitRows` table that may be cut across pages. Where it
//       has to be cut, the model does not know where the cuts fall (see "Open cases"). Ignored on a spacer.
//     - `minFirstPiece` (optional, only with `splittable`): the height of the smallest first piece the
//       row's rules allow, as laid out (the y inset above and below included): in the cell that needs the
//       most, the lines that may not stand alone at the start of a piece (two lines of a paragraph under
//       widow and orphan control, a heading with the line after it, empty lines with the line they stay
//       with). It says whether the row can start in the room left (rules 7 and 8). Absent: the model
//       does not know, and behaves as without it (a kept row is taken to allow no cut where it stands, so
//       it moves by rule 7a; otherwise the first fragment is taken to have a cut in the room when the side
//       fits, and any other row that has to be cut is an open case). The tests give it for every row whose
//       rules allow a cut.
//     - `headerRow` (default false): a header row of a table. It is never cut, is kept with the next
//       header row or the table's first body row (as `keepWithNext` is, but with the table's own rule for
//       a body row that has to be cut, rule 7), and is drawn again above the table's body rows on every
//       later page the table continues on. Not on a spacer, not with `splittable`.
//     - `bodyRow` (default false): a body row of a table. Only read after header rows: the table's body
//       rows are the `bodyRow` fragments that follow its header rows without a gap; a body row that starts
//       a later page than the header rows stands below the header rows drawn again there (rule 9).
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
// - `after`: the page and y where what follows starts (before the block's own space after, which the
//   ordinary flow adds and drops at a page top).
// - `open`: the open cases the input ran into; empty when every value is given by the rules. A value the
//   rules leave open is 'unspecified', never a guess.
//
// The rules
//
// 1. Leading spacers. The spacers at the start of the content, ordinary or kept, stand before the block
//    as they would stand before any block in the body: an ordinary one is dropped at a page top, stays
//    where it fits, and goes to the next page and is dropped there when it does not fit; a kept one is
//    an empty block. The "first fragment" is the content's first fragment that is not a spacer; the
//    block (the side, and in the one-piece form the whole piece) starts with it, so the side's top is
//    the first fragment's top. When the block moves to the next page, the leading spacers that stood on
//    the page before stay there.
// 2. One piece exactly when the content, measured as the one piece holds it, is no taller than the side.
//    The measure runs from the first fragment to the last: every later fragment counted at full height
//    (inner and trailing spacers, ordinary or kept, included) with the `spaceAfter` between fragments,
//    without the last one's. One piece is unbreakable and as tall as the side; it starts where the first
//    fragment would start when it fits there, else at the top of the next page.
// 3. Otherwise the content flows as it does alone, and the side stands beside the first fragment. That
//    fragment is placed only where the side fits beside it too (its fit test uses the larger of its
//    height and the side's); when the side does not fit in what is left of the page, the first fragment
//    and the side start on the next page together. The column stays reserved on later pages, which does
//    not change where the narrow content goes.
// 4. Spacers in a kept run. A run kept together (fragments with `keepWithNext` and the next fragment
//    that is not a spacer, with the spacers between) that does not fit where it stands moves to the next
//    page when something stands before it on its page. Where it cannot move (it starts its page), its
//    ordinary spacer is dropped in place and the run is laid out again where it stands.
// 4a. A spacer taller than the page body in a kept run. An ordinary spacer taller than the body that
//    follows, on its page, a fragment kept with the next (spacers between them aside) is dropped where
//    it stands, wherever the run starts; nothing moves for it, and the flow goes on below that fragment
//    on the same page. This holds also when the spacer is at the end of the content: the keep then
//    reaches what follows the block, and the run with the spacer fits on no page whatever follows. The
//    docs (spacer): "An ordinary spacer gives way: in the flow of the page, a spacer that would be the
//    first thing on a page is dropped, it is dropped from a run kept together that would not fit on a
//    page with it, and it never causes an error because of its height." A run that holds a spacer
//    taller than the body would not fit on any page with it, so moving the run never helps; the spacer
//    is dropped from it, and the run without it is placed by the ordinary rules (it stays where it
//    fits, and moves by rule 4 when it does not). At the end of the content, rule 5 then sets where
//    what follows starts (beside: "where the flow drops such a spacer, what follows still starts below
//    the side"). A run that also holds another ordinary spacer on this page is an open case.
// 5. The floor. What follows starts below the taller of side and content: on the page where the side
//    stands, at the larger of the content's bottom and the side's bottom, also when the flow has dropped
//    a spacer in place so that the content ends above the side; on a later page, below the content.
//    The docs (beside): "What follows the block starts below the taller of the side and the content."
// 6. A side taller than the body, or a fragment that cannot be cut and is taller than the body, is
//    `LAYOUT_IMPOSSIBLE`.
// 7. A row that has to be cut (it does not fit whole where it stands; for 7b and 7c, `minFirstPiece` given).
//    a. Kept with what stands before it (header rows, a heading, a fragment with `keepWithNext`: a
//       `headerRow` or a fragment that keeps with the next before it on this page, through its run): the
//       row is cut where it stands, below what it is kept with, when its first piece fits there (as in
//       7b); when it does not (7c), the run moves to the next page whole, and there, where the run starts
//       its page, the row is cut below what it is kept with. The docs (table, `splitRows`): "A row kept
//       with the header rows, a heading or a group kept with the next block is cut where it stands, below
//       them, whenever the cut leaves what every row must keep ... Where no such cut fits there, the row
//       moves with them to the next page and is cut below them there." (group, `'ifFits'`): "A row of a
//       table with `splitRows` kept with the group is cut below it where it stands when the cut leaves
//       what every row must keep, as below a heading; otherwise it moves with the group to the next page,
//       as any kept content does, and is cut below it there". (beside, "Where the block starts"): a first
//       row that does not fit entirely is cut below the side's top, "also when the row is kept with what
//       stands before it in the content (header rows, a heading, or a group kept with the next block), as
//       in the body". When the run holds the first fragment, the side moves with it. Without
//       `minFirstPiece` the row is taken to allow no cut where it stands: the run moves when something
//       stands before it on its page. (`keepLastRows`, whose rows still move with the row before them, is
//       not in this input.)
//    b. Not kept with anything before it: the row is cut here when its first piece fits below what
//       stands before it ("When the side fits, the block starts there, and a first row that does not fit
//       entirely is cut at the first place its rules allow below the side's top, up to the bottom of the
//       page"; table, `splitRows`: "a body row that does not fit the space left on the page" is cut).
//    c. When its first piece does not fit here, the row does not start here: "Every cell of a row starts
//       on the same page. When some cell cannot start in the space left (not even two lines fit, say),
//       the whole row starts on the next page and is cut there if it has to be." The run it closes moves
//       with it as any kept run does (rule 4 when it cannot move); a row whose first piece fits on no
//       page is `LAYOUT_IMPOSSIBLE`: "`LAYOUT_IMPOSSIBLE` is left for a line, or a heading with the line
//       after it, that fits on no page below the header rows".
//    The row's first piece then stands at the row's place; everything after it depends on where the
//    cut falls and is 'unspecified' (open case).
// 8. The block's start with a first row that has to be cut: when the side fits in what is left but the
//    row's first piece does not, the whole block (the side and the row) moves to the next page; nothing
//    of the block stays behind but the spacers before it. The docs ("Where the block starts") state the
//    side's half ("When it does not fit in what is left of the current page, the whole block ... starts
//    on the next page ... a row of a table with `splitRows` is never cut so that a piece of it stands on
//    a page without the side") and say "When the side fits, the block starts there, and a first row that
//    does not fit entirely is cut at the first place its rules allow below the side's top, up to the
//    bottom of the page"; they do not state the case where the rules allow no place in that room. The
//    rule rests on rule 7c (the row does not start where its first piece does not fit) and on the
//    accepted rule that no piece of the block stands without the side and the start of the content
//    (2026-12-12: "the block starts on that page when the side fits, on the next when it does not,
//    never a piece without the side").
// 9. Header rows drawn again. The docs (table): "The header rows stay with the first body row and are
//    drawn again above the rows on every page the table continues on"; with `splitRows`, a cut row
//    "continues on the next page, below the header rows". A body row that starts a page after the page
//    of its table's header rows stands below them, drawn again from the top of that page at the height
//    they have stacked. Such a row cannot move (the header rows drawn again start the page, and the next
//    page draws them again).
//
// Open cases (returned as 'unspecified', listed in `open`)
//
// - A row that has to be cut. Where the cuts fall depends on the row's lines, which this input does not
//   carry. For the first fragment, the rule is that the block starts on the current page when the side
//   fits there and on the next when it does not, never a piece without the side: the side and the row's
//   first piece are given, everything after is 'unspecified'. Any other cut row and everything after it
//   are 'unspecified'. With `minFirstPiece`, rules 7 and 8 decide where the row starts and its first
//   piece is given there; everything after that piece is 'unspecified'.
// - A run kept together that does not fit even from the top of a page (after its one ordinary spacer is
//   dropped, if it has one): how the flow gives up the keep is outside these rules; from that run on,
//   everything is 'unspecified'.
// - A run that cannot move and holds more than one ordinary spacer: whether all of them or only the one
//   that does not fit are dropped is not given; from that run on, everything is 'unspecified'.
// - The last fragment that is not a spacer has `keepWithNext`: its keep reaches what follows the block,
//   which is outside the model, so whether the last run (that fragment and the fragments kept with it on
//   its page, with the spacers between and after) moves with what follows is not given. From that run on,
//   everything is 'unspecified', and so is `after`; the side too when the run holds the first fragment
//   (in the one-piece form the piece is that run). Except for rule 4a: when a spacer after it, taller than
//   the body, is dropped in place, the values stay given, since rule 4a needs nothing of what follows.
// - Not modelled: "An ordinary spacer that follows a heading at the end of the document and does not fit
//   takes the heading with it to the next page, where the spacer is then dropped" (spacer). The input
//   does not say whether a keep is a heading's nor whether the block ends the document; rule 4a is for
//   any other case (a group's `keepWithNext`, or more content after the block).
// - A spacer taller than the body dropped from a kept run that holds another ordinary spacer on its
//   page (rule 4a): whether that one is dropped too is not given; from that run on, everything is
//   'unspecified'.
// - A row that cannot be cut, below header rows drawn again, that fits on a page alone but not below
//   them: the docs make only a row taller than the page body `LAYOUT_IMPOSSIBLE`; from that row on,
//   everything is 'unspecified'.

export interface Fragment {
  readonly height: number;
  readonly spaceAfter?: number;
  readonly discardable?: boolean;
  readonly keptSpacer?: boolean;
  readonly keepWithNext?: boolean;
  readonly splittable?: boolean;
  readonly minFirstPiece?: number;
  readonly headerRow?: boolean;
  readonly bodyRow?: boolean;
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

const OPEN_CUT_FIRST = 'the first fragment is cut: positions after its first piece depend on where the row is cut';
const OPEN_CUT = 'a row is cut: positions from it on depend on where the row is cut';
const OPEN_KEEP = 'a run kept together does not fit from the top of a page';
const OPEN_RUN_SPACERS = 'a run that cannot move holds more than one ordinary spacer';
const OPEN_CUT_START = 'a row is cut where it starts: positions after its first piece depend on where the row is cut';
const OPEN_TALL_SPACER = 'a spacer taller than the body is dropped from a kept run that holds another ordinary spacer';
const OPEN_BELOW_HEADER = 'a row that cannot be cut fits on a page but not below the header rows drawn again';
const OPEN_LAST_KEEP = 'the last fragment is kept with what follows the block, which is outside the model';

const UNSPEC: At = { page: 'unspecified', y: 'unspecified' };

const isSpacer = (f: Fragment): boolean => f.discardable === true || f.keptSpacer === true;
// Kept with the next fragment that is not a spacer: by `keepWithNext`, or as a table's header row.
const keeps = (f: Fragment): boolean => f.keepWithNext === true || f.headerRow === true;

/** Where `beside` places its parts, from the rules above. */
export function besideModel(input: BesideInput): BesideModel {
  check(input);
  const { content, sideHeight, bodyHeight } = input;
  if (sideHeight > bodyHeight)
    return {
      form: 'impossible',
      reason: 'the side is taller than the page body',
    };
  const first = content.findIndex((f) => !isSpacer(f));
  if (first < 0) return onePiece(input, first, { offsets: [], height: 0 });
  const measured = stack(content, first);
  if (measured.height <= sideHeight) return onePiece(input, first, measured);
  return flow(input, first);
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
    if (f.discardable === true && f.keptSpacer === true) {
      throw new RangeError(`content[${i}] is either an ordinary or a kept spacer, not both`);
    }
    if (f.minFirstPiece !== undefined) {
      finite(f.minFirstPiece, `content[${i}].minFirstPiece`);
      if (f.splittable !== true) throw new RangeError(`content[${i}].minFirstPiece needs splittable`);
      if (f.minFirstPiece > f.height) throw new RangeError(`content[${i}].minFirstPiece must not exceed height`);
    }
    if (f.headerRow === true && (isSpacer(f) || f.splittable === true || f.bodyRow === true)) {
      throw new RangeError(`content[${i}] is a header row: not a spacer, not splittable, not a body row`);
    }
    const next = input.content[i + 1];
    if (f.headerRow === true && next?.headerRow !== true && next?.bodyRow !== true) {
      throw new RangeError(`content[${i}] is a header row and must be followed by a header row or a body row`);
    }
  });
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
 * The one-piece form: the leading spacers flow as before any block, then the piece (from the first
 * fragment to the end, as tall as the larger of side and content) is placed as one fragment that carries
 * the side. With no fragment that is not a spacer, the piece is the side alone.
 */
function onePiece(input: BesideInput, first: number, measured: { offsets: number[]; height: number }): BesideModel {
  const { content } = input;
  const lead = first < 0 ? content.length : first;
  // The piece ends with the last fragment, so it carries that fragment's keep with what follows.
  const last = content.findLastIndex((f) => !isSpacer(f));
  const piece: Fragment = { height: measured.height, keepWithNext: last >= 0 && content[last]!.keepWithNext === true };
  const placed = flow({ ...input, content: [...content.slice(0, lead), piece] }, lead);
  if (placed.form === 'impossible') return placed;
  const top = placed.side;
  const at = (i: number): FragmentAt =>
    typeof top.page === 'number' && typeof top.y === 'number'
      ? { page: top.page, y: top.y + measured.offsets[i]! }
      : 'unspecified';
  return {
    form: 'onePiece',
    side: top,
    content: content.map((_, i) => (i < lead ? placed.content[i]! : at(i))),
    after: placed.after,
    open: placed.open,
  };
}

interface State {
  page: number;
  y: number;
  pageStart: boolean;
  prevSpace: number;
  firstOnPage: number;
  side: At;
}

/** The flow form; `first` is the index of the first fragment that is not a spacer. */
function flow(input: BesideInput, first: number): BesidePlaced | BesideImpossible {
  const { content, sideHeight, bodyHeight, startY } = input;
  const n = content.length;
  const placed: FragmentAt[] = new Array<FragmentAt>(n).fill('unspecified');
  const open: string[] = [];
  // Ordinary spacers dropped in place from a kept run that could not move.
  const dropInRun = new Set<number>();
  // The state before each fragment was last processed, to lay a run out again where it stands.
  const before: State[] = [];
  // Nothing placed on this page yet: a spacer here is dropped and no space after counts.
  let s: State = {
    page: 0,
    y: startY,
    pageStart: startY === 0,
    prevSpace: 0,
    firstOnPage: -1,
    side: UNSPEC,
  };
  let stopped = false;

  const newPage = (): void => {
    s = {
      ...s,
      page: s.page + 1,
      y: 0,
      pageStart: true,
      prevSpace: 0,
      firstOnPage: -1,
    };
  };
  const put = (i: number, at: number): void => {
    const f = content[i]!;
    placed[i] = { page: s.page, y: at };
    s.y = at + f.height;
    s.prevSpace = f.spaceAfter ?? 0;
    s.pageStart = false;
    if (s.firstOnPage < 0) s.firstOnPage = i;
  };
  const onThisPage = (i: number): boolean => {
    const p = placed[i]!;
    return typeof p === 'object' && p.page === s.page;
  };
  const prevNonSpacer = (j: number): number => {
    let q = j - 1;
    while (q >= 0 && isSpacer(content[q]!)) q--;
    return q;
  };
  // Where the run that `j` closes starts: back over fragments kept with the next one placed on this page,
  // and over the spacers between them.
  const runStart = (j: number): number => {
    let k = j;
    for (;;) {
      const q = prevNonSpacer(k);
      if (q < 0 || !keeps(content[q]!) || !onThisPage(q)) break;
      k = q;
    }
    return k;
  };
  // The ordinary spacers of the run from `k` placed on this page before `j`.
  const runSpacers = (k: number, j: number): number[] => {
    const out: number[] = [];
    for (let m = k; m < j; m++) if (content[m]!.discardable === true && onThisPage(m)) out.push(m);
    return out;
  };
  // A run can move to the next page when something stands before it on this page.
  const movable = (k: number): boolean => (s.page === 0 && startY > 0) || (s.firstOnPage >= 0 && s.firstOnPage < k);
  const moveRun = (k: number): void => {
    for (let m = k; m < n; m++) placed[m] = 'unspecified';
    if (k <= first) s.side = UNSPEC;
    newPage();
  };
  const layAgain = (k: number): void => {
    for (let m = k; m < n; m++) placed[m] = 'unspecified';
    s = { ...before[k]! };
  };
  // The height of the fragments from `from` through `to`, stacked from 0 with the space between them.
  const stackHeight = (from: number, to: number): number => {
    let y = 0;
    let height = 0;
    for (let m = from; m <= to; m++) {
      const g = content[m]!;
      height = y + g.height;
      y = height + (g.spaceAfter ?? 0);
    }
    return height;
  };
  // Rule 9: the header rows of the table that body row `j` belongs to, as the indices from and to
  // (inclusive), or undefined when it is no body row or its table has none.
  const headerOf = (j: number): [number, number] | undefined => {
    if (content[j]!.bodyRow !== true) return undefined;
    let b = j;
    while (b > 0 && content[b - 1]!.bodyRow === true) b--;
    let h = b;
    while (h > 0 && content[h - 1]!.headerRow === true) h--;
    return h < b ? [h, b - 1] : undefined;
  };
  const giveUp = (k: number, why: string): void => {
    open.push(why);
    for (let m = k; m < n; m++) placed[m] = 'unspecified';
    if (k <= first) s.side = UNSPEC;
    stopped = true;
  };

  let i = 0;
  let guard = 0;
  while (i < n) {
    if (++guard > 1_000_000) throw new Error('the model did not end');
    before[i] = { ...s };
    const f = content[i]!;
    if (f.discardable === true) {
      if (s.pageStart || dropInRun.has(i)) {
        placed[i] = 'dropped';
        i++;
        continue;
      }
      if (s.y + s.prevSpace + f.height <= bodyHeight) {
        put(i, s.y + s.prevSpace);
        i++;
        continue;
      }
      // Rule 4a: taller than the body, after a fragment kept with the next on this page: dropped in place.
      const kq = prevNonSpacer(i);
      if (f.height > bodyHeight && kq >= 0 && keeps(content[kq]!) && onThisPage(kq)) {
        const k = runStart(i);
        if (runSpacers(k, i).length > 0) {
          giveUp(k, OPEN_TALL_SPACER);
          break;
        }
        dropInRun.add(i);
        placed[i] = 'dropped';
        i++;
        continue;
      }
      // It does not fit where it stands. Inside a kept run (a fragment before it kept with the next, and
      // a fragment after it that is not a spacer), the run moves or the spacer is dropped in place.
      const q = prevNonSpacer(i);
      const inRun =
        q >= 0 && keeps(content[q]!) && onThisPage(q) && content.slice(i + 1).some((g) => !isSpacer(g));
      if (inRun) {
        const k = runStart(i);
        if (movable(k)) {
          moveRun(k);
          i = k;
          continue;
        }
        if (runSpacers(k, i).length > 0) {
          giveUp(k, OPEN_RUN_SPACERS);
          break;
        }
        dropInRun.add(i);
        placed[i] = 'dropped';
        i++;
        continue;
      }
      placed[i] = 'dropped';
      newPage();
      i++;
      continue;
    }
    // Rule 9: a body row at the top of a page after its header rows' page stands below them, drawn again.
    let repeated = false;
    if (s.pageStart) {
      const header = headerOf(i);
      const h = header === undefined ? undefined : placed[header[0]];
      if (header !== undefined && typeof h === 'object' && typeof h.page === 'number' && h.page < s.page) {
        s.y = stackHeight(header[0], header[1]);
        s.prevSpace = content[header[1]]!.spaceAfter ?? 0;
        s.pageStart = false;
        repeated = true;
      }
    }
    const at = s.pageStart ? s.y : s.y + s.prevSpace;
    const isFirst = i === first;
    const sideFits = at + sideHeight <= bodyHeight;
    const fits = at + f.height <= bodyHeight && (!isFirst || sideFits);
    if (fits) {
      if (isFirst) s.side = { page: s.page, y: at };
      put(i, at);
      i++;
      continue;
    }
    if (f.splittable === true && !isSpacer(f) && (!isFirst || sideFits) && f.minFirstPiece !== undefined) {
      // Rules 7 and 8: where the row starts is decided by its first piece, whether it is kept with what stands
      // before it or not.
      if (at + f.minFirstPiece <= bodyHeight) {
        // 7a, 7b: cut here, where the row stands, below what it is kept with if anything; for the first fragment
        // the side fits, so the block starts here.
        if (isFirst) s.side = { page: s.page, y: at };
        placed[i] = { page: s.page, y: at };
        open.push(isFirst ? OPEN_CUT_FIRST : OPEN_CUT_START);
        stopped = true;
        break;
      }
      // 7c, 8: the row does not start here; it moves with its run (and the block) below.
    } else if (f.splittable === true && !isSpacer(f) && (!isFirst || sideFits)) {
      const k = runStart(i);
      if (k < i && movable(k)) {
        // 7a without a known first piece: kept with what stands before it (header rows, a heading, a keep with
        // the next), something stands before them on the page, and the row is taken to allow no cut here: they
        // move to the next page.
        moveRun(k);
        i = k;
        continue;
      }
      // The row is cut here (7a where nothing can move, 7b). For the first fragment the side fits, so the
      // block starts on this page with the row's first piece at `at`; where the cuts fall (and whether a
      // piece of any other row fits here) is not given by this input.
      if (isFirst) {
        s.side = { page: s.page, y: at };
        placed[i] = { page: s.page, y: at };
        open.push(OPEN_CUT_FIRST);
      } else {
        open.push(OPEN_CUT);
      }
      stopped = true;
      break;
    }
    const k = runStart(i);
    if (movable(k)) {
      moveRun(k);
      i = k;
      continue;
    }
    const spacers = runSpacers(k, i);
    if (spacers.length === 1) {
      dropInRun.add(spacers[0]!);
      layAgain(k);
      i = k;
      continue;
    }
    if (spacers.length > 1) {
      giveUp(k, OPEN_RUN_SPACERS);
      break;
    }
    if (k === i) {
      if (repeated && f.splittable !== true && f.height <= bodyHeight) {
        giveUp(i, OPEN_BELOW_HEADER);
        break;
      }
      // Nothing to move: the fragment alone is too tall for a page (the side fits on any page), or a
      // row's first piece fits on no page (below the header rows drawn again, where there are some).
      return {
        form: 'impossible',
        reason:
          f.splittable === true ? 'a row whose first piece fits on no page' : 'a fragment taller than the page body',
        index: i,
      };
    }
    giveUp(k, OPEN_KEEP);
    break;
  }

  // The last fragment that is not a spacer kept with what follows the block (outside the model), unless a
  // spacer after it was dropped in place by rule 4a.
  const last = content.findLastIndex((f) => !isSpacer(f));
  if (!stopped && last >= 0 && content[last]!.keepWithNext === true) {
    let rule4a = false;
    for (let m = last + 1; m < n; m++) if (dropInRun.has(m)) rule4a = true;
    if (!rule4a) {
      const p = placed[last]!;
      const page = typeof p === 'object' ? p.page : s.page;
      let k = last;
      for (;;) {
        const q = prevNonSpacer(k);
        const pq = q < 0 ? undefined : placed[q];
        if (q < 0 || !keeps(content[q]!) || typeof pq !== 'object' || pq.page !== page) break;
        k = q;
      }
      giveUp(k, OPEN_LAST_KEEP);
    }
  }

  let after: At = UNSPEC;
  const side = s.side;
  if (!stopped && typeof side.page === 'number' && typeof side.y === 'number') {
    const sideBottom = side.y + sideHeight;
    after = s.page > side.page ? { page: s.page, y: s.y } : { page: s.page, y: Math.max(s.y, sideBottom) };
  }
  return { form: 'flow', side, content: placed, after, open };
}
