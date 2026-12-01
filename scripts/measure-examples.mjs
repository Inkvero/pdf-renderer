// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Measures the examples with the built package, for the timings in README.md. Run by hand after
// `npm run build`: `node scripts/measure-examples.mjs`.
//
// For each example: the median time of 20 renders in one process after 3 warm-up renders, measured with
// `performance.now()` around `render`, and the peak memory (maximum resident set size) of a new process
// that renders it once. Prints the machine, the operating system and the Node version too.
import { execFileSync } from 'node:child_process';
import { cpus, release, type, version } from 'node:os';
import { fileURLToPath } from 'node:url';
import { render } from '../dist/index.mjs';
import { loadFonts } from '../examples/files.ts';

const EXAMPLES = ['letter', 'invoice', 'form'];
const WARM_UP = 3;
const RUNS = 20;

const fonts = loadFonts();
const load = async (name) => (await import(`../examples/${name}.ts`))[name]();

const cold = process.argv[2] === '--cold' ? process.argv[3] : undefined;
if (cold !== undefined) {
  const { document, assets } = await load(cold);
  await render(document, { fonts, assets });
  // Kibibytes (units of 1,024 bytes) on every platform Node supports.
  console.log(String(process.resourceUsage().maxRSS));
} else {
  const cpu = cpus();
  console.log(`${cpu[0].model}, ${cpu.length} cores; ${type()} ${release()} (${version()}); Node ${process.version}`);
  for (const name of EXAMPLES) {
    const { document, assets } = await load(name);
    let pageCount = 0;
    for (let i = 0; i < WARM_UP; i += 1) pageCount = (await render(document, { fonts, assets })).pageCount;
    const times = [];
    for (let i = 0; i < RUNS; i += 1) {
      const started = performance.now();
      await render(document, { fonts, assets });
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    const median = (times[RUNS / 2 - 1] + times[RUNS / 2]) / 2;
    const script = fileURLToPath(import.meta.url);
    const peakKb = Number(execFileSync(process.execPath, [script, '--cold', name], { encoding: 'utf8' }).trim());
    console.log(`${name}: ${pageCount} ${pageCount === 1 ? 'page' : 'pages'}, median ${median.toFixed(1)} ms of ${RUNS} warm renders, peak ${((peakKb * 1024) / 1e6).toFixed(0)} MB in a new process`);
  }
}
