// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What layout hands to the writer: pages of positioned items and the structure tree they belong to.
// All lengths are in points; the origin is the top left of the page and y grows downwards.

import type { Face, Shaping } from '../fonts.ts';
import type { LineEnd } from '../text/lines.ts';
import type { NeutralScript } from '../text/neutral-script.ts';

export type TagType = 'Document' | 'Sect' | 'H1' | 'H2' | 'P' | 'Table' | 'TR' | 'TH' | 'TD' | 'Figure';

/** A structure element. Nodes are listed in document order; a parent always comes before its children. */
export interface TagNode {
  id: number;
  type: TagType;
  parent: number | null;
  lang?: string;
  alt?: string;
}

/** The structure element an item belongs to, or the kind of artifact it is. */
export type TagRef = { tag: number } | { artifact: 'layout' | 'pagination' };

export type Item =
  | ({
      kind: 'text';
      x: number;
      /** The y of the baseline. */
      baseline: number;
      /** Drawn verbatim, already cleaned. */
      text: string;
      face: Face;
      size: number;
      color: string;
      /** As the text's style has them; `measure` and the writer take those the font has (see `FontFeatures`). */
      features: string[];
      /** Set on a run that shows the page number or count; the text is a placeholder until pagination. */
      token?: 'pageNumber' | 'pageCount';
      /**
       * Shared by the items of one line that holds a page token, so pagination can place that line again
       * once the numbers are known. Ignored by the writer.
       */
      line?: TokenLine;
      /**
       * On the last run of a line, how the line ends for a reader of the tag tree (see `Line.end`). Not part
       * of `text`, which stays exactly what is measured: for `'space'` the writer draws one space after the
       * text, for `'hyphen'` it gives the run the text without the hyphen as its `/ActualText`.
       */
      end?: LineEnd;
      /** Set on every run of a paragraph with right-to-left text: how it is shaped (see `Shaping`). */
      shaping?: Shaping;
      /** Set on a run without a script of its own: the script it is measured and drawn with (see `Run.script`). */
      script?: NeutralScript;
      /**
       * Shared by the runs of one line of a paragraph with right-to-left text: the line's text as it was typed,
       * which the writer gives the line as its `/ActualText`. The runs are in the order they are shown.
       */
      logical?: { text: string };
    } & TagRef)
  | ({
      kind: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      radius?: number;
      fill?: string;
      stroke?: { width: number; color: string };
    } & TagRef)
  | ({ kind: 'line'; x1: number; y1: number; x2: number; y2: number; thickness: number; color: string } & TagRef)
  | (PathShape &
      TagRef & {
        /** The name of the asset, for errors. */
        asset?: string;
      })
  | (GroupShape &
      TagRef & {
        /** The name of the asset, for errors. */
        asset?: string;
      })
  | ({
      kind: 'png';
      x: number;
      y: number;
      width: number;
      height: number;
      data: Uint8Array;
      /** The name of the asset, for errors. */
      asset: string;
    } & TagRef);

/** A path of an SVG drawing. */
export interface PathShape {
  kind: 'path';
  /** Normalised path data (see `src/path.ts`) in the item's own coordinates. */
  d: string;
  /** Maps the item's own coordinates to the page: `[a, b, c, d, e, f]`. */
  transform: number[];
  fill?: Paint;
  fillRule?: 'evenodd';
  stroke?: PathStroke;
  /** Clip paths in the item's own coordinates, all applied: what is drawn lies inside every one. */
  clip?: { d: string; rule: 'nonzero' | 'evenodd' }[];
  /** The opacity of the fill and of the stroke, from 0 to 1; absent is 1. */
  fillOpacity?: number;
  strokeOpacity?: number;
}

/**
 * Shapes drawn together into a transparency group, which is then painted with `opacity`: where its shapes
 * overlap, the result is not darker than one of them. The shapes carry their own transforms to the page,
 * as at the top level, so the group needs none; it holds no structure of its own, and the structure element
 * or artifact of the group covers all of it.
 *
 * With `mask`, the group is drawn through a soft mask applied to it as a whole: the mask's shapes, in the
 * same page coordinates as the group's, give the mask by their luminance (drawn in grey, see the reader) or
 * by their alpha; where they draw nothing, the group is not shown.
 */
export interface GroupShape {
  kind: 'group';
  /** From 0 to 1. */
  opacity: number;
  items: Shape[];
  mask?: SoftMask;
}

/** The content of a soft mask and how it is read: by luminance or by alpha. */
export interface SoftMask {
  type: 'luminance' | 'alpha';
  items: Shape[];
}

/** What an SVG drawing is made of. */
export type Shape = PathShape | GroupShape;

/** The stroke of a path, in the item's own coordinates. Without `cap` or `join` they are butt and miter. */
export interface PathStroke {
  width: number;
  color: Paint;
  cap?: 'round' | 'square';
  join?: 'round' | 'bevel';
  miterLimit?: number;
}

/** The geometry of a line with a page token: its alignment and the width it was aligned in. */
export interface TokenLine {
  align: 'left' | 'right' | 'center';
  width: number;
}

/**
 * A colour `#rrggbb`, or a gradient. A gradient's `coords` are `[x1, y1, x2, y2]` for a linear one and
 * `[fx, fy, 0, cx, cy, r]` (focal point, then end circle) for a radial one, in gradient space, which
 * `transform` maps to the item's own coordinates. Stops run from offset 0 to 1 in order; the end colours
 * continue beyond both ends.
 */
export type Paint =
  | string
  | {
      gradient: 'linear' | 'radial';
      coords: number[];
      transform: number[];
      /** `opacity`, from 0 to 1, only where it is below 1. */
      stops: { offset: number; color: string; opacity?: number }[];
    };

export interface Page {
  width: number;
  height: number;
  items: Item[];
}

export interface LaidOut {
  pages: Page[];
  tags: TagNode[];
}

/** A drawing read from an SVG asset: its size and its shapes, positioned from its top left, clipped to its size. */
export interface SvgDrawing {
  width: number;
  height: number;
  items: (Shape & TagRef)[];
  /**
   * The segments of path data one placement of the drawing writes, counted as the writer counts them: the
   * path of every item, and its clip paths unless the item before it has the same transform and clips.
   */
  segments: number;
}

/** The document's assets, decoded and checked, by name. */
export type ResolvedAssets = Record<
  string,
  { type: 'png'; width: number; height: number; data: Uint8Array } | { type: 'svg'; drawing: SvgDrawing }
>;

/**
 * Same transform and same, non-empty clip paths: the clip set for one path item holds for the other. The
 * writer sets such a clip once for consecutive items.
 */
export const sameClip = (a: PathShape, b: PathShape): boolean => {
  const [ca = [], cb = []] = [a.clip, b.clip];
  return (
    ca.length > 0 &&
    ca.length === cb.length &&
    a.transform.length === b.transform.length &&
    a.transform.every((v, k) => v === b.transform[k]) &&
    ca.every((clip, k) => clip.d === cb[k]!.d && clip.rule === cb[k]!.rule)
  );
};

/**
 * What a transparency group costs beyond its own item, in items: its form XObject and compressed stream,
 * measured at about 17 to 25 KB from layout to the written file, against about 4.5 KB for a path. Chosen so
 * that the largest drawings of groups the default `maxItems` lets through stay under about 300 MB.
 */
export const GROUP_COST = 6;
/**
 * What a paint with stop opacity costs beyond its path, in items: pdfkit writes a soft mask, a second
 * shading with its functions and a page-sized pattern, measured at about 90 KB for a few stops; each stop,
 * written twice, adds up to about 8 KB and counts `SOFT_MASK_STOP_COST` more.
 */
export const SOFT_MASK_COST = 20;
export const SOFT_MASK_STOP_COST = 2;
/**
 * What a masked group costs beyond a group, in items: the writer makes a second form XObject (the mask) and
 * a graphics state with the soft mask for each placement, measured at about 70 KB in all for the masked
 * group from layout to the written file. Chosen, as `GROUP_COST`, so that the largest drawings of masks the
 * default `maxItems` lets through stay under about 300 MB.
 */
export const MASK_COST = 9;

/** The cost of a paint beyond the path it paints: a gradient with stop opacity has a soft mask. */
const paintCost = (paint: Paint | undefined): number =>
  typeof paint === 'object' && paint.stops.some((stop) => stop.opacity !== undefined)
    ? SOFT_MASK_COST + SOFT_MASK_STOP_COST * paint.stops.length
    : 0;

/**
 * The positioned items and the shapes inside groups and their masks that `items` hold, as charged against `maxItems`: a
 * transparency group, a mask and a paint with stop opacity count for what they cost to write (`GROUP_COST`,
 * `MASK_COST`, `SOFT_MASK_COST`).
 */
export const countItems = (items: readonly (Item | Shape)[]): number => items.reduce((n, item) => n + countItem(item), 0);

/** What one item or shape counts in `countItems`, the shapes inside it included. */
const countItem = (item: Item | Shape): number => {
  if (item.kind === 'group') {
    const mask = item.mask ? MASK_COST + countItems(item.mask.items) : 0;
    return 1 + GROUP_COST + mask + countItems(item.items);
  }
  if (item.kind === 'path') return 1 + paintCost(item.fill) + paintCost(item.stroke?.color);
  return 1;
};

/** The SVG asset a top-level path or group is drawn from; none for any other item, a PNG image included. */
export const drawnFrom = (item: Item): string | undefined => (item.kind === 'path' || item.kind === 'group' ? item.asset : undefined);

/**
 * Charges the items of `lists`, taken in order as one sequence and counted as `countItems` counts them: each run
 * of consecutive items drawn from the same SVG asset, or from none, in one call of `ctx.charge` with that asset.
 * The calls add up to one charge of all the items, so a limit is passed at the same count as by that charge; the
 * refusal names the asset of the run that passes it. With no items, one call charges nothing.
 */
export function chargeByAsset(ctx: { charge(items: number, segments?: number, asset?: string): void }, lists: readonly (readonly Item[])[]): void {
  let asset: string | undefined;
  let count = 0;
  for (const items of lists) {
    for (const item of items) {
      const from = drawnFrom(item);
      if (from !== asset && count > 0) {
        ctx.charge(count, 0, asset);
        count = 0;
      }
      asset = from;
      count += countItem(item);
    }
  }
  ctx.charge(count, 0, asset);
}

/** A shape moved by `dx` to the right and `dy` down. */
const translateShape = <T extends Shape>(shape: T, dx: number, dy: number): T => {
  if (shape.kind === 'group') {
    const moved: GroupShape = { ...shape, items: shape.items.map((inner) => translateShape(inner, dx, dy)) };
    if (shape.mask) moved.mask = { type: shape.mask.type, items: shape.mask.items.map((inner) => translateShape(inner, dx, dy)) };
    return moved as T;
  }
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = shape.transform;
  return { ...shape, transform: [a, b, c, d, e + dx, f + dy] };
};

/** The item moved by `dx` to the right and `dy` down. */
export function translate(item: Item, dx: number, dy: number): Item {
  switch (item.kind) {
    case 'text':
      return { ...item, x: item.x + dx, baseline: item.baseline + dy };
    case 'rect':
    case 'png':
      return { ...item, x: item.x + dx, y: item.y + dy };
    case 'line':
      return { ...item, x1: item.x1 + dx, y1: item.y1 + dy, x2: item.x2 + dx, y2: item.y2 + dy };
    case 'path':
    case 'group':
      return translateShape(item, dx, dy);
  }
}

/** The item as a layout artifact, without its tag: for a drawing repeated on another page. */
export const asLayoutArtifact = (item: Item): Item => {
  if (!('tag' in item)) return item;
  const copy: Record<string, unknown> = { ...item, artifact: 'layout' };
  delete copy.tag;
  return copy as Item;
};
