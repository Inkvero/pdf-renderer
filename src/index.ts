// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import pkg from '../package.json' with { type: 'json' };

/** The version of this package. */
export const version: string = pkg.version;

export { RenderError } from './errors.ts';
export type { RenderErrorCode } from './errors.ts';
export { A4, mm } from './units.ts';
export type {
  Band,
  Block,
  Column,
  DocumentNode,
  Inline,
  PageSetup,
  ParagraphStyle,
  Size,
  TextStyle,
} from './tree.ts';
export { validateDocument } from './validate.ts';
export {
  box,
  checkbox,
  grid,
  group,
  heading,
  image,
  line,
  pageBreak,
  pageCount,
  pageNumber,
  paragraph,
  placed,
  qr,
  section,
  spacer,
  table,
  text,
} from './build.ts';
export { FontBook } from './fonts.ts';
export type { Face, FontInput } from './fonts.ts';
