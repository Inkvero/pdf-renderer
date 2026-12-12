// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { Block, Inline, ParagraphStyle, TextStyle } from './tree.ts';

type Of<T extends Block['type']> = Extract<Block, { type: T }>;
type Opts<T extends Block['type']> = Omit<Of<T>, 'type'>;

/** A heading of level 1 or 2. */
export function heading(level: 1 | 2, content: Inline[], style: ParagraphStyle = {}): Of<'heading'> {
  return { type: 'heading', level, content, ...style };
}

export function paragraph(content: Inline[], style: ParagraphStyle = {}): Of<'paragraph'> {
  return { type: 'paragraph', content, ...style };
}

export function table(opts: Opts<'table'>): Of<'table'> {
  return { type: 'table', ...opts };
}

export function grid(opts: Opts<'grid'>): Of<'grid'> {
  return { type: 'grid', ...opts };
}

export function box(content: Block[], opts: Omit<Opts<'box'>, 'content'> = {}): Of<'box'> {
  return { type: 'box', content, ...opts };
}

export function line(opts: Opts<'line'> = {}): Of<'line'> {
  return { type: 'line', ...opts };
}

export function checkbox(opts: Opts<'checkbox'> = {}): Of<'checkbox'> {
  return { type: 'checkbox', ...opts };
}

/** Squares with labels, placed left to right and wrapped onto new lines like words. */
export function choices(opts: Opts<'choices'>): Of<'choices'> {
  return { type: 'choices', ...opts };
}

export function image(opts: Opts<'image'>): Of<'image'> {
  return { type: 'image', ...opts };
}

export function qr(opts: Opts<'qr'>): Of<'qr'> {
  return { type: 'qr', ...opts };
}

export function placed(opts: Opts<'placed'>): Of<'placed'> {
  return { type: 'placed', ...opts };
}

export function group(content: Block[], opts: Omit<Opts<'group'>, 'content'> = {}): Of<'group'> {
  return { type: 'group', content, ...opts };
}

export function section(content: Block[], opts: Omit<Opts<'section'>, 'content'> = {}): Of<'section'> {
  return { type: 'section', content, ...opts };
}

/**
 * Content beside one fixed block on the right: the content runs over as many pages as it needs in the width left
 * of the side, the side stands at the top of its first page, and what follows starts below the taller of the two.
 */
export function beside(opts: Opts<'beside'>): Of<'beside'> {
  return { type: 'beside', ...opts };
}

export function pageBreak(): Of<'pageBreak'> {
  return { type: 'pageBreak' };
}

/** Empty space; with `keep: true` it is never dropped, not even at the top of a page. */
export function spacer(height: number, opts: Omit<Opts<'spacer'>, 'height'> = {}): Of<'spacer'> {
  return { type: 'spacer', height, ...opts };
}

/** A styled run of text for use inside `content`. */
export function text(value: string, style: TextStyle = {}): { text: string } & TextStyle {
  return { text: value, ...style };
}

export function pageNumber(): { pageNumber: true } {
  return { pageNumber: true };
}

export function pageCount(): { pageCount: true } {
  return { pageCount: true };
}
