// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { LaidOut } from './layout/items.ts';

export interface WriterMeta {
  title: string;
  author: string;
  lang: string;
  /** `YYYY-MM-DD`; written as 00:00:00 UTC of that day. */
  creationDate: string;
  /** Written as both producer and creator. */
  producer: string;
  /**
   * The document's own named text values, sorted by key, at least one when given: each written as an entry of the
   * document information dictionary and as a property in the XMP metadata. Checked by `validateDocument`.
   */
  custom?: ReadonlyArray<readonly [string, string]>;
}

/** Turns laid-out pages into PDF bytes. The same input must always give the same bytes. */
export interface Writer {
  write(doc: LaidOut, meta: WriterMeta): Promise<Uint8Array>;
}
