// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The part of restructure (the decoder the font library reads tables with) that the tests of what tables hold build
// their own objects with.
declare module 'restructure' {
  export class DecodeStream {
    constructor(buffer: Uint8Array);
    pos: number;
  }
  export const uint8: unknown;
  export const uint16: unknown;
  export const uint32: unknown;
  export const fixed32: unknown;
  export class Struct {
    constructor(fields: Record<string, unknown>);
    decode(stream: unknown, parent?: unknown): Record<string, unknown>;
  }
  class ArrayT {
    constructor(type: unknown, length: unknown);
    decode(stream: unknown, parent?: unknown): unknown[];
  }
  export { ArrayT as Array };
  export class VersionedStruct {
    constructor(versionType: unknown, versions: Record<string, Record<string, unknown>>);
    decode(stream: unknown, parent?: unknown): Record<string, unknown>;
  }
  export class Pointer {
    constructor(offsetType: unknown, type: unknown, options?: { type?: string; lazy?: boolean });
    decode(stream: unknown, parent?: unknown): unknown;
  }
  export class LazyArray {
    constructor(type: unknown, length: unknown);
    decode(stream: unknown, parent?: unknown): { items: unknown[]; get(index: number): unknown; toArray(): unknown[] };
  }
}
