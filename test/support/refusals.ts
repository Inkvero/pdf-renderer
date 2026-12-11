// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'vitest';
import type { CharacterRefusal } from '../../src/text/faces.ts';

/**
 * The one expectation for a refused character: its code and the fixed shape of its details (the path, the
 * character as `U+XXXX`, a reason from the fixed list). A change of the code is one edit here.
 */
export function expectRefusedCharacter(error: unknown, path: string, char: string, reason: CharacterRefusal): void {
  expect(error).toMatchObject({ code: 'MISSING_GLYPH' });
  expect((error as { details: unknown }).details).toEqual({ path, char, reason });
  expect((error as Error).message).toContain(char);
}
