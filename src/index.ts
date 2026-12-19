// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

export { version } from './version.ts';
export { render } from './render.ts';
export { checkAsset } from './check.ts';
export { createTextChecker } from './check-text.ts';
export { clearMemory } from './memory.ts';
export { fontLookups } from './fonts.ts';
export type { TextChecker } from './check-text.ts';
export type { Limits, RenderOptions, RenderResult } from './render.ts';
export { RenderError } from './errors.ts';
export type { CharacterRefusal, RefusedFeature, RenderErrorCode } from './errors.ts';
export { A4, mm } from './units.ts';
export type {
  AutoShrink,
  Band,
  Block,
  Column,
  TableRules,
  DocumentNode,
  Inline,
  Inset,
  PageSetup,
  ParagraphStyle,
  Size,
  TextStyle,
} from './tree.ts';
export { validateDocument } from './validate.ts';
export {
  beside,
  box,
  checkbox,
  choices,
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
export type { FontInput } from './fonts.ts';
