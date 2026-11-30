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
