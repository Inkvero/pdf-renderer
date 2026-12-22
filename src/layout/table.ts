// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { FontBook } from '../fonts.ts';
import { pathBounds } from '../path.ts';
import type { AutoShrink, Block, Column, Inset, TableRules } from '../tree.ts';
import { EPSILON } from '../units.ts';
import { avoidBreak, checkColumn, insetAxes, layoutBlock, naturalWidth, onOnePage, stack } from './blocks.ts';
import type { Fragment, LayoutContext, SplitFragment, TagParent } from './blocks.ts';
import { asLayoutArtifact, chargeByAsset, translate } from './items.ts';
import type { Item, Shape } from './items.ts';
import { spaceAfterOf } from './style.ts';

type TableBlock = Extract<Block, { type: 'table' }>;
type GridBlock = Extract<Block, { type: 'grid' }>;

/** Padding inside table cells when a table sets no `inset`. */
const DEFAULT_INSET = 2;
const RULE = { thickness: 0.3, color: '#000000' };

/** Where the columns of a table or grid go, relative to its left edge. */
interface Geometry {
  columns: Column[];
  /** Left edge of each column. */
  x: number[];
  /** Width each cell's content is laid out in: the column width less the x inset on both sides. */
  inner: number[];
  /** Width of each column. */
  widths: number[];
  /** From the left edge of the first column to the right edge of the last. */
  total: number;
  /** The padding inside each cell left and right. */
  insetX: number;
  /** The padding inside each cell above and below. */
  insetY: number;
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

function ruleLines(rules: TableRules, geometry: Geometry, gutter: number, height: number, top: boolean, bottom = true): Item[] {
  const { width, color } = rules;
  const half = width / 2;
  const line = (x1: number, y1: number, x2: number, y2: number): Item => ({
    kind: 'line', x1, y1, x2, y2, thickness: width, color, artifact: 'layout',
  });
  const lines: Item[] = [];
  if (rules.frame && top) lines.push(line(0, half, geometry.total, half));
  if (bottom) lines.push(line(0, height - half, geometry.total, height - half));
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
 * The widths of the `auto` columns (the other entries are 0) that want `wants` in all, in `room`, when they do
 * not fit, by the fair rule: the share is the room divided by the columns still in the set; each column that
 * wants at most the share keeps it and leaves the set, its width coming off the room; the rest each get the last
 * share. Taken in ascending order, one column at a time, which gives the same widths as rounds that take all
 * such columns at once, and the same whatever the order of the columns.
 */
function fairWidths(wants: number[], isAuto: boolean[], room: number, ctx: LayoutContext): number[] {
  const order = wants.flatMap((_, c) => (isAuto[c] ? [c] : [])).sort((a, b) => wants[a]! - wants[b]! || a - b);
  const widths = wants.map(() => 0);
  let left = room;
  let k = 0;
  while (k < order.length && wants[order[k]!]! <= left / (order.length - k)) {
    ctx.checkpoint();
    widths[order[k]!] = wants[order[k]!]!;
    left -= wants[order[k]!]!;
    k += 1;
  }
  for (let j = k; j < order.length; j += 1) {
    ctx.checkpoint();
    widths[order[j]!] = left / (order.length - k);
  }
  return widths;
}

/**
 * Column widths within `width`: fixed columns take their width, `auto` columns the natural width of their
 * widest cell plus the x inset on both sides, or their `maxWidth` when that is less (all shrunk by one factor
 * when they do not fit next to the fixed columns), and `fr` columns share what is left in proportion. Without
 * an `fr` column the table is only as wide as its columns. Never wider than `width` by more than `EPSILON`.
 */
export function columnGeometry(
  columns: Column[],
  rows: Block[][],
  rowPaths: string[],
  width: number,
  inset: Inset,
  gutter: number,
  ctx: LayoutContext,
  autoShrink: AutoShrink = 'proportional',
): Geometry {
  const { x: insetX, y: insetY } = insetAxes(inset);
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
  // An auto column wants its widest cell and its x inset on both sides, or its `maxWidth` when that is less (`capped`).
  const capped = columns.map((col, c) => 'auto' in col && col.maxWidth !== undefined && natural[c]! + 2 * insetX > col.maxWidth);
  const wants = columns.map((col, c) => ('auto' in col ? (capped[c] ? col.maxWidth! : natural[c]! + 2 * insetX) : 0));
  // Where the auto columns fit, worked out as for a fixed column of the maximum in place of a capped one.
  const held = sum(columns.map((col, c) => ('width' in col ? col.width : capped[c] ? wants[c]! : 0)));
  const free = sum(wants.map((want, c) => (capped[c] ? 0 : want)));
  const fits = free <= width - held - gutters + EPSILON;
  const autoTotal = sum(wants);
  const shrinks = !fits && autoTotal > room + EPSILON;
  // 'fair': a column at most the equal share of what is left keeps what it wants; the others share the rest equally.
  const share = shrinks && autoShrink === 'fair' ? fairWidths(wants, columns.map((col) => 'auto' in col), room, ctx) : undefined;
  const shrink = shrinks && !share ? room / autoTotal : 1;
  const rest = share ? 0 : fits ? Math.max(0, width - held - gutters - free) : Math.max(0, room - autoTotal * shrink);
  const frTotal = sum(columns.map((col) => ('fr' in col ? col.fr : 0)));

  const x: number[] = [];
  const inner: number[] = [];
  const widths: number[] = [];
  let left = 0;
  columns.forEach((col, c) => {
    let w: number;
    if ('width' in col) w = col.width;
    else if ('fr' in col) w = (rest * col.fr) / frTotal;
    else w = share ? share[c]! : wants[c]! * shrink;
    if (w <= 2 * insetX + EPSILON && rows.some((row, r) => row[c] && naturalWidth(row[c], { ...ctx, path: `${rowPaths[r]}[${c}]` }) > 0)) {
      throw impossible(`column ${c + 1} has no room for its content`);
    }
    x.push(left);
    widths.push(w);
    // An unshrunk auto column holds its widest cell exactly, without rounding in between.
    // A column that keeps what it wants under 'fair' holds its widest cell exactly as well.
    const keeps = share ? w === wants[c] : shrink === 1;
    inner.push('auto' in col && !capped[c] && keeps ? natural[c]! : Math.max(0, w - 2 * insetX));
    left += w + gutter;
  });
  const total = columns.length > 0 ? left - gutter : 0;
  return { columns, x, inner, widths, total, insetX, insetY };
}

/** The right edge of what an item draws. */
export function rightEdge(item: Item | Shape, book: FontBook): number {
  return extent(item, book).maxX;
}

/** The left and right edges of what an item draws: text by its advance, shapes by their box. */
export function extent(item: Item | Shape, book: FontBook): { minX: number; maxX: number } {
  switch (item.kind) {
    case 'text':
      return { minX: item.x, maxX: item.x + book.measure(item.face, item.text, item.size, item.features, item.shaping, item.script) };
    case 'rect':
    case 'png':
      return { minX: item.x, maxX: item.x + item.width };
    case 'line':
      return { minX: Math.min(item.x1, item.x2), maxX: Math.max(item.x1, item.x2) };
    case 'path': {
      // What is drawn lies inside the path widened by half its stroke, and inside every clip path.
      const bounds = (d: string): { minX: number; maxX: number } => {
        const box = pathBounds(d, item.transform);
        return box ? { minX: box.minX, maxX: box.maxX } : { minX: Infinity, maxX: -Infinity };
      };
      const [a = 1, b = 0, c = 0, d = 1] = item.transform;
      const half = item.stroke ? (item.stroke.width * Math.max(Math.hypot(a, b), Math.hypot(c, d))) / 2 : 0;
      const own = bounds(item.d);
      const clips = (item.clip ?? []).map((clip) => bounds(clip.d));
      return {
        minX: Math.max(own.minX - half, ...clips.map((clip) => clip.minX)),
        maxX: Math.min(own.maxX + half, ...clips.map((clip) => clip.maxX)),
      };
    }
    case 'group':
      return item.items.reduce(
        (edges, shape) => {
          const { minX, maxX } = extent(shape, book);
          return { minX: Math.min(edges.minX, minX), maxX: Math.max(edges.maxX, maxX) };
        },
        { minX: Infinity, maxX: -Infinity },
      );
  }
}

/**
 * How far content may reach past the right edge of its cell: the slack a line may take when it is fitted,
 * and the same again for the rounding of moving it right (beside a checkbox's square, inside a box's inset).
 */
export const CELL_SLACK = 2 * EPSILON;

/**
 * Refuses a line with a page token laid out with the numbers the document prints (in a header or footer, see
 * `LayoutContext.tokenReserve`) whose items leave `width` from 0 on either side by more than `CELL_SLACK`, with the
 * same check as a column of a beside block: a number wider than its column would otherwise be drawn past the left
 * edge where its line is aligned right or centred, or set right to left. Other content, and lines with a page token
 * measured as `000`, keep the check of the right edge alone.
 */
export function checkTokenLines(items: readonly Item[], width: number, ctx: LayoutContext, message: string, path: string): void {
  if (!ctx.tokenReserve) return;
  checkColumn(items.filter((item) => item.kind === 'text' && item.line !== undefined), width, ctx, message, path);
}

/** The error of content wider than its cell. */
const CELL_TOO_WIDE = 'the content of a cell is wider than its column';

/** A cell's block laid out in `inner` width, its fragments stacked: items relative to the content box. */
function layoutCell(block: Block, inner: number, ctx: LayoutContext): { items: Item[]; height: number } {
  // A cell is never split: breaks and keeps inside it do not apply.
  const { items, height } = stack(layoutBlock(block, inner, ctx));
  for (const item of items) {
    // A glyph wider than a narrow column would be drawn across its edge.
    if (rightEdge(item, ctx.book) > inner + CELL_SLACK) {
      throw new RenderError('LAYOUT_IMPOSSIBLE', CELL_TOO_WIDE, { path: ctx.path });
    }
  }
  checkTokenLines(items, inner, ctx, CELL_TOO_WIDE, ctx.path);
  return { items, height };
}

/**
 * One row: each cell laid out in its column, top-aligned below the y inset, with the column's `align` as the
 * default for its text. `parentOf` gives the structure element each cell's content goes under, in order.
 */
function layoutRow(
  cells: Block[],
  geometry: Geometry,
  ctx: LayoutContext,
  path: string,
  parentOf: () => TagParent,
): { items: Item[]; height: number } {
  const { columns, x, inner, insetX, insetY } = geometry;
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
    for (const item of cell.items) items.push(translate(item, x[c]! + insetX, insetY));
    height = Math.max(height, cell.height);
  });
  return { items, height: height + 2 * insetY };
}

/** A cell of a row that may be split: its fragments, and the top of each when all are stacked. */
interface CellParts {
  fragments: Fragment[];
  top: number[];
  /** Left edge of the cell's content. */
  x: number;
}

/** The height of the fragments `from` to `to` (not included) of a cell, stacked. */
const stackedHeight = ({ fragments, top }: CellParts, from: number, to: number): number =>
  to <= from ? 0 : top[to - 1]! + fragments[to - 1]!.height - top[from]!;

/**
 * The cells of one row as `layoutRow` lays them out, but with each cell's fragments kept apart, so the row
 * can be cut between them.
 */
function layoutRowParts(cells: Block[], geometry: Geometry, ctx: LayoutContext, path: string, parentOf: () => TagParent): CellParts[] {
  const { columns, x, inner, insetX } = geometry;
  return cells.map((block, c): CellParts => {
    const align = columns[c]!.align;
    const cellCtx: LayoutContext = {
      ...ctx,
      path: `${path}[${c}]`,
      style: align !== undefined ? { ...ctx.style, align } : ctx.style,
      parent: parentOf(),
    };
    const fragments = layoutBlock(block, inner[c]!, cellCtx);
    // As on a page, a heading allows no cut after it. An empty line stays with the line before it, and at
    // the start of the cell with the line after it, so a piece of a cell starts and ends with text; like a
    // widow, that gives way only where a run of empty lines is taller than the room of a page.
    let text = false;
    for (const [k, fragment] of fragments.entries()) {
      ctx.checkpoint();
      const shown = fragment.items.length > 0;
      if (k > 0 && fragments[k - 1]!.keepWithNext) avoidBreak(fragment);
      else if (k > 0 && (!shown || !text) && fragment.breakBefore === 'allowed') {
        fragment.breakBefore = 'avoid';
        fragment.soft = true;
      }
      text ||= shown;
    }
    const top: number[] = [];
    let y = 0;
    fragments.forEach((fragment, index) => {
      ctx.checkpoint();
      if (index > 0) y += fragments[index - 1]!.spaceAfter;
      top.push(y);
      y += fragment.height;
      for (const item of fragment.items) {
        if (rightEdge(item, ctx.book) > inner[c]! + CELL_SLACK) {
          throw new RenderError('LAYOUT_IMPOSSIBLE', CELL_TOO_WIDE, { path: cellCtx.path });
        }
      }
      checkTokenLines(fragment.items, inner[c]!, ctx, CELL_TOO_WIDE, cellCtx.path);
    });
    return { fragments, top, x: x[c]! + insetX };
  });
}

/** The items of the fragments `from[c]` to `to[c]` of each cell, placed as in a row that starts with them. */
function pieceItems(parts: CellParts[], from: number[], to: number[], insetY: number): Item[] {
  const items: Item[] = [];
  parts.forEach(({ fragments, top, x }, c) => {
    const start = from[c]!;
    for (let k = start; k < to[c]!; k += 1) {
      const y = top[k]! - top[start]!;
      // In two steps, as a cell stacked first and then placed in its row.
      for (const item of fragments[k]!.items) items.push(translate(translate(item, 0, y), x, insetY));
    }
  });
  return items;
}

/** A fragment whose items are made when they are first read: the rest of a split row may be split again. */
function withLazyItems(fragment: Omit<Fragment, 'items'>, make: () => Item[]): Fragment {
  let items: Item[] | undefined;
  return Object.defineProperty(fragment as Fragment, 'items', { get: () => (items ??= make()), enumerable: true, configurable: true });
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
  const geometry = columnGeometry(block.columns, [...header, ...block.rows], rowPaths, width, inset, gutter, ctx, block.autoShrink);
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

  /**
   * A body row of a table with `splitRows`: the same fragment as `layRow` makes, which can also be cut where
   * every cell allows a break. `rule` and `top` are the row's lines as in `layRow`.
   */
  const layRowSplittable = (cells: Block[], path: string, rule: boolean, top: boolean): Fragment => {
    ctx.checkpoint();
    const row = table === undefined ? undefined : ctx.newTag('TR', table);
    const parentOf = (): TagParent => {
      if (row === undefined) return ctx.parent;
      const id = ctx.newTag('TD', row);
      return { lang: ctx.parent.lang, id: () => id };
    };
    // The text of a cell may pass one page: it stops where the document would have too many pages.
    const parts = layoutRowParts(cells, geometry, ctx, path, parentOf);
    const ends = parts.map((part) => part.fragments.length);
    const heightOf = (from: number[], to: number[]): number =>
      Math.max(0, ...parts.map((part, c) => stackedHeight(part, from[c]!, to[c]!))) + 2 * geometry.insetY;
    /** The lines of a piece: `first` and `last` say whether it starts and ends the row. */
    const lineCount = (first: boolean, last: boolean): number =>
      (rule && last ? 1 : 0) + (lined ? ruleCount(lined, geometry.x.length, top && first) - (last || lined.frame ? 0 : 1) : 0);
    const linesOf = (height: number, first: boolean, last: boolean): Item[] => {
      const items: Item[] = [];
      if (rule && last) {
        const y = height - RULE.thickness / 2;
        items.push({ kind: 'line', x1: 0, y1: y, x2: geometry.total, y2: y, ...RULE, artifact: 'layout' });
      }
      // A framed table is closed where a row is cut; the line under the row belongs to its last piece.
      if (lined) items.push(...ruleLines(lined, geometry, gutter, height, top && first, last || lined.frame === true));
      return items;
    };
    const itemsOf = (from: number[], to: number[], height: number, first: boolean, last: boolean): Item[] => [
      ...pieceItems(parts, from, to, geometry.insetY),
      ...linesOf(height, first, last),
    ];

    /**
     * Where each cell is cut for a piece at most `room` high: the piece ends and the rest starts there.
     */
    const cutAt = (from: number[], room: number, force: boolean): number[] | undefined => {
      const content = room - 2 * geometry.insetY;
      const to: number[] = [];
      let rest = false;
      for (const [c, part] of parts.entries()) {
        const { fragments, top: tops } = part;
        const start = from[c]!;
        const end = ends[c]!;
        let fit = start;
        while (fit < end && tops[fit]! + fragments[fit]!.height - tops[start]! <= content + EPSILON) {
          ctx.checkpoint();
          fit += 1;
        }
        let cut = fit;
        if (cut < end) {
          while (cut > start && fragments[cut]!.breakBefore === 'avoid') cut -= 1;
          if (cut === start) {
            // Every cell with content starts on the page, or the row does not start there.
            if (!force) return undefined;
            cut = fit;
            while (cut > start && fragments[cut]!.breakBefore === 'avoid' && !fragments[cut]!.soft) cut -= 1;
            if (cut === start) {
              const first = fragments[start]!;
              throw fit === start
                ? new RenderError('LAYOUT_IMPOSSIBLE', 'a part of a table cell fits on no page', { path: first.path })
                : new RenderError('LAYOUT_IMPOSSIBLE', 'content kept together is taller than the page body', { path: first.keepPath ?? first.path });
            }
          }
          rest = true;
        }
        to.push(cut);
      }
      return rest ? to : undefined;
    };

    const splitter = (self: Fragment, from: number[], first: boolean) => (room: number, force: boolean): SplitFragment | undefined => {
      ctx.checkpoint();
      const to = cutAt(from, room, force);
      if (!to) return undefined;
      // The last piece keeps what the row was charged, which includes the top line of a first row: every
      // piece before it counts its other lines.
      ctx.charge(lineCount(false, false));
      const headHeight = heightOf(from, to);
      const head: Fragment = {
        height: headHeight,
        items: itemsOf(from, to, headHeight, first, false),
        breakBefore: self.breakBefore,
        spaceAfter: 0,
        path,
        ...(self.repeat ? { repeat: self.repeat } : {}),
        ...(self.keepPath !== undefined ? { keepPath: self.keepPath } : {}),
      };
      const tailHeight = heightOf(to, ends);
      const tail = withLazyItems(
        {
          height: tailHeight,
          breakBefore: 'allowed',
          spaceAfter: self.spaceAfter,
          path,
          ...(self.repeat ? { repeat: self.repeat } : {}),
        },
        () => itemsOf(to, ends, tailHeight, false, true),
      );
      tail.split = splitter(tail, to, false);
      return { head, tail };
    };

    const zeros = parts.map(() => 0);
    const height = heightOf(zeros, ends);
    // Charged as `layRow` charges a row.
    if (rule) ctx.charge(1);
    if (lined) ctx.charge(ruleCount(lined, geometry.x.length, top));
    const fragment: Fragment = { height, items: itemsOf(zeros, ends, height, true, true), breakBefore: 'allowed', spaceAfter: 0, path };
    fragment.split = splitter(fragment, zeros, true);
    return fragment;
  };

  const rules = block.rules === true;
  const heads = header.map((cells, r) => layRow(cells, 'TH', `${ctx.path}.header[${r}]`, rules && r === header.length - 1, r === 0));
  const rows = block.rows.map((cells, r) =>
    block.splitRows
      ? layRowSplittable(cells, `${ctx.path}.rows[${r}]`, rules, r === 0 && header.length === 0)
      : layRow(cells, 'TD', `${ctx.path}.rows[${r}]`, rules, r === 0 && header.length === 0),
  );

  heads.slice(1).forEach(avoidBreak);
  // The header rows are kept with each other and with the first row: when that fails, the table is named.
  for (const head of heads) head.keepPath = ctx.path;
  if (heads.length > 0 && rows.length > 0) {
    avoidBreak(rows[0]!);
    // The copy the table repeats on later pages, each drawing in it in the name of its asset.
    chargeByAsset(ctx, heads.map((head) => head.items));
    const repeat = heads.map((head): Fragment => ({ ...head, items: head.items.map(asLayoutArtifact), path: ctx.path }));
    for (const row of rows) row.repeat = repeat;
  }
  // A framed table without a header gets its top line again on each page it continues on.
  if (lined?.frame && heads.length === 0 && (rows.length > 1 || block.splitRows)) {
    const half = lined.width / 2;
    const top: Item = { kind: 'line', x1: 0, y1: half, x2: geometry.total, y2: half, thickness: lined.width, color: lined.color, artifact: 'layout' };
    const repeat: Fragment[] = [{ height: 0, items: [top], breakBefore: 'allowed', spaceAfter: 0, path: ctx.path }];
    for (const row of rows) row.repeat = repeat;
  }
  // The last `keepLastRows` rows go on one page together.
  const keep = Math.min(Math.floor(block.keepLastRows ?? 0), rows.length);
  if (keep > 1) rows.slice(rows.length - keep + 1).forEach(avoidBreak);
  // A row that may be split is cut where it stands when it does not fit, unless it is one of those last rows.
  if (block.splitRows) {
    for (const row of rows.slice(0, keep > 1 ? rows.length - keep : rows.length)) row.cutWhereItStands = true;
  }

  const fragments = [...heads, ...rows];
  fragments[fragments.length - 1]!.spaceAfter = spaceAfterOf(ctx.style);
  return fragments;
}

/** One unbreakable fragment with the cells row by row, `rowGap` between them; their content is tagged under the current parent. */
export function layoutGrid(block: GridBlock, width: number, ctx: LayoutContext): Fragment[] {
  if (block.cells.length === 0) return [];
  const rowPaths = block.cells.map((_, r) => `${ctx.path}.cells[${r}]`);
  const geometry = columnGeometry(block.columns, block.cells, rowPaths, width, 0, block.gutter ?? 0, ctx, block.autoShrink);
  // The grid is one fragment: the whole of it must fit on a page.
  const inner = onOnePage(ctx, ctx.path);
  const rowGap = block.rowGap ?? 0;
  const items: Item[] = [];
  let y = 0;
  block.cells.forEach((cells, r) => {
    ctx.checkpoint();
    // Between adjacent rows only; adding 0 would leave every position as it was.
    if (r > 0 && rowGap > 0) y += rowGap;
    const row = layoutRow(cells, geometry, inner, `${ctx.path}.cells[${r}]`, () => ctx.parent);
    for (const item of row.items) items.push(translate(item, 0, y));
    y += row.height;
  });
  return [{ height: y, items, breakBefore: 'allowed', spaceAfter: spaceAfterOf(ctx.style), path: ctx.path }];
}

/**
 * A grid's natural width: fixed columns at their width, the others at their widest cell (an auto column at most
 * its `maxWidth`), plus gutters.
 */
export function gridNaturalWidth(block: GridBlock, ctx: LayoutContext, forColumn = false): number {
  const { columns, cells } = block;
  const widths = columns.map((col, c) => {
    if ('width' in col) return col.width;
    const widest = Math.max(0, ...cells.map((row, r) => (row[c] ? naturalWidth(row[c], { ...ctx, path: `${ctx.path}.cells[${r}][${c}]` }, forColumn) : 0)));
    // A grid has no inset: a column with `maxWidth` is the smaller of the two.
    return 'auto' in col && col.maxWidth !== undefined ? Math.min(widest, col.maxWidth) : widest;
  });
  return sum(widths) + (block.gutter ?? 0) * Math.max(0, columns.length - 1);
}
