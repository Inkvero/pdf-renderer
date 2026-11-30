// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The parts of hyphen 1.14 that this package uses (hyphen ships no types of its own).
declare module 'hyphen/hyphen.js' {
  export interface HyphenatorOptions {
    hyphenChar?: string;
    html?: boolean;
    minWordLength?: number;
  }

  /** Without `async: true` the returned function is synchronous. */
  export default function createHyphenator(
    patterns: unknown,
    options?: HyphenatorOptions,
  ): (text: string) => string;
}

declare module 'hyphen/patterns/*' {
  const patterns: unknown;
  export default patterns;
}
