// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// With hash.ts, the only modules in src/ that import a Node built-in.
import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * The most private copies of font files held for comparison (`copiesOfLength`), newest last; past it, the
 * oldest is dropped, and the next render of its file copies and hashes it again.
 */
export const MAX_COMPARED_COPIES = 64;

/**
 * The key of each private copy hashed so far, held by the copy: gone with it. A copy is never written, so its
 * key stays its key.
 */
const keys = new WeakMap<Uint8Array, string>();

/** The copies hashed most recently, oldest first, held weakly: a copy the font memory forgets can be collected. */
let copies: WeakRef<Uint8Array>[] = [];

/** Files hashed, for tests. @internal */
export const fontKeyWork = { hashed: 0 };

/**
 * The key of a font file in a font memory: the SHA-256 of its bytes, as lower-case hex, and its length.
 * `bytes` must be a private copy that nothing writes (as `readOptions` makes them): its key is kept with it,
 * and the copy is offered to later renders by `copiesOfLength`.
 */
export function fontKey(bytes: Uint8Array): string {
  const known = keys.get(bytes);
  if (known !== undefined) return known;
  fontKeyWork.hashed += 1;
  const key = `${createHash('sha256').update(bytes).digest('hex')}:${bytes.length}`;
  keys.set(bytes, key);
  copies = copies.filter((copy) => copy.deref() !== undefined);
  copies.push(new WeakRef(bytes));
  if (copies.length > MAX_COMPARED_COPIES) copies.shift();
  return key;
}

/** The private copies hashed so far that are still held somewhere and have `length` bytes, newest first. */
export function copiesOfLength(length: number): Uint8Array[] {
  const found: Uint8Array[] = [];
  for (let i = copies.length - 1; i >= 0; i -= 1) {
    const copy = copies[i]!.deref();
    if (copy !== undefined && copy.length === length) found.push(copy);
  }
  return found;
}

/** Whether two arrays of the same length hold the same bytes. */
export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => timingSafeEqual(a, b);

/** The copies held for comparison and still alive, for tests. @internal */
export const comparedCopies = (): number => copies.filter((copy) => copy.deref() !== undefined).length;

/** Forgets every copy held for comparison, for tests; their keys go with them. @internal */
export function forgetCopies(): void {
  copies = [];
}
