// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { FontBook } from '../fonts.ts';
import { pathBounds } from '../path.ts';
import type { Block, Column, TableRules } from '../tree.ts';
import { avoidBreak, layoutBlock, naturalWidth, onOnePage, stack } from './blocks.ts';
import type { Fragment, LayoutContext, TagParent } from './blocks.ts';
import { asLayoutArtifact, countItems, translate } from './items.ts';
import type { Item, Shape } from './items.ts';
import { spaceAfterOf } from './style.ts';

type TableBlock = Extract<Block, { type: 'table' }>;
type GridBlock = Extract<Block, { type: 'grid' }>;

/** Rounding slack when comparing lengths. */
const EPSILON = 1e-6;
/** Padding inside table cells when a table sets no `inset`. */
const DEFAULT_INSET = 2;
const RULE = { thickness: 0.3, color: '#000000' };

/** Where the columns of a table or grid go, relative to its left edge. */
interface Geometry {
  columns: Column[];
  /** Left edge of each column. */
  x: number[];
  /** Width each cell's content is laid out in: the column width less the inset on both sides. */
  inner: number[];
  /** From the left edge of the first column to the right edge of the last. */
  total: number;
  inset: number;
}

/**
 * The lines of one row of a table with `rules` in the object form, relative to the row: one inside its
 * bottom edge, with `vertical` one between each two columns (in the middle of the gutter), with `frame` one
 * inside each side of the table and, when `top` is set, one inside the top edge. All lie within the width
 * of the table and the height of the row.
 */
function ruleCount(rules: TableRules, columns: number, top: boolean): number {
  return 1 + (rules.vertical ? Math.max(0, columns - 1) : 0) + (rules.frame ? 2 : 0) + (rules.frame && top ? 1 : 0);
}

function ruleLines(rules: TableRules, geometry: Geometry, gutter: number, height: number, top: boolean): Item[] {
  const { width, color } = rules;
  const half = width / 2;
  const line = (x1: number, y1: number, x2: number, y2: number): Item => ({
    kind: 'line', x1, y1, x2, y2, thickness: width, color, artifact: 'layout',
  });
  const lines: Item[] = [];
  if (rules.frame && top) lines.push(line(0, half, geometry.total, half));
  lines.push(line(0, height - half, geometry.total, height - half));
  if (rules.vertical) {
    for (let c = 1; c < geometry.x.length; c += 1) {
      const x = geometry.x[c]! - gutter / 2;
      lines.push(line(x, 0, x, height));
    }
  }
  if (rules.frame) {
    lines.push(line(half, 0, half, height));
    lines.push(line(geometry.total - half, 0, geometry.total - half, height));
  }
  return lines;
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);

/**
 * Column widths within `width`: fixed columns take their width, `auto` columns the natural width of their
 * widest cell plus the inset on both sides (all shrunk by one factor when they do not fit next to the fixed
 * columns), and `fr` columns share what is left in proportion. Without an `fr` column the table is only as
 * wide as its columns. Never wider than `width`.
 */
function columnGeometry(
  columns: Column[],
  rows: Block[][],
  rowPaths: string[],
  width: number,
  inset: number,
  gutter: number,
  ctx: LayoutContext,
): Geometry {
  const impossible = (message: string): RenderError => new RenderError('LAYOUT_IMPOSSIBLE', message, { path: ctx.path });
  const widestCell = (c: number): number =>
    Math.max(0, ...rows.map((row, r) => (row[c] ? naturalWidth(row[c], { ...ctx, path: `${rowPaths[r]}[${c}]` }, true) : 0)));

  const gutters = gutter * Math.max(0, columns.length - 1);
  const fixed = sum(columns.map((col) => ('width' in col ? col.width : 0)));
  if (fixed + gutters > width + EPSILON) {
    throw impossible('the fixed columns and gutters are wider than the space available');
  }
  const room = width - fixed - gutters;
  const natural = columns.map((col, c) => ('auto' in col ? widestCell(c) : 0));
  const autoTotal = sum(columns.map((col, c) => ('auto' in col ? natural[c]! + 2 * inset : 0)));
  const shrink = autoTotal > room + EPSILON ? room / autoTotal : 1;
  const rest = Math.max(0, room - autoTotal * shrink);
  const frTotal = sum(columns.map((col) => ('fr' in col ? col.fr : 0)));

  const x: number[] = [];
  const inner: number[] = [];
  let left = 0;
  columns.forEach((col, c) => {
    let w: number;
    if ('width' in col) w = col.width;
    else if ('fr' in col) w = (rest * col.fr) / frTotal;
    else w = (natural[c]! + 2 * inset) * shrink;
    if (w <= 2 * inset + EPSILON && rows.some((row) => row[c] && naturalWidth(row[c], ctx) > 0)) {
      throw impossible(`column ${c + 1} has no room for its content`);
    }
    x.push(left);
    // An unshrunk auto column holds its widest cell exactly, without rounding in between.
    inner.push('auto' in col && shrink === 1 ? natural[c]! : Math.max(0, w - 2 * inset));
    left += w + gutter;
  });
  const total = columns.length > 0 ? left - gutter : 0;
  return { columns, x, inner, total, inset };
}

/** The right edge of what an item draws. */
function rightEdge(item: Item | Shape, book: FontBook): number {
  switch (item.kind) {
    case 'text':
      return item.x + book.measure(item.face, item.text, item.size, item.features);
    case 'rect':
    case 'png':
      return item.x + item.width;
    case 'line':
      return Math.max(item.x1, item.x2);
    case 'path': {
      // What is drawn lies inside the path widened by half its stroke, and inside every clip path.
      const right = (d: string): number => pathBounds(d, item.transform)?.maxX ?? -Infinity;
      const [a = 1, b = 0, c = 0, d = 1] = item.transform;
      const half = item.stroke ? (item.stroke.width * Math.max(Math.hypot(a, b), Math.hypot(c, d))) / 2 : 0;
      return Math.min(right(item.d) + half, ...(item.clip ?? []).map((clip) => right(clip.d)));
    }
    case 'group':
      return item.items.reduce((edge, shape) => Math.max(edge, rightEdge(shape, book)), -Infinity);
  }
}

/** A cell's block laid out in `inner` width, its fragments stacked: items relative to the content box. */
function layoutCell(block: Block, inner: number, ctx: LayoutContext): { items: Item[]; height: number } {
  // A cell is never split: breaks and keeps inside it do not apply.
  const { items, height } = stack(layoutBlock(block, inner, ctx));
  for (const item of items) {
    // A glyph wider than a narrow column would be drawn across its edge.
    if (rightEdge(item, ctx.book) > inner + EPSILON) {
      throw new RenderError('LAYOUT_IMPOSSIBLE', 'the content of a cell is wider than its column', { path: ctx.path });
    }
  }
  return { items, height };
}

/**
 * One row: each cell laid out in its column, top-aligned below the inset, with the column's `align` as the
 * default for its text. `parentOf` gives the structure element each cell's content goes under, in order.
 */
function layoutRow(
  cells: Block[],
  geometry: Geometry,
  ctx: LayoutContext,
  path: string,
  parentOf: () => TagParent,
): { items: Item[]; height: number } {
  const { columns, x, inner, inset } = geometry;
  const items: Item[] = [];
  let height = 0;
  cells.forEach((block, c) => {
    const align = columns[c]!.align;
    const cell = layoutCell(block, inner[c]!, {
      ...ctx,
      path: `${path}[${c}]`,
      style: align !== undefined ? { ...ctx.style, align } : ctx.style,
      parent: parentOf(),
    });
    for (const item of cell.items) items.push(translate(item, x[c]! + inset, inset));
    height = Math.max(height, cell.height);
  });
  return { items, height: height + 2 * inset };
}

/**
 * One unbreakable fragment per header row and per body row, tagged `Table` > `TR` > `TH` or `TD`. The
 * header rows stay together and with the first body row, and are drawn again as artifacts above the rows
 * on each page the table continues on.
 */
export function layoutTable(block: TableBlock, width: number, ctx: LayoutContext): Fragment[] {
  const header = block.header ?? [];
  if (header.length === 0 && block.rows.length === 0) return [];
  const inset = block.inset ?? DEFAULT_INSET;
  const rowPaths = [...header.map((_, r) => `${ctx.path}.header[${r}]`), ...block.rows.map((_, r) => `${ctx.path}.rows[${r}]`)];
  const gutter = block.gutter ?? 0;
  const geometry = columnGeometry(block.columns, [...header, ...block.rows], rowPaths, width, inset, gutter, ctx);
  // `true` is a 0.3 pt black line under the rows; the object form sets the lines itself.
  const lined = typeof block.rules === 'object' ? block.rules : undefined;
  const table = ctx.artifact ? undefined : ctx.newTag('Table', ctx.parent.id());

  const layRow = (cells: Block[], cellType: 'TH' | 'TD', path: string, rule: boolean, top: boolean): Fragment => {
    ctx.checkpoint();
    const row = table === undefined ? undefined : ctx.newTag('TR', table);
    // Every cell gets its element, an empty one too, so the table keeps its shape.
    const parentOf = (): TagParent => {
      if (row === undefined) return ctx.parent;
      const id = ctx.newTag(cellType, row);
      return { lang: ctx.parent.lang, id: () => id };
    };
    const { items, height } = layoutRow(cells, geometry, onOnePage(ctx, path), path, parentOf);
    if (rule) {
      ctx.charge(1);
      const y = height - RULE.thickness / 2;
      items.push({ kind: 'line', x1: 0, y1: y, x2: geometry.total, y2: y, ...RULE, artifact: 'layout' });
    }
    if (lined) {
      ctx.charge(ruleCount(lined, geometry.x.length, top));
      items.push(...ruleLines(lined, geometry, gutter, height, top));
    }
    return { height, items, breakBefore: 'allowed', spaceAfter: 0, path };
  };

  const rules = block.rules === true;
  const heads = header.map((cells, r) => layRow(cells, 'TH', `${ctx.path}.header[${r}]`, rules && r === header.length - 1, r === 0));
  const rows = block.rows.map((cells, r) => layRow(cells, 'TD', `${ctx.path}.rows[${r}]`, rules, r === 0 && header.length === 0));

  heads.slice(1).forEach(avoidBreak);
  // The header rows are kept with each other and with the first row: when that fails, the table is named.
  for (const head of heads) head.keepPath = ctx.path;
  if (heads.length > 0 && rows.length > 0) {
    avoidBreak(rows[0]!);
    ctx.charge(heads.reduce((n, head) => n + countItems(head.items), 0));
    const repeat = heads.map((head): Fragment => ({ ...head, items: head.items.map(asLayoutArtifact), path: ctx.path }));
    for (const row of rows) row.repeat = repeat;
  }
  // A framed table without a header gets its top line again on each page it continues on.
  if (lined?.frame && heads.length === 0 && rows.length > 1) {
    const half = lined.width / 2;
    const top: Item = { kind: 'line', x1: 0, y1: half, x2: geometry.total, y2: half, thickness: lined.width, color: lined.color, artifact: 'layout' };
    const repeat: Fragment[] = [{ height: 0, items: [top], breakBefore: 'allowed', spaceAfter: 0, path: ctx.path }];
    for (const row of rows) row.repeat = repeat;
  }
  // The last `keepLastRows` rows go on one page together.
  const keep = Math.min(Math.floor(block.keepLastRows ?? 0), rows.length);
  if (keep > 1) rows.slice(rows.length - keep + 1).forEach(avoidBreak);

  const fragments = [...heads, ...rows];
  fragments[fragments.length - 1]!.spaceAfter = spaceAfterOf(ctx.style);
  return fragments;
}

/** One unbreakable fragment with the cells row by row; their content is tagged under the current parent. */
export function layoutGrid(block: GridBlock, width: number, ctx: LayoutContext): Fragment[] {
  if (block.cells.length === 0) return [];
  const rowPaths = block.cells.map((_, r) => `${ctx.path}.cells[${r}]`);
  const geometry = columnGeometry(block.columns, block.cells, rowPaths, width, 0, block.gutter ?? 0, ctx);
  // The grid is one fragment: the whole of it must fit on a page.
  const inner = onOnePage(ctx, ctx.path);
  const items: Item[] = [];
  let y = 0;
  block.cells.forEach((cells, r) => {
    ctx.checkpoint();
    const row = layoutRow(cells, geometry, inner, `${ctx.path}.cells[${r}]`, () => ctx.parent);
    for (const item of row.items) items.push(translate(item, 0, y));
    y += row.height;
  });
  return [{ height: y, items, breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

/** A grid's natural width: fixed columns at their width, the others at their widest cell, plus gutters. */
export function gridNaturalWidth(block: GridBlock, ctx: LayoutContext, forColumn = false): number {
  const { columns, cells } = block;
  const widths = columns.map((col, c) =>
    'width' in col
      ? col.width
      : Math.max(0, ...cells.map((row, r) => (row[c] ? naturalWidth(row[c], { ...ctx, path: `${ctx.path}.cells[${r}][${c}]` }, forColumn) : 0))),
  );
  return sum(widths) + (block.gutter ?? 0) * Math.max(0, columns.length - 1);
}
