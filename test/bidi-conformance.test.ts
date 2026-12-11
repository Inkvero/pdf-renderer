// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The bidirectional algorithm against the Unicode conformance files, for what this library uses: a
// left-to-right paragraph, without the overrides LRO and RLO (which are refused where text enters). The
// files in test/fixtures/unicode are the applicable cases of BidiTest.txt and BidiCharacterTest.txt of
// Unicode 18.0.0, in their original line format (see the header of each and UNICODE-LICENSE.txt).

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { lineLevels, paragraphLevels, visualOrder } from '../src/text/bidi.ts';

const read = (name: string): string[] =>
  gunzipSync(readFileSync(new URL(`./fixtures/unicode/${name}`, import.meta.url))).toString('utf8').split('\n');

/** The number of cases a file says it holds, from its `# Cases: n` line. */
const declared = (lines: string[]): number => Number(/^# Cases: (\d+)$/m.exec(lines.join('\n'))![1]);

/**
 * The applicable cases each file holds: every case with a left-to-right paragraph and without LRO or RLO.
 * Fewer or more fails the test, so no case is lost or added unnoticed.
 */
const BIDI_TEST_CASES = 176_943;
const BIDI_CHARACTER_TEST_CASES = 45_845;

/** One character of each Bidi_Class, for BidiTest.txt, which lists classes instead of characters. */
const SAMPLE: Record<string, number> = {
  L: 0x41, R: 0x5d0, AL: 0x627, EN: 0x30, ES: 0x2b, ET: 0x24, AN: 0x660, CS: 0x2c, NSM: 0x300, BN: 0xad,
  B: 0x2029, S: 0x09, WS: 0x20, ON: 0x21, LRE: 0x202a, RLE: 0x202b, PDF: 0x202c, LRI: 0x2066, RLI: 0x2067,
  FSI: 0x2068, PDI: 0x2069,
};

/**
 * Why a case fails, or null: the levels where the file gives one (`x` for a character removed by rule X9),
 * then the order of the characters that are shown. The whole text is one line.
 */
const check = (text: string, levels: string[], order: number[]): string | null => {
  const resolved = paragraphLevels().levels(text, () => {});
  const line = lineLevels(text, resolved, 0, text.length);
  for (let i = 0; i < levels.length; i += 1) {
    if (levels[i] !== 'x' && Number(levels[i]) !== line[i]) return `level of ${i} is ${line[i]}, not ${levels[i]}`;
  }
  const shown = visualOrder(line).filter((i) => levels[i] !== 'x');
  return shown.join(' ') === order.join(' ') ? null : `order ${shown.join(' ')}, not ${order.join(' ')}`;
};

describe('the bidirectional algorithm for a left-to-right paragraph', () => {
  it('passes every applicable case of BidiTest.txt', () => {
    const lines = read('BidiTest-ltr.txt.gz');
    let levels: string[] = [];
    let order: number[] = [];
    let cases = 0;
    const failures: string[] = [];
    for (const line of lines) {
      if (line.startsWith('@Levels:')) levels = line.slice(8).trim().split(/\s+/).filter(Boolean);
      else if (line.startsWith('@Reorder:')) order = line.slice(9).trim().split(/\s+/).filter(Boolean).map(Number);
      else if (line !== '' && !line.startsWith('#')) {
        const classes = line.split(';')[0]!.trim().split(' ');
        const why = check(String.fromCodePoint(...classes.map((name) => SAMPLE[name]!)), levels, order);
        if (why !== null && failures.length < 10) failures.push(`${classes.join(' ')}: ${why}`);
        cases += 1;
      }
    }
    expect(cases).toBe(declared(lines));
    expect(cases).toBe(BIDI_TEST_CASES);
    expect(failures).toEqual([]);
  }, 120_000);

  it('passes every applicable case of BidiCharacterTest.txt', () => {
    const lines = read('BidiCharacterTest-ltr.txt.gz');
    let cases = 0;
    const failures: string[] = [];
    for (const line of lines) {
      if (line === '' || line.startsWith('#')) continue;
      const [codes, direction, , levels, order] = line.split(';');
      expect(direction).toBe('0');
      const text = String.fromCodePoint(...codes!.trim().split(' ').map((hex) => parseInt(hex, 16)));
      // The levels and the order count characters; every case of the file is in the BMP.
      expect(text.length).toBe(codes!.trim().split(' ').length);
      const why = check(text, levels!.trim().split(' '), order!.trim().split(' ').filter(Boolean).map(Number));
      if (why !== null && failures.length < 10) failures.push(`${codes}: ${why}`);
      cases += 1;
    }
    expect(cases).toBe(declared(lines));
    expect(cases).toBe(BIDI_CHARACTER_TEST_CASES);
    expect(failures).toEqual([]);
  }, 120_000);
});

describe('the order of a line (rules L1 and L2)', () => {
  it('reverses from the highest level down to the lowest odd level', () => {
    expect(visualOrder([0, 0, 0])).toEqual([0, 1, 2]);
    expect(visualOrder([1, 1, 1])).toEqual([2, 1, 0]);
    expect(visualOrder([0, 1, 1, 0])).toEqual([0, 2, 1, 3]);
    expect(visualOrder([1, 2, 2, 1])).toEqual([3, 1, 2, 0]);
    expect(visualOrder([0, 1, 2, 2, 1, 0])).toEqual([0, 4, 2, 3, 1, 5]);
    expect(visualOrder([])).toEqual([]);
  });

  it('puts trailing white space and isolate characters, and separators, at the paragraph level', () => {
    const text = 'a b\u2067 \u2069\tc ';
    const levels = [1, 1, 1, 1, 1, 1, 1, 1, 1];
    expect(Array.from(lineLevels(text, levels, 0, text.length))).toEqual([1, 1, 1, 0, 0, 0, 0, 1, 0]);
    // A part of the text as a line: only its own end counts.
    expect(Array.from(lineLevels(text, levels, 0, 2))).toEqual([1, 0]);
  });

  it('calls the checkpoint once for every level of the reversal', () => {
    let calls = 0;
    visualOrder([0, 1, 2, 3], () => {
      calls += 1;
    });
    expect(calls).toBe(3);
  });
});
