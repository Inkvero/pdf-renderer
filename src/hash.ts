// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The only module in src/ that imports a Node built-in.
import { createHash } from 'node:crypto';

/** SHA-256 of `bytes` as lower-case hex. */
export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
