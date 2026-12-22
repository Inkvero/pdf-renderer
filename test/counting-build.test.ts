// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The published build has no counting mode: an object set as `globalThis.__fontCounts`, or one on `Object.prototype`,
// changes nothing in what a render gives or refuses, and nothing is written into it. A build of its own, in a new
// process, so the test does not depend on `dist`.

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gposOfManyReads } from './support/font-build.ts';
import { withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./support/counts-global.mjs', import.meta.url));

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 20 }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout)));
  });

describe('the published build', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'inkvero-counts-'));
    await run(join(root, 'node_modules/.bin/tsdown'), ['--out-dir', join(dir, 'dist'), '--log-level', 'error']);
    await symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
  }, 120_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('has no counting mode, whatever is set as __fontCounts', { timeout: 120_000 }, async () => {
    const built = join(dir, 'dist/index.mjs');
    expect(await readFile(built, 'utf8')).not.toContain('__fontCounts');
    // A font past the limit on reads of a table.
    const font = join(dir, 'font.ttf');
    await writeFile(font, withTable(loadFont('Inter-Regular.ttf'), 'GPOS', gposOfManyReads(40, 1_000)));
    const { results, written } = JSON.parse((await run(process.execPath, [script, built, font])).trim().split('\n').pop()!) as {
      results: { sha256: string; error: string | null }[];
      written: number[];
    };
    expect(results[0]!.error).toContain('its tables refer to the same data too often');
    expect(results[1]).toStrictEqual(results[0]);
    expect(results[2]).toStrictEqual(results[0]);
    expect(written).toStrictEqual([0, 0]);
  });
});
