// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/** A4 page size in points. */
export const A4: { width: 595.28; height: 841.89 } = { width: 595.28, height: 841.89 };

/**
 * Rounding slack when comparing lengths, in points: a length that passes another by no more than this is
 * taken to fit, as a sum and a difference of the same lengths can round apart.
 */
export const EPSILON = 1e-6;

/** Converts millimetres to points. */
export function mm(n: number): number {
  return (n * 72) / 25.4;
}
