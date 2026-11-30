// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { DocumentNode, ParagraphStyle, Size, TextStyle } from '../tree.ts';

/** Every style field with a value: document defaults, then the block's fields, then the inline's. */
export interface ResolvedStyle {
  font: string;
  size: number;
  weight: 400 | 600 | 700;
  italic: boolean;
  color: string;
  /** Passed to line breaking, where `{ em }` is relative to the largest font size on the line. */
  lineHeight: Size;
  align: 'left' | 'right' | 'center';
  /** In points, `{ em }` resolved against the block's font size. */
  spaceAfter: number;
  hyphenate: boolean;
  features: string[];
  lang: string;
}

/** A block that carries paragraph style. */
export type StyledBlock = ParagraphStyle & ({ type: 'paragraph' } | { type: 'heading'; level: 1 | 2 });

type Unresolved = Omit<ResolvedStyle, 'spaceAfter' | 'font'> & { font?: string; spaceAfter: Size };

const TEXT_KEYS = ['font', 'size', 'weight', 'italic', 'color', 'lineHeight', 'features', 'lang'] as const;
const PARAGRAPH_KEYS = [...TEXT_KEYS, 'align', 'spaceAfter', 'hyphenate'] as const;

const HEADING = {
  1: { scale: 1.4, weight: 700 },
  2: { scale: 1.15, weight: 600 },
} as const;

/** Copies the style fields in `keys` that `from` sets. */
const apply = (to: Unresolved, from: ParagraphStyle | undefined, keys: readonly (keyof ParagraphStyle)[]): void => {
  if (!from) return;
  const target = to as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (from[key] !== undefined) target[key] = from[key];
  }
};

/** The style of the document, of a block in it, or of an inline in that block. */
export function resolveStyle(doc: DocumentNode, block?: StyledBlock, inline?: TextStyle): ResolvedStyle {
  const style: Unresolved = {
    size: 10,
    weight: 400,
    italic: false,
    color: '#000000',
    lineHeight: { em: 1.4 },
    align: 'left',
    spaceAfter: { em: 1 },
    hyphenate: false,
    features: [],
    lang: doc.meta.lang,
  };
  apply(style, doc.style, PARAGRAPH_KEYS);
  const { font } = style;
  if (font === undefined) {
    throw new RenderError('DOCUMENT_INVALID', 'style.font: is required', { path: 'style.font' });
  }
  if (block?.type === 'heading') {
    style.size *= HEADING[block.level].scale;
    style.weight = HEADING[block.level].weight;
  }
  apply(style, block, PARAGRAPH_KEYS);
  const blockSize = style.size;
  apply(style, inline, TEXT_KEYS);
  const { spaceAfter } = style;
  return {
    ...style,
    font: style.font ?? font,
    spaceAfter: typeof spaceAfter === 'number' ? spaceAfter : spaceAfter.em * blockSize,
  };
}
