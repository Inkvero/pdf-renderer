// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Hyphenates 200,000 distinct words in each language with patterns and prints, as JSON, how much more heap is
// in use afterwards than before, both measured after a full garbage collection. Run with `--expose-gc` in
// a new process by the hyphenation test.
import { hyphenationPoints } from '../../src/hyphenate.ts';

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('run with --expose-gc');

const LANGS = ['de', 'en', 'tr', 'bs'];
/** A distinct word for each number: its digits written as letters after a common stem. */
const word = (n: number): string => `verwaltungs${n.toString(10).replace(/[0-9]/g, (d) => 'bcdfghklmn'[Number(d)]!)}ung`;

for (const lang of LANGS) hyphenationPoints('Betriebskostenabrechnung', lang);
gc();
const before = process.memoryUsage().heapUsed;
for (let n = 0; n < 200_000; n += 1) for (const lang of LANGS) hyphenationPoints(word(n), lang);
gc();
const after = process.memoryUsage().heapUsed;
console.log(JSON.stringify({ retained: after - before }));
