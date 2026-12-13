// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The model of where `beside` places its parts, checked on cases worked out by hand. These tests do not
// call the library. Every case uses a page body of 132 pt (eleven lines of 12 pt) and writes out its sums.

import { describe, expect, it } from 'vitest';
import { besideModel } from './support/beside-model.ts';
import type { Fragment } from './support/beside-model.ts';

const BODY = 132;
const line = (n: number, more: Partial<Fragment> = {}): Fragment => ({ height: 12 * n, ...more });
const spacer = (height: number): Fragment => ({ height, discardable: true });

describe('beside model: a spacer never separates the side from the content', () => {
  it('a leading spacer after eight lines: side and content move together to the next page', () => {
    // Eight lines before the block: startY = 8 * 12 = 96, 132 - 96 = 36 left.
    // Content [spacer(30), a 3-line cell], side 1 line. Measured alone: the spacer dropped, 36 > 12: flow.
    // The spacer fits (96 + 30 = 126 <= 132), the cell does not (126 + 36 = 162 > 132). The cell is the
    // first fragment, so the run moves with its spacer: page 1, spacer dropped at the top, cell at 0..36,
    // side beside it at 0. After: max(36, 0 + 12) = 36 on page 1. Nothing of the block stays on page 0.
    const model = besideModel({ content: [spacer(30), line(3)], sideHeight: 12, bodyHeight: BODY, startY: 96 });
    expect(model).toEqual({
      form: 'flow',
      side: { page: 1, y: 0 },
      content: ['dropped', { page: 1, y: 0 }],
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
    const model = besideModel({ content: [spacer(30), line(3)], sideHeight: 12, bodyHeight: BODY, startY: 0 });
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

  it('a leading spacer that stays mid-page: the side y is open, the rest is given', () => {
    // startY 48. Content [spacer(30), a 3-line cell], side 12. Measured 36 > 12: flow.
    // Spacer 48..78 (fits), cell 78..114 (fits, and the side fits under either reading:
    // 48 + 12 = 60 and 78 + 12 = 90, both <= 132). Side y: 48 (block top) or 78 (beside the cell): open.
    // After: max(114, 60) = max(114, 90) = 114 under both.
    const model = besideModel({ content: [spacer(30), line(3)], sideHeight: 12, bodyHeight: BODY, startY: 48 });
    expect(model.form).toBe('flow');
    if (model.form === 'impossible') return;
    expect(model.side).toEqual({ page: 0, y: 'unspecified' });
    expect(model.content).toEqual([
      { page: 0, y: 48 },
      { page: 0, y: 78 },
    ]);
    expect(model.after).toEqual({ page: 0, y: 114 });
    expect(model.open).toHaveLength(1);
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
    const model = besideModel({ content: [line(1)], sideHeight: 36, bodyHeight: BODY, startY: 100 });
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
    const model = besideModel({ content: [line(1), line(4)], sideHeight: 36, bodyHeight: BODY, startY: 108 });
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
    expect(besideModel({ content: [line(1)], sideHeight: 140, bodyHeight: BODY, startY: 0 }).form).toBe('impossible');
  });

  it('a fragment taller than the body that cannot be cut', () => {
    // Content [1 line, a 140 pt block], side 12: flow; the block moves to page 1 and still does not fit.
    const model = besideModel({ content: [line(1), { height: 140 }], sideHeight: 12, bodyHeight: BODY, startY: 0 });
    expect(model).toEqual({ form: 'impossible', reason: 'a fragment taller than the page body', index: 1 });
  });
});
