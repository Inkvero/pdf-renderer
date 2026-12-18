// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The faster lookups in the built package: a build of its own, installed as npm and as pnpm lay a package and its
// dependencies out (fontkit a plain folder beside it, or a folder of its own reached through links), renders a letter
// in a new process, and the font objects it laid text out with have them; with fontkit's code changed, none has
// them, and the PDF is the same. The package's `fontLookups()` says which, asked before the render or only after it.

import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./support/built-lookups.mjs', import.meta.url));

interface Report {
  fontkit: string;
  fonts: number;
  installed: number;
  /** What `fontLookups()` answered before the render (asked with `first` only) and after it. */
  before?: unknown;
  after: unknown;
  sha256: string;
}

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 20 }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout)));
  });
const report = async (directory: string, ...flags: ('off' | 'first')[]): Promise<Report> =>
  JSON.parse((await run(process.execPath, [script, directory, ...flags])).trim().split('\n').pop()!) as Report;

describe('the faster lookups in the built package', () => {
  let dir: string;
  let npm: string;
  let pnpm: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'inkvero-lookups-'));
    const build = join(dir, 'build');
    await run(join(root, 'node_modules/.bin/tsdown'), ['--out-dir', build, '--log-level', 'error']);
    const manifest = await readFile(join(root, 'package.json'), 'utf8');
    const { name, version, dependencies } = JSON.parse(manifest) as { name: string; version: string; dependencies: Record<string, string> };
    const own = join(root, 'node_modules');
    /** The package as it is published: its manifest and its build. */
    const place = async (at: string): Promise<void> => {
      await mkdir(at, { recursive: true });
      await writeFile(join(at, 'package.json'), manifest);
      await cp(build, join(at, 'dist'), { recursive: true });
    };
    const link = async (target: string, at: string): Promise<void> => {
      await mkdir(join(at, '..'), { recursive: true });
      await symlink(target, at, 'dir');
    };

    // npm: every dependency in node_modules beside the package (here linked to the ones npm installed).
    npm = join(dir, 'npm/node_modules', name);
    await place(npm);
    for (const dependency of Object.keys(dependencies)) await link(join(own, dependency), join(dir, 'npm/node_modules', dependency));

    // pnpm: the package and fontkit each in a folder of their own under .pnpm, their dependencies linked beside them.
    const store = join(dir, 'pnpm/node_modules/.pnpm');
    const packageFolder = join(store, `${name.replace('/', '+')}@${version}/node_modules`);
    const fontkitFolder = join(store, `fontkit@${dependencies.fontkit}/node_modules`);
    await place(join(packageFolder, name));
    await cp(join(own, 'fontkit'), join(fontkitFolder, 'fontkit'), { recursive: true });
    const fontkitDependencies = (JSON.parse(await readFile(join(own, 'fontkit/package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies;
    for (const dependency of Object.keys(fontkitDependencies)) await link(join(own, dependency), join(fontkitFolder, dependency));
    for (const dependency of Object.keys(dependencies)) {
      await link(dependency === 'fontkit' ? join(fontkitFolder, 'fontkit') : join(own, dependency), join(packageFolder, dependency));
    }
    pnpm = join(dir, 'pnpm/node_modules', name);
    await link(join(packageFolder, name), pnpm);
  }, 120_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('are on with fontkit as npm installs it, and as pnpm does, with the same bytes; off with its code changed; as fontLookups says', { timeout: 120_000 }, async () => {
    const asNpm = await report(npm, 'first');
    const asPnpm = await report(pnpm);
    const changed = await report(npm, 'off');
    const changedFirst = await report(npm, 'off', 'first');
    // fontkit was reached where each layout puts it.
    expect(asNpm.fontkit.startsWith(join(root, 'node_modules/fontkit'))).toBe(true);
    expect(asPnpm.fontkit).toContain(join('.pnpm', 'fontkit@'));
    // The two faces, and the copies the writer draws with when it lays text out itself.
    for (const on of [asNpm, asPnpm]) {
      expect(on.fonts).toBeGreaterThanOrEqual(2);
      expect(on.installed).toBe(on.fonts);
    }
    expect(changed.fonts).toBeGreaterThanOrEqual(2);
    expect(changed.installed).toBe(0);
    expect(asPnpm.sha256).toBe(asNpm.sha256);
    expect(changed.sha256).toBe(asNpm.sha256);
    // fontLookups gives the same answer asked first, in a new process, as asked after a render.
    const on = { fast: true };
    const off = { fast: false, reason: 'version' };
    expect([asNpm.before, asNpm.after, asPnpm.after]).toStrictEqual([on, on, on]);
    expect([changedFirst.before, changedFirst.after, changed.after]).toStrictEqual([off, off, off]);
    expect(changedFirst.installed).toBe(0);
    expect(changedFirst.sha256).toBe(asNpm.sha256);
  });
});
