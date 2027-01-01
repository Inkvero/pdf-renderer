// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/** Points (at most 14,400), or relative to the font size (`em` at most 100). */
export type Size = number | { em: number };

/**
 * Padding in points, each from 0 to 14,400: one number for all four sides, or `x` for the left and right and `y`
 * for the top and bottom.
 */
export type Inset = number | { x: number; y: number };

export interface TextStyle {
  font?: string;
  /** In points, from 0.1 to 2,000. */
  size?: number;
  weight?: 400 | 600 | 700;
  italic?: boolean;
  /** `#rrggbb` */
  color?: string;
  features?: string[];
  /** A language tag such as `de-AT` or `en`: 2 or 3 letters, then parts of 1 to 8 letters or digits joined by hyphens. */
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

/**
 * How the `auto` columns of a table or grid are narrowed when their widths do not fit beside the fixed columns and
 * the gutters. `'proportional'`: all of them by one factor. `'fair'`: a column no wider than an equal share of the
 * room keeps its width, and the others share what is left equally.
 */
export type AutoShrink = 'proportional' | 'fair';

export type Column = ({ width: number } | { fr: number } | { auto: true; maxWidth?: number }) & {
  align?: 'left' | 'right' | 'center';
};

/** The lines of a table: under every row, and with `vertical` between columns, with `frame` around it. */
export interface TableRules {
  width: number;
  color: string;
  vertical?: boolean;
  frame?: boolean;
}

export type Block =
  | ({ type: 'heading'; level: 1 | 2; content: Inline[] } & ParagraphStyle)
  | ({ type: 'paragraph'; content: Inline[] } & ParagraphStyle)
  | {
      type: 'table';
      columns: Column[];
      header?: Block[][];
      rows: Block[][];
      rules?: boolean | TableRules;
      inset?: Inset;
      gutter?: number;
      keepLastRows?: number;
      /** How `auto` columns that do not fit are narrowed; see `AutoShrink`. Default `'proportional'`. */
      autoShrink?: AutoShrink;
      /**
       * A row that does not fit the space left on a page continues on the next one; the body cells then hold
       * text only (paragraphs, headings and groups of them). Default `false`.
       */
      splitRows?: boolean;
    }
  | {
      type: 'grid';
      columns: Column[];
      cells: Block[][];
      gutter?: number;
      /** Between adjacent rows, in points; none before the first row or after the last. Default `0`. */
      rowGap?: number;
      /** How `auto` columns that do not fit are narrowed; see `AutoShrink`. Default `'proportional'`. */
      autoShrink?: AutoShrink;
    }
  | { type: 'box'; content: Block[]; stroke?: { width: number; color: string }; radius?: number; inset?: Inset }
  | { type: 'line'; width?: number; thickness?: number; color?: string }
  | {
      type: 'checkbox';
      size?: number;
      checked?: boolean;
      label?: Inline[];
      /** From the square to the label, in points. Default: half the size. */
      gap?: number;
      /**
       * How far the bottom edge of the square sits below the first baseline of the label, in points, from 0 to
       * the size. Default `0`: on the baseline. The block grows when the square reaches below the label.
       */
      drop?: number;
      /** The stroke width of the square, in points, greater than 0 and at most 10. Default `0.5`. */
      thickness?: number;
      /** The stroke width of the cross of a checked square, in points, greater than 0 and at most 10. Default: `thickness`. */
      markThickness?: number;
    }
  | {
      type: 'choices';
      /** 1 to 100 squares with their labels, placed left to right and wrapped onto new lines like words. */
      items: { label: Inline[]; checked?: boolean }[];
      /** The side of each square, in points. Default `mm(4)`. */
      size?: number;
      /** From a square to its label, in points. Default: half the size. */
      gap?: number;
      /** Between the items of a line, in points. Default: the size. */
      spacing?: number;
      /** Between lines, in points. Default `0`. */
      rowGap?: number;
      /**
       * How far the bottom edge of each square sits below the first baseline of its label, in points, from 0 to
       * the size. Default `0`: on the baseline. A line grows when a square reaches below its labels.
       */
      drop?: number;
      /** The stroke width of each square, in points, greater than 0 and at most 10. Default `0.5`. */
      thickness?: number;
      /** The stroke width of the cross of a checked square, in points, greater than 0 and at most 10. Default: `thickness`. */
      markThickness?: number;
    }
  | {
      type: 'image';
      asset: string;
      maxWidth: number;
      maxHeight: number;
      align?: 'left' | 'right' | 'center';
      /**
       * With a value the block is `maxHeight` high and the image sits at its top, middle or bottom; without
       * one the block is as high as the image.
       */
      valign?: 'top' | 'middle' | 'bottom';
      alt?: string;
      decorative?: boolean;
    }
  | {
      type: 'qr';
      payload: string;
      size: number;
      ecc?: 'L' | 'M' | 'Q' | 'H';
      /** In modules, a whole number from 0 to 100, default 4. */
      quietZone?: number;
      alt: string;
    }
  | { type: 'placed'; x: number; y: number; width: number; height: number; pages?: 'first' | 'all'; content: Block[] }
  | {
      type: 'group';
      content: Block[];
      /** `true`: on one page; `'ifFits'`: on one page when it fits on one, otherwise as if not kept. */
      keepTogether?: boolean | 'ifFits';
      keepWithNext?: boolean;
    }
  | { type: 'section'; lang?: string; content: Block[] }
  | {
      type: 'beside';
      /**
       * One block, laid out whole at the right in a column `width` wide, at the top of the page the content starts
       * on. It holds what a table or grid cell may hold; it is never split.
       */
      side: Block;
      /** The width of the side's column, in points, greater than 0. */
      width: number;
      /** From the content to the side, in points. Default `0`. */
      gap?: number;
      /**
       * Laid out in the width left of the side and the gap, and paginated like the body: the side's column stays
       * reserved, and empty after the first page, for as long as the content runs. Page breaks, sections, placed
       * blocks and other `beside` blocks are refused here.
       */
      content: Block[];
    }
  | { type: 'pageBreak' }
  | {
      type: 'spacer';
      height: number;
      /** Never dropped, not at the top of a page and not in a run kept together. Default `false`. */
      keep?: boolean;
    };

/**
 * A header or footer, laid out on every page in the width of the page body as a pagination artifact.
 * It may hold paragraphs, headings, groups, spacers, grids, boxes, lines, checkboxes, choices, images and QR codes;
 * tables, sections, page breaks and placed blocks are refused.
 */
export interface Band {
  content: Block[];
  /**
   * In points, from 0 to 14,400. For a header, the distance from the top page edge to the top of the band; for a
   * footer, from the bottom page edge to the bottom of the band. Default: 0.4 times that margin.
   */
  offset?: number;
}

export interface PageSetup {
  /** In points, from 3 to 14,400, like `height`. */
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
    /** At most 32,767 bytes as written into the PDF, like `author` and `templateVersion`. */
    title: string;
    author: string;
    lang: string;
    /** `YYYY-MM-DD`, from the year 1000 to 9999. */
    creationDate: string;
    /** Returned in the render result, not written into the PDF: give it in `custom` as well to have it in the file. */
    templateVersion?: string;
    /**
     * Named text values of your own, written into the PDF: each as an entry of the document information
     * dictionary and as a property in the XMP metadata (namespace `http://ns.adobe.com/pdfx/1.3/`, prefix `pdfx`),
     * where standard PDF readers show them. At most 32 keys; a key is 1 to 64 ASCII letters and digits, a letter
     * first, and not a standard entry (`Title`, `Author`, `Subject`, `Keywords`, `Creator`, `Producer`,
     * `CreationDate`, `ModDate`, `Trapped`, in any case); a value is 1 to 4,096 UTF-16 code units with no control
     * character, lone surrogate or noncharacter; keys and values together at most 16,384 bytes in UTF-8. Absent or
     * empty, the file is exactly as without it.
     */
    custom?: Record<string, string>;
  };
  page: PageSetup;
  /**
   * The default style of all text; `font` is required. `leading` is set here only and holds for all text of the
   * document, headers, footers and placed blocks included. `'around'` (the default): half of the extra line
   * distance lies above and half below every line, and a line's box is its full line height. `'between'`: the
   * extra line distance lies only between lines; a line's box runs from the cap height of its tallest run to its
   * baseline, so a block runs from its first cap top to its last baseline and a line fits a page when its
   * baseline fits.
   */
  style: ParagraphStyle & { font: string; leading?: 'around' | 'between' };
  content: Block[];
}
