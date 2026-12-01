// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import type { FontInput } from '../../src/fonts.ts';
import type { DocumentNode } from '../../src/tree.ts';
import basic from '../fixtures/basic.json' with { type: 'json' };

/** Reads a font from `test/fonts`. */
export const loadFont = (file: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`../fonts/${file}`, import.meta.url)));

interface Fixture {
  fonts: (Omit<FontInput, 'data'> & { file: string })[];
  document: unknown;
}

/** A fixture from `test/fixtures` with its fonts loaded, ready for `render`. */
const load = (fixture: Fixture): { document: DocumentNode; fonts: FontInput[] } => ({
  document: structuredClone(fixture.document) as DocumentNode,
  fonts: fixture.fonts.map(({ file, ...font }) => ({ ...font, data: loadFont(file) })),
});

/** One heading level 1, two paragraphs (the second in English), one heading level 2. */
export const basicFixture = (): { document: DocumentNode; fonts: FontInput[] } => load(basic as Fixture);
