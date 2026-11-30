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
}

/** Turns laid-out pages into PDF bytes. The same input must always give the same bytes. */
export interface Writer {
  write(doc: LaidOut, meta: WriterMeta): Promise<Uint8Array>;
}
