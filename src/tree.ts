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
  lineHeight?: Size;
  features?: string[];
  lang?: string;
}

export type Inline = string | ({ text: string } & TextStyle) | { pageNumber: true } | { pageCount: true };

export interface ParagraphStyle extends TextStyle {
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
  | { type: 'spacer'; height: number };

export interface Band {
  content: Block[];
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
  style?: ParagraphStyle;
  content: Block[];
}
