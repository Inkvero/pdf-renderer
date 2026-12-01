// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The part of pngjs 7 that the tests use to read rasterised pages (pngjs ships no types of its own).
declare module 'pngjs' {
  export const PNG: {
    sync: {
      /** Decodes a PNG to 8-bit RGBA pixels, row by row. */
      read(data: Buffer): { width: number; height: number; data: Uint8Array };
    };
  };
}
