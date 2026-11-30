// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import type { DocumentNode, ParagraphStyle, Size, TextStyle } from '../tree.ts';

/**
 * Every style field with a value: document defaults, then the block's fields, then the inline's.
 * `lineHeight` goes to line breaking as it is, where `{ em }` is relative to the largest font size on the
 * line; `spaceAfter` in `{ em }` is relative to the block's font size (see `spaceAfterOf`).
 */
export type ResolvedStyle = Required<Omit<ParagraphStyle, 'lang' | 'features'>> & { lang: string; features: string[] };

/** A block that carries paragraph style. */
export type StyledBlock = ParagraphStyle & ({ type: 'paragraph' } | { type: 'heading'; level: 1 | 2 });

const TEXT_KEYS = ['font', 'size', 'weight', 'italic', 'color', 'lineHeight', 'features', 'lang'] as const;
const PARAGRAPH_KEYS = [...TEXT_KEYS, 'align', 'spaceAfter', 'hyphenate'] as const;

const HEADING = {
  1: { scale: 1.4, weight: 700 },
  2: { scale: 1.15, weight: 600 },
} as const;

/** Copies the style fields in `keys` that `from` sets. */
const apply = (to: ResolvedStyle, from: ParagraphStyle | undefined, keys: readonly (keyof ParagraphStyle)[]): void => {
  if (!from) return;
  const target = to as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (from[key] !== undefined) target[key] = from[key];
  }
};

/** The document's style: defaults, then `doc.style`. Throws when no font is set. */
export function documentStyle(doc: DocumentNode): ResolvedStyle {
  const font = doc.style?.font;
  if (font === undefined) {
    throw new RenderError('DOCUMENT_INVALID', 'style.font: is required', { path: 'style.font' });
  }
  const style: ResolvedStyle = {
    font,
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
  return style;
}

/** The style of a block within `base` (the style it inherits), or of an inline in that block. */
export function resolveStyle(base: ResolvedStyle, block?: StyledBlock, inline?: TextStyle): ResolvedStyle {
  const style: ResolvedStyle = { ...base };
  if (block?.type === 'heading') {
    style.size *= HEADING[block.level].scale;
    style.weight = HEADING[block.level].weight;
  }
  apply(style, block, PARAGRAPH_KEYS);
  apply(style, inline, TEXT_KEYS);
  return style;
}

/** A length in points, `{ em }` taken relative to `size`. */
export const toPoints = (length: Size, size: number): number => (typeof length === 'number' ? length : length.em * size);

/** The space after a block in points, from the block's own style. */
export const spaceAfterOf = (blockStyle: ResolvedStyle): number => toPoints(blockStyle.spaceAfter, blockStyle.size);
