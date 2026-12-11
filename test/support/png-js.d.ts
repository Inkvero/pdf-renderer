// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The part of png-js (the PNG decoder pdfkit uses) that the tests use to split images as pdfkit does.
declare module 'png-js' {
  export default class PNG {
    constructor(data: Uint8Array);
    readonly bits: number;
    readonly colors: number;
    readonly interlaceMethod: number;
    readonly hasAlphaChannel: boolean;
    readonly transparency: { indexed?: number[] };
    /** The pixels, unfiltered; a palette image gives its indices. */
    decodePixelsSync(): Uint8Array;
  }
}
