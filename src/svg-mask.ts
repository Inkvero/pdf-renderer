// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The `mask` element of the SVG reader: its settings, the region that clips its result, and the content of a
// luminance mask drawn in grey.
//
// A mask is drawn in the user space of the element it masks (its own transform included); the content is
// in user units only (`maskContentUnits="userSpaceOnUse"`). The region is in the element's bounding box
// (`maskUnits="objectBoundingBox"`, the default) or in user units. Outside the region the mask is empty, so
// clipping the content to the region gives the same result.

import type { Paint, Shape } from './layout/items.ts';
import { multiply, pathBounds } from './path.ts';
import type { Bounds, PathCommand } from './path.ts';
import { refuse, shown } from './svg-refusal.ts';

/** Mask elements a drawing may have. */
export const MAX_MASKS = 64;
/** Masks a drawing may apply, each element drawn with a mask counted every time it is drawn. */
export const MAX_MASK_USES = 256;

/**
 * The longest number of the mask region, in characters. A mask element's attributes are not properties, so
 * the 4,096-character cap on property values does not reach them; no number needs more than this.
 */
const MAX_REGION_NUMBER = 64;

/** Characters an id in a reference cannot hold. */
const NOT_IN_ID = new Set(["'", '"', '(', ')', ' ', '\t', '\n', '\r', '\f']);

/**
 * The id a `mask` value names, or `undefined` for `none`: `url(#id)`, the id optionally quoted, spaces
 * allowed inside the parentheses, nothing after them. Read by scanning, in time linear in the value;
 * keywords are case-sensitive. `exists` tells whether an id names an element and whether it is a mask.
 */
export function readMaskReference(value: string, target: (id: string) => 'mask' | 'other' | undefined): string | undefined {
  const text = value.trim();
  if (text === 'none') return undefined;
  if (!text.startsWith('url(') || !text.endsWith(')')) return refuse('invalid mask');
  let inner = text.slice(4, -1).trim();
  const quote = inner[0];
  if (quote === "'" || quote === '"') {
    if (inner.length < 2 || inner[inner.length - 1] !== quote) return refuse('invalid mask');
    inner = inner.slice(1, -1);
  }
  if (inner[0] !== '#' || inner.length < 2) return refuse('invalid mask');
  const id = inner.slice(1);
  for (const c of id) if (NOT_IN_ID.has(c)) return refuse('invalid mask');
  const kind = target(id);
  if (kind === undefined) return refuse(`reference #${shown(id)} not found`);
  if (kind !== 'mask') refuse(`#${shown(id)} is not a mask`);
  return id;
}

/** The value of `mask-type`: `luminance` or `alpha`, case-sensitive. */
export function readMaskType(value: string): 'luminance' | 'alpha' {
  if (value === 'luminance' || value === 'alpha') return value;
  return refuse(`mask-type ${shown(value)} is not supported`);
}

/** A coordinate of the region: a number, a fraction (`objectBoundingBox` or `%`), as written. */
interface RegionValue {
  n: number;
  percent: boolean;
}

/** The settings of a mask element. */
export interface MaskSettings {
  /** Whether the region is in the bounding box of the masked element. */
  boundingBox: boolean;
  /** x, y, width and height of the region. */
  region: [RegionValue, RegionValue, RegionValue, RegionValue];
}

/** The region of a mask by default, in either unit mode: -10 % to 120 % in both directions. */
const DEFAULT_REGION: Record<string, RegionValue> = {
  x: { n: -10, percent: true },
  y: { n: -10, percent: true },
  width: { n: 120, percent: true },
  height: { n: 120, percent: true },
};

/**
 * Reads the settings of a mask element. `parseNumber` reads a number with one of the units given (and
 * refuses any other); in bounding-box units a coordinate is a fraction or a percentage, in user space a
 * length or a percentage of the drawing.
 */
export function readMaskSettings(
  attrs: Map<string, string>,
  parseNumber: (value: string, units: string[]) => { n: number; unit: string },
): MaskSettings {
  const units = attrs.get('maskUnits')?.trim() ?? 'objectBoundingBox';
  if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse') refuse(`maskUnits ${shown(units)} is not supported`);
  const contentUnits = attrs.get('maskContentUnits')?.trim() ?? 'userSpaceOnUse';
  if (contentUnits !== 'userSpaceOnUse') refuse(`maskContentUnits ${shown(contentUnits)} is not supported`);
  const boundingBox = units === 'objectBoundingBox';
  const value = (name: string): RegionValue => {
    const raw = attrs.get(name);
    if (raw === undefined) return DEFAULT_REGION[name]!;
    // No number of the region needs more; a longer value is refused before it is read.
    if (raw.length > MAX_REGION_NUMBER) refuse(`invalid number "${shown(raw)}"`);
    const { n, unit } = parseNumber(raw, boundingBox ? ['%'] : ['px', '%']);
    return { n, percent: unit === '%' };
  };
  const region: MaskSettings['region'] = [value('x'), value('y'), value('width'), value('height')];
  if (region[2].n <= 0 || region[3].n <= 0) refuse('a mask region of zero or negative size is not supported');
  return { boundingBox, region };
}

/**
 * The region of a mask as `[x, y, width, height]` in the user space of the masked element: in its bounding
 * box `box`, or in user units with percentages of the drawing's `size`. Refuses a bounding-box region on an
 * element whose bounding box is empty (`null`, or of no width or height).
 */
export function maskRegion(
  settings: MaskSettings,
  box: Bounds | null,
  size: { width: number; height: number },
): [number, number, number, number] {
  const [x, y, w, h] = settings.region;
  if (settings.boundingBox) {
    if (!box || !(box.maxX - box.minX > 0) || !(box.maxY - box.minY > 0)) {
      return refuse('a mask in objectBoundingBox units on an element with an empty bounding box is not supported');
    }
    const [bw, bh] = [box.maxX - box.minX, box.maxY - box.minY];
    const fraction = (v: RegionValue): number => (v.percent ? v.n / 100 : v.n);
    return [box.minX + fraction(x) * bw, box.minY + fraction(y) * bh, fraction(w) * bw, fraction(h) * bh];
  }
  const along = (v: RegionValue, length: number): number => (v.percent ? (v.n / 100) * length : v.n);
  return [along(x, size.width), along(y, size.height), along(w, size.width), along(h, size.height)];
}

/**
 * The bounding box of the paths `list` draws (in groups too), in the coordinates `inverse` maps the
 * drawing's coordinates to: the element's own, for a bounding-box region. `outline` gives the outline a path
 * was drawn from, already read, so no text is read again. `null` when nothing is drawn.
 */
export function drawnBounds(
  list: Shape[],
  inverse: readonly number[],
  outline: (shape: Shape & { kind: 'path' }) => PathCommand[],
  checkpoint: () => void,
): Bounds | null {
  let box = null as Bounds | null;
  const visit = (shapes: Shape[]): void => {
    for (const shape of shapes) {
      checkpoint();
      if (shape.kind === 'group') {
        visit(shape.items);
        continue;
      }
      const b = pathBounds(outline(shape), multiply(inverse, shape.transform));
      if (!b) continue;
      box = box
        ? { minX: Math.min(box.minX, b.minX), minY: Math.min(box.minY, b.minY), maxX: Math.max(box.maxX, b.maxX), maxY: Math.max(box.maxY, b.maxY) }
        : b;
    }
  };
  visit(list);
  return box;
}

/**
 * A colour `#rrggbb` as the grey of its luminance, with the coefficients of SVG's luminance-to-alpha
 * (0.2125, 0.7154, 0.0721) applied to the sRGB values, as librsvg does. A luminance soft mask in the PDF then
 * reads the same value whatever luminance formula the viewer uses for colours.
 */
export const greyOf = (colour: string): string => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)) as [number, number, number];
  const hex = Math.round(0.2125 * r + 0.7154 * g + 0.0721 * b)
    .toString(16)
    .padStart(2, '0');
  return `#${hex}${hex}${hex}`;
};

const greyPaint = (paint: Paint): Paint => {
  if (typeof paint === 'string') return greyOf(paint);
  for (const stop of paint.stops) stop.color = greyOf(stop.color);
  return paint;
};

/** Draws the content of a luminance mask in grey, in place: every colour, of fills, strokes and gradient stops. */
export function toLuminance(shapes: Shape[], checkpoint: () => void): void {
  for (const shape of shapes) {
    checkpoint();
    if (shape.kind === 'group') {
      toLuminance(shape.items, checkpoint);
      continue;
    }
    if (shape.fill !== undefined) shape.fill = greyPaint(shape.fill);
    if (shape.stroke !== undefined) shape.stroke.color = greyPaint(shape.stroke.color);
  }
}
