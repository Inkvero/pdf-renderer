// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The model of where `beside` places its parts, checked on cases worked out by hand. These tests do not
// call the library. Every case uses a page body of 132 pt (eleven lines of 12 pt) and writes out its sums.

import { describe, expect, it } from 'vitest';
import { besideModel } from './support/beside-model.ts';
import type { Fragment } from './support/beside-model.ts';

const BODY = 132;
const line = (n: number, more: Partial<Fragment> = {}): Fragment => ({
  height: 12 * n,
  ...more,
});
const spacer = (height: number): Fragment => ({ height, discardable: true });
const kept = (height: number): Fragment => ({ height, keptSpacer: true });

describe('beside model: a spacer never separates the side from the content', () => {
  it('a leading spacer after eight lines: it stays where it stands, side and content move together', () => {
    // Eight lines before the block: startY = 8 * 12 = 96, 132 - 96 = 36 left.
    // Content [spacer(30), a 3-line cell], side 1 line. Measured from the cell: 36 > 12: flow.
    // The spacer stands before the block as before any block: 96 + 30 = 126 <= 132, it stays at 96 on
    // page 0. The cell (the first fragment) does not fit: 126 + max(36, 12) = 162 > 132, so the cell and
    // the side go to page 1 together: cell 0..36, side beside it at 0. After: max(36, 0 + 12) = 36 on
    // page 1. Neither the side nor the cell stays on page 0.
    const model = besideModel({
      content: [spacer(30), line(3)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 96,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: [
        { page: 0, y: 96 },
        { page: 1, y: 0 },
      ],
      after: { page: 1, y: 36 },
      open: [],
    });
  });

  it('an inner spacer(300) beside a 3-line side: flow, never refused, the spacer gives way', () => {
    // Content [1 line, spacer(300), 1 line], side 36, block at the page top.
    // Measured: 12 + 300 + 12 = 324 > 36: flow (not one piece, which would be taller than the body).
    // First line at 0 (fit: max(12, 36) = 36 <= 132), ends at 12. The spacer: 12 + 300 = 312 > 132, so it
    // goes to page 1 and is dropped there. The second line at page 1, 0..12. Side: page 0, 0..36.
    // After: the content ends on a later page than the side: page 1, y 12.
    const model = besideModel({
      content: [line(1), spacer(300), line(1)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 0 },
      content: [{ page: 0, y: 0 }, 'dropped', { page: 1, y: 0 }],
      after: { page: 1, y: 12 },
      open: [],
    });
  });

  it('an inner spacer(60) beside a 3-line side: the spacer counts, so the content is taller and flows', () => {
    // Measured: 12 + 60 + 12 = 84 > 36: flow. First line 0..12, spacer 12..72, second line 72..84.
    // Side 0..36. After: max(84, 36) = 84 on page 0, not the side's bottom.
    const model = besideModel({
      content: [line(1), spacer(60), line(1)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 0 },
      content: [
        { page: 0, y: 0 },
        { page: 0, y: 12 },
        { page: 0, y: 72 },
      ],
      after: { page: 0, y: 84 },
      open: [],
    });
  });

  it('mirrored: the block at a page top (a spacer before it was dropped there), its own leading spacer dropped too', () => {
    // startY = 0. Content [spacer(30), a 3-line cell], side 1 line. Measured 36 > 12: flow.
    // The spacer would be the first thing on the page: dropped. The cell at 0..36, side at 0..12.
    // After: max(36, 12) = 36.
    const model = besideModel({
      content: [spacer(30), line(3)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 0 },
      content: ['dropped', { page: 0, y: 0 }],
      after: { page: 0, y: 36 },
      open: [],
    });
  });

  it('mirrored: a spacer between the side-carrying fragment and the next leaves the side with the first', () => {
    // startY 96, 36 left. Content [2 lines, spacer(24), 1 line], side 36. Measured 24 + 24 + 12 = 60 > 36:
    // flow. The first fragment fits with the side: 96 + max(24, 36) = 132 <= 132 (exactly). It ends at 120.
    // The spacer: 120 + 24 = 144 > 132: to page 1, dropped. The last line at page 1, 0..12.
    // Side on page 0 at 96 (bottom 132). After: page 1, y 12.
    const model = besideModel({
      content: [line(2), spacer(24), line(1)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 96,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 96 },
      content: [{ page: 0, y: 96 }, 'dropped', { page: 1, y: 0 }],
      after: { page: 1, y: 12 },
      open: [],
    });
  });

  it('a leading spacer that stays mid-page stands above both: the side starts beside the first fragment', () => {
    // startY 48. Content [spacer(30), a 3-line cell], side 12. Measured from the cell: 36 > 12: flow.
    // Spacer 48..78 (48 + 30 = 78 <= 132). Cell at 78: 78 + max(36, 12) = 114 <= 132, at 78..114.
    // The side's top is the cell's top: 78 (not the block's 48). After: max(114, 78 + 12 = 90) = 114.
    const model = besideModel({
      content: [spacer(30), line(3)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 48,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 78 },
      content: [
        { page: 0, y: 48 },
        { page: 0, y: 78 },
      ],
      after: { page: 0, y: 114 },
      open: [],
    });
  });
});

describe('beside model: a leading kept spacer stands before the block', () => {
  it('mid-page: it takes its room above both, the side starts beside the first fragment', () => {
    // startY 24. Content [kept spacer(30), a 3-line cell], side 12. Measured from the cell: 36 > 12: flow.
    // Kept spacer 24..54. Cell at 54: 54 + max(36, 12) = 90 <= 132, at 54..90. Side at 54.
    // After: max(90, 54 + 12 = 66) = 90.
    const model = besideModel({
      content: [kept(30), line(3)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 24,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 54 },
      content: [
        { page: 0, y: 24 },
        { page: 0, y: 54 },
      ],
      after: { page: 0, y: 90 },
      open: [],
    });
  });

  it('at a page top it is not dropped, and the side still starts below it', () => {
    // startY 0. Content [kept spacer(30), a 3-line cell], side 12. Flow (36 > 12).
    // Kept spacer 0..30 (never dropped). Cell 30..66 (30 + 36 = 66 <= 132), side at 30.
    // After: max(66, 42) = 66.
    const model = besideModel({
      content: [kept(30), line(3)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 30 },
      content: [
        { page: 0, y: 0 },
        { page: 0, y: 30 },
      ],
      after: { page: 0, y: 66 },
      open: [],
    });
  });

  it('it fits but the block does not: it stays, side and first fragment move to the next page together', () => {
    // startY 0. Content [kept spacer(100), a 3-line cell], side 60. Measured from the cell: 36 <= 60 would
    // be one piece, so add a second cell: [kept(100), 3 lines, 3 lines], measured 36 + 36 = 72 > 60: flow.
    // Kept spacer 0..100. First cell at 100: 100 + max(36, 60) = 160 > 132: the cell and the side go to
    // page 1 (the spacer stands before them on page 0). Page 1: cell 0..36, side 0..60, cell 36..72.
    // After: max(72, 60) = 72 on page 1.
    const model = besideModel({
      content: [kept(100), line(3), line(3)],
      sideHeight: 60,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: [
        { page: 0, y: 0 },
        { page: 1, y: 0 },
        { page: 1, y: 36 },
      ],
      after: { page: 1, y: 72 },
      open: [],
    });
  });

  it('a keep passes over a kept spacer, which moves with the run', () => {
    // startY 72. Content [a heading line kept with next, kept spacer(24), a 5-line block], side 12.
    // Measured 12 + 24 + 60 = 96 > 12: flow. Heading 72..84 (side 72 + 12 = 84 <= 132), spacer 84..108,
    // block 108 + 60 = 168 > 132. The run (heading, spacer, block) moves: page 1, heading 0..12, spacer
    // 12..36, block 36..96, side 0. After: max(96, 12) = 96.
    const model = besideModel({
      content: [line(1, { keepWithNext: true }), kept(24), line(5)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 72,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: [
        { page: 1, y: 0 },
        { page: 1, y: 12 },
        { page: 1, y: 36 },
      ],
      after: { page: 1, y: 96 },
      open: [],
    });
  });
});

describe('beside model: one piece holds what follows its first fragment', () => {
  it('a trailing ordinary spacer counts at full height, so the content is taller and flows', () => {
    // Content [1 line, spacer(40)], side 48. Measured 12 + 40 = 52 > 48: flow (without the spacer it would
    // be 12 <= 48, one piece ending at 48). startY 0: line 0..12, spacer 12..52, side 0..48.
    // After: max(52, 48) = 52.
    const model = besideModel({
      content: [line(1), spacer(40)],
      sideHeight: 48,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 0 },
      content: [
        { page: 0, y: 0 },
        { page: 0, y: 12 },
      ],
      after: { page: 0, y: 52 },
      open: [],
    });
  });

  it('an inner kept spacer counts: one piece when the sum is no taller than the side', () => {
    // Content [1 line, kept spacer(30), 1 line], side 60. Measured 12 + 30 + 12 = 54 <= 60: one piece,
    // 60 high. startY 0: lines at 0 and 42, spacer at 12. After 60.
    const model = besideModel({
      content: [line(1), kept(30), line(1)],
      sideHeight: 60,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'onePiece',
      side: { page: 0, y: 0 },
      content: [
        { page: 0, y: 0 },
        { page: 0, y: 12 },
        { page: 0, y: 42 },
      ],
      after: { page: 0, y: 60 },
      open: [],
    });
  });

  it('a leading spacer is not in the piece: mid-page it stands above, and the piece starts below it', () => {
    // startY 60. Content [spacer(40), 1 line], side 24. Measured from the line: 12 <= 24: one piece, 24 high.
    // Spacer 60..100. Piece at 100: 100 + 24 = 124 <= 132. Line at 100, side at 100. After 124.
    const model = besideModel({
      content: [spacer(40), line(1)],
      sideHeight: 24,
      bodyHeight: BODY,
      startY: 60,
    });
    expect(model).toEqual({
      form: 'onePiece',
      side: { page: 0, y: 100 },
      content: [
        { page: 0, y: 60 },
        { page: 0, y: 100 },
      ],
      after: { page: 0, y: 124 },
      open: [],
    });
  });

  it('a leading spacer at a page top is dropped and the piece starts at the top', () => {
    // startY 0. Content [spacer(40), 1 line], side 24: one piece (12 <= 24). The spacer is the first thing
    // on the page: dropped. Piece 0..24. After 24.
    const model = besideModel({
      content: [spacer(40), line(1)],
      sideHeight: 24,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'onePiece',
      side: { page: 0, y: 0 },
      content: ['dropped', { page: 0, y: 0 }],
      after: { page: 0, y: 24 },
      open: [],
    });
  });

  it('a leading spacer fits but the piece does not: the spacer stays, the piece moves', () => {
    // startY 72. Content [spacer(24), 1 line], side 48: one piece (12 <= 48). Spacer 72..96. Piece at 96:
    // 96 + 48 = 144 > 132: page 1 at 0. After: page 1, 48.
    const model = besideModel({
      content: [spacer(24), line(1)],
      sideHeight: 48,
      bodyHeight: BODY,
      startY: 72,
    });
    expect(model).toEqual({
      form: 'onePiece',
      side: { page: 1, y: 0 },
      content: [
        { page: 0, y: 72 },
        { page: 1, y: 0 },
      ],
      after: { page: 1, y: 48 },
      open: [],
    });
  });
});

describe('beside model: the floor below the side', () => {
  it('a spacer taller than the body tied by a keep is dropped in place: what follows starts below the side', () => {
    // startY 0. Content [a heading line kept with next, spacer(200), 1 line], side 60.
    // Measured 12 + 200 + 12 = 224 > 60: flow. Heading 0..12, side 0..60 (fits: 0 + 60 <= 132).
    // The spacer: 12 + 200 = 212 > 132, and it stands in the heading's run. The run starts the page, so it
    // cannot move: the spacer is dropped in place. The line at 12..24, kept with the heading.
    // The content ends at 24, above the side's bottom at 60: what follows starts at max(24, 60) = 60.
    const model = besideModel({
      content: [line(1, { keepWithNext: true }), spacer(200), line(1)],
      sideHeight: 60,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 0 },
      content: [{ page: 0, y: 0 }, 'dropped', { page: 0, y: 12 }],
      after: { page: 0, y: 60 },
      open: [],
    });
  });

  it('the spacer fits, the kept run does not: the spacer is dropped and the run laid out again; floor at the side', () => {
    // startY 0. Content [heading kept with next, spacer(115), 1 line], side 60. Measured 12 + 115 + 12 =
    // 139 > 60: flow. Heading 0..12, spacer 12..127 (fits), line 127 + 12 = 139 > 132. The run (heading,
    // spacer, line) starts the page: the spacer is dropped, and again: heading 0..12, line 12..24.
    // After: max(24, 60) = 60.
    const model = besideModel({
      content: [line(1, { keepWithNext: true }), spacer(115), line(1)],
      sideHeight: 60,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 0 },
      content: [{ page: 0, y: 0 }, 'dropped', { page: 0, y: 12 }],
      after: { page: 0, y: 60 },
      open: [],
    });
  });

  it('mid-page the run first moves with the side, then the spacer is dropped on the next page', () => {
    // startY 48. Content [heading kept with next, spacer(200), 1 line], side 60. Flow (224 > 60).
    // Heading at 48 (48 + 60 = 108 <= 132). Spacer 60 + 200 > 132, in the heading's run, and the block
    // stands below other content: the run moves to page 1 with the side. Page 1: heading 0..12, side 0..60,
    // spacer 12 + 200 > 132, the run starts the page: dropped in place. Line 12..24.
    // After: page 1, max(24, 60) = 60.
    const model = besideModel({
      content: [line(1, { keepWithNext: true }), spacer(200), line(1)],
      sideHeight: 60,
      bodyHeight: BODY,
      startY: 48,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: [{ page: 1, y: 0 }, 'dropped', { page: 1, y: 12 }],
      after: { page: 1, y: 60 },
      open: [],
    });
  });

  it('a content that ends on a later page is not held by the side', () => {
    // startY 96. Content [2 lines, 3 lines], side 36. Measured 24 + 36 = 60 > 36: flow. First at 96:
    // 96 + max(24, 36) = 132 <= 132, at 96..120, side 96..132. Second: 120 + 36 = 156 > 132: page 1, 0..36.
    // After: page 1, 36 (the side stands only on page 0).
    const model = besideModel({
      content: [line(2), line(3)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 96,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 96 },
      content: [
        { page: 0, y: 96 },
        { page: 1, y: 0 },
      ],
      after: { page: 1, y: 36 },
      open: [],
    });
  });
});

describe('beside model: open cases', () => {
  it('a kept run too tall even from a page top', () => {
    // startY 0. Content [heading kept with next, an 11-line block], side 12. Measured 12 + 132 = 144 > 12:
    // flow. Heading 0..12; block 12 + 132 = 144 > 132; the run starts the page and holds no spacer:
    // how the keep is given up is outside the rules. Everything is open.
    const model = besideModel({
      content: [line(1, { keepWithNext: true }), line(11)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 'unspecified', y: 'unspecified' },
      content: ['unspecified', 'unspecified'],
      after: { page: 'unspecified', y: 'unspecified' },
      open: ['a run kept together does not fit from the top of a page'],
    });
  });

  it('a run that cannot move with two ordinary spacers', () => {
    // startY 0. Content [heading kept, spacer(50), heading kept, spacer(50), a 3-line block], side 12.
    // Heading 0..12, spacer 12..62, heading 62..74, spacer 74..124, block 124 + 36 = 160 > 132. The run
    // (all five) starts the page and holds two ordinary spacers: dropping both gives the block at 24,
    // dropping only the second gives it at 74. The rules do not say which: open.
    const model = besideModel({
      content: [line(1, { keepWithNext: true }), spacer(50), line(1, { keepWithNext: true }), spacer(50), line(3)],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model.form).toBe('flow');
    if (model.form === 'impossible') return;
    expect(model.side).toEqual({ page: 'unspecified', y: 'unspecified' });
    expect(model.after).toEqual({ page: 'unspecified', y: 'unspecified' });
    expect(model.open).toEqual(['a run that cannot move holds more than one ordinary spacer']);
  });
});

describe('beside model: one piece', () => {
  it('content no taller than the side, inner spacer counted', () => {
    // startY 24. Content [1 line, spacer(12), 1 line], side 48. Measured 12 + 12 + 12 = 36 <= 48: one
    // piece, 48 high. 24 + 48 = 72 <= 132: on page 0. Lines at 24 and 48, spacer at 36. After: 24 + 48 = 72.
    const model = besideModel({
      content: [line(1), spacer(12), line(1)],
      sideHeight: 48,
      bodyHeight: BODY,
      startY: 24,
    });
    expect(model).toEqual({
      form: 'onePiece',
      side: { page: 0, y: 24 },
      content: [
        { page: 0, y: 24 },
        { page: 0, y: 36 },
        { page: 0, y: 48 },
      ],
      after: { page: 0, y: 72 },
      open: [],
    });
  });

  it('content exactly as tall as the side is one piece', () => {
    // Content 3 lines with 6 pt between: 12 + 6 + 12 + 6 + 12 = 48; side 48: 48 <= 48, one piece.
    // startY 0: lines at 0, 18, 36. After 48.
    const model = besideModel({
      content: [line(1, { spaceAfter: 6 }), line(1, { spaceAfter: 6 }), line(1)],
      sideHeight: 48,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'onePiece',
      side: { page: 0, y: 0 },
      content: [
        { page: 0, y: 0 },
        { page: 0, y: 18 },
        { page: 0, y: 36 },
      ],
      after: { page: 0, y: 48 },
      open: [],
    });
  });

  it('one piece that does not fit in what is left moves whole to the next page', () => {
    // startY 100, 32 left. Content 1 line, side 36: one piece, 36 high; 100 + 36 = 136 > 132: page 1 at 0.
    // After: page 1, 36.
    const model = besideModel({
      content: [line(1)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 100,
    });
    expect(model).toEqual({
      form: 'onePiece',
      side: { page: 1, y: 0 },
      content: [{ page: 1, y: 0 }],
      after: { page: 1, y: 36 },
      open: [],
    });
  });
});

describe('beside model: flow', () => {
  it('content taller than the side on one page, with space after', () => {
    // Content [2 lines +6, 2 lines +6, 2 lines], side 36. Measured 24 + 6 + 24 + 6 + 24 = 84 > 36: flow.
    // startY 0: 0..24, 30..54, 60..84. After max(84, 36) = 84.
    const model = besideModel({
      content: [line(2, { spaceAfter: 6 }), line(2, { spaceAfter: 6 }), line(2)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 0 },
      content: [
        { page: 0, y: 0 },
        { page: 0, y: 30 },
        { page: 0, y: 60 },
      ],
      after: { page: 0, y: 84 },
      open: [],
    });
  });

  it('content over two pages: the side stays on the first, what follows comes after the content', () => {
    // startY 60. Content three 4-line blocks (48 each), side 36. Measured 144 > 36: flow.
    // First: 60 + max(48, 36) = 108 <= 132, at 60..108. Second: 108 + 48 = 156 > 132, no keep: page 1,
    // 0..48. Third: 48..96. Side page 0 at 60. After: page 1, 96.
    const model = besideModel({
      content: [line(4), line(4), line(4)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 60,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 0, y: 60 },
      content: [
        { page: 0, y: 60 },
        { page: 1, y: 0 },
        { page: 1, y: 48 },
      ],
      after: { page: 1, y: 96 },
      open: [],
    });
  });

  it('a first fragment kept with the next moves the whole block when the next does not fit', () => {
    // startY 72. Content [a heading line kept with next, a 5-line block], side 24. Measured 12 + 60 = 72 >
    // 24: flow. Heading 72 + max(12, 24) = 96 <= 132, ends 84; block 84 + 60 = 144 > 132: the run (heading
    // and block) moves: page 1, heading 0..12, block 12..72, side 0. After: max(72, 24) = 72.
    const model = besideModel({
      content: [line(1, { keepWithNext: true }), line(5)],
      sideHeight: 24,
      bodyHeight: BODY,
      startY: 72,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: [
        { page: 1, y: 0 },
        { page: 1, y: 12 },
      ],
      after: { page: 1, y: 72 },
      open: [],
    });
  });
});

describe('beside model: the block moved to the next page', () => {
  it('the first fragment fits but the side does not: the whole block moves', () => {
    // startY 108, 24 left. Content [1 line, 4 lines], side 36. Measured 12 + 48 = 60 > 36: flow.
    // The first line alone would fit (108 + 12 = 120), the side does not (108 + 36 = 144 > 132): page 1,
    // line 0..12, next 12..60, side 0..36. After: max(60, 36) = 60.
    const model = besideModel({
      content: [line(1), line(4)],
      sideHeight: 36,
      bodyHeight: BODY,
      startY: 108,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: [
        { page: 1, y: 0 },
        { page: 1, y: 12 },
      ],
      after: { page: 1, y: 60 },
      open: [],
    });
  });

  it('a splittable first row: cut on this page when the side fits (rest open)', () => {
    // startY 96, 36 left. Content one splittable row of 60, side 24. Flow (60 > 24). The row does not fit
    // whole (156 > 132); the side does (96 + 24 = 120 <= 132): side and the row's first piece at 96 on
    // page 0. Where the row is cut is not in the input: after is open.
    const model = besideModel({
      content: [line(5, { splittable: true })],
      sideHeight: 24,
      bodyHeight: BODY,
      startY: 96,
    });
    expect(model.form).toBe('flow');
    if (model.form === 'impossible') return;
    expect(model.side).toEqual({ page: 0, y: 96 });
    expect(model.content).toEqual([{ page: 0, y: 96 }]);
    expect(model.after).toEqual({ page: 'unspecified', y: 'unspecified' });
    expect(model.open).toHaveLength(1);
  });

  it('a splittable first row where the side does not fit: no piece stays, the block moves', () => {
    // startY 120, 12 left. Side 24: 120 + 24 = 144 > 132, so nothing of the block stays. Page 1: the row
    // whole at 0..60 (60 <= 132), side 0..24. After 60.
    const model = besideModel({
      content: [line(5, { splittable: true })],
      sideHeight: 24,
      bodyHeight: BODY,
      startY: 120,
    });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: [{ page: 1, y: 0 }],
      after: { page: 1, y: 60 },
      open: [],
    });
  });
});

describe('beside model: impossible', () => {
  it('a side taller than the body', () => {
    // 140 > 132.
    expect(
      besideModel({
        content: [line(1)],
        sideHeight: 140,
        bodyHeight: BODY,
        startY: 0,
      }).form,
    ).toBe('impossible');
  });

  it('a fragment taller than the body that cannot be cut', () => {
    // Content [1 line, a 140 pt block], side 12: flow; the block moves to page 1 and still does not fit.
    const model = besideModel({
      content: [line(1), { height: 140 }],
      sideHeight: 12,
      bodyHeight: BODY,
      startY: 0,
    });
    expect(model).toEqual({
      form: 'impossible',
      reason: 'a fragment taller than the page body',
      index: 1,
    });
  });
});
