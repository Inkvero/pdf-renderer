// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { render } from '../src/index.ts';
import { basicFixture } from './support/fixtures.ts';

const script = fileURLToPath(new URL('./support/print-hash.ts', import.meta.url));
// Node strips types by default from 22.18 on; earlier 22.x releases need the flag.
const flags = process.features.typescript ? ['--no-warnings'] : ['--no-warnings', '--experimental-strip-types'];

/** Runs the script in a fresh Node process (which strips the TypeScript types itself) and returns its output. */
const hashInNewProcess = (): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(process.execPath, [...flags, script], { encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stderr}`));
      else resolve(stdout.trim());
    });
  });

describe('determinism', () => {
  it('gives the same sha256 in two separate processes as in this one', { timeout: 60_000 }, async () => {
    const [first, second] = await Promise.all([hashInNewProcess(), hashInNewProcess()]);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
    const { document, fonts } = basicFixture();
    expect((await render(document, { fonts })).sha256).toBe(first);
  });
});
