// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/** Points, or relative to the font size. */
export type Size = number | { em: number };

export interface TextStyle {
  font?: string;
  size?: number;
  weight?: 400 | 600 | 700;
  italic?: boolean;
  /** `#rrggbb` */
  color?: string;
  features?: string[];
  lang?: string;
}

export type Inline = string | ({ text: string } & TextStyle) | { pageNumber: true } | { pageCount: true };

export interface ParagraphStyle extends TextStyle {
  /** The height of each line; `{ em }` is relative to the largest font size on the line. */
  lineHeight?: Size;
  align?: 'left' | 'right' | 'center';
  spaceAfter?: Size;
  hyphenate?: boolean;
}

export type Column = ({ width: number } | { fr: number } | { auto: true }) & {
  align?: 'left' | 'right' | 'center';
};

export type Block =
  | ({ type: 'heading'; level: 1 | 2; content: Inline[] } & ParagraphStyle)
  | ({ type: 'paragraph'; content: Inline[] } & ParagraphStyle)
  | {
      type: 'table';
      columns: Column[];
      header?: Block[][];
      rows: Block[][];
      rules?: boolean;
      inset?: number;
      gutter?: number;
      keepLastRows?: number;
    }
  | { type: 'grid'; columns: Column[]; cells: Block[][]; gutter?: number }
  | { type: 'box'; content: Block[]; stroke?: { width: number; color: string }; radius?: number; inset?: number }
  | { type: 'line'; width?: number; thickness?: number; color?: string }
  | { type: 'checkbox'; size?: number; checked?: boolean; label?: Inline[] }
  | {
      type: 'image';
      asset: string;
      maxWidth: number;
      maxHeight: number;
      align?: 'left' | 'right' | 'center';
      alt?: string;
      decorative?: boolean;
    }
  | {
      type: 'qr';
      payload: string;
      size: number;
      ecc?: 'L' | 'M' | 'Q' | 'H';
      /** In modules, default 4. */
      quietZone?: number;
      alt: string;
    }
  | { type: 'placed'; x: number; y: number; width: number; height: number; pages?: 'first' | 'all'; content: Block[] }
  | { type: 'group'; content: Block[]; keepTogether?: boolean; keepWithNext?: boolean }
  | { type: 'section'; lang?: string; content: Block[] }
  | { type: 'pageBreak' }
  | {
      type: 'spacer';
      height: number;
      /** Never dropped, not at the top of a page and not in a run kept together. Default `false`. */
      keep?: boolean;
    };

/**
 * A header or footer, laid out on every page in the width of the page body as a pagination artifact.
 * It may hold paragraphs, headings, groups, spacers, grids, boxes, lines, checkboxes, images and QR codes;
 * tables, sections, page breaks and placed blocks are refused.
 */
export interface Band {
  content: Block[];
  /**
   * In points, at least 0. For a header, the distance from the top page edge to the top of the band; for a
   * footer, from the bottom page edge to the bottom of the band. Default: 0.4 times that margin.
   */
  offset?: number;
}

export interface PageSetup {
  width: number;
  height: number;
  margins: { top: number; right: number; bottom: number; left: number };
  header?: Band;
  footer?: Band;
  firstHeader?: Band;
  firstFooter?: Band;
}

export interface DocumentNode {
  meta: {
    title: string;
    author: string;
    lang: string;
    /** `YYYY-MM-DD` */
    creationDate: string;
    templateVersion?: string;
  };
  page: PageSetup;
  /** The default style of all text; `font` is required. */
  style: ParagraphStyle & { font: string };
  content: Block[];
}
