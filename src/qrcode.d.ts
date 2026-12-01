// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The pure core of qrcode 1.5 that builds the module matrix; its entry point (canvas, PNG and file
// output) is never imported. The package ships no types of its own.
declare module 'qrcode/lib/core/qrcode.js' {
  export interface BitMatrix {
    /** Modules per side, without a quiet zone. */
    size: number;
    /** Truthy for a dark module. */
    get(row: number, col: number): number | boolean;
  }

  /** Throws when the text does not fit a QR code at the level. */
  export function create(text: string, options: { errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H' }): { modules: BitMatrix };
}
