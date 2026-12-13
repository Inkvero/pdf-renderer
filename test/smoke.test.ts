// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { version } from '../src/index.ts';

// The tests run with a fixed version (support/fixed-version.ts); these read the module as it is.
const actual = await vi.importActual<typeof import('../src/version.ts')>('../src/version.ts');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

describe('package', () => {
  it('takes its version from package.json and names the renderer with it', () => {
    expect(actual.version).toBe(pkg.version);
    expect(actual.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(actual.renderer).toBe(`inkvero-pdf-renderer ${pkg.version} a-2a`);
  });

  it('runs the tests as one fixed version of five characters, which the pinned bytes rest on', () => {
    expect(version).toBe('0.0.0');
  });
});
