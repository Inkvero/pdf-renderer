// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What layout hands to the writer: pages of positioned items and the structure tree they belong to.
// All lengths are in points; the origin is the top left of the page and y grows downwards.

import type { Face } from '../fonts.ts';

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
      features: string[];
      /** Set on a run that shows the page number or count; the text is a placeholder until pagination. */
      token?: 'pageNumber' | 'pageCount';
      /**
       * Shared by the items of one line that holds a page token, so pagination can place that line again
       * once the numbers are known. Ignored by the writer.
       */
      line?: TokenLine;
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
  | ({
      kind: 'path';
      d: string;
      transform: number[];
      fill?: Paint;
      stroke?: { width: number; color: string };
      clip?: string;
    } & TagRef)
  | ({ kind: 'png'; x: number; y: number; width: number; height: number; data: Uint8Array } & TagRef);

/** The geometry of a line with a page token: its alignment and the width it was aligned in. */
export interface TokenLine {
  align: 'left' | 'right' | 'center';
  width: number;
}

export type Paint =
  | string
  | { gradient: 'linear' | 'radial'; coords: number[]; stops: { offset: number; color: string }[] };

export interface Page {
  width: number;
  height: number;
  items: Item[];
}

export interface LaidOut {
  pages: Page[];
  tags: TagNode[];
}

/** A drawing read from an SVG asset: its size and its paths, positioned from its top left. */
export interface SvgDrawing {
  width: number;
  height: number;
  items: Extract<Item, { kind: 'path' }>[];
}

/** The document's assets, decoded and checked, by name. */
export type ResolvedAssets = Record<
  string,
  { type: 'png'; width: number; height: number; data: Uint8Array } | { type: 'svg'; drawing: SvgDrawing }
>;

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
    case 'path': {
      const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
      return { ...item, transform: [a, b, c, d, e + dx, f + dy] };
    }
  }
}

/** The item as a layout artifact, without its tag: for a drawing repeated on another page. */
export const asLayoutArtifact = (item: Item): Item => {
  if (!('tag' in item)) return item;
  const copy: Record<string, unknown> = { ...item, artifact: 'layout' };
  delete copy.tag;
  return copy as Item;
};
