// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// With hash.ts, the only modules in src/ that import a Node built-in.
import { createHash } from 'node:crypto';

/** The key of a font file in a font memory: the SHA-256 of its bytes, as lower-case hex, and its length. */
export function fontKey(bytes: Uint8Array): string {
  return `${createHash('sha256').update(bytes).digest('hex')}:${bytes.length}`;
}
