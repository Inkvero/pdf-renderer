// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Writes test/fixtures/arabic-shapes-hb.txt.gz: the glyphs HarfBuzz draws for 6,000 generated Arabic words, each
// shaped whole in Noto Sans Arabic Regular and Bold, and 1,000 two-word phrases made of them. The test that reads
// it compares the renderer with these glyphs; the expected values come from `hb-shape` alone, never from this
// library, which this script does not import. Run from the repository root with HarfBuzz's `hb-shape` on the PATH:
//
//   node scripts/make-arabic-shapes-fixture.mjs
//
// The words: letters of every joining type (Arabic, Persian and Urdu), every lam-alef, combining marks, and the
// characters that are not drawn but steer shaping or line breaking (ZWNJ, ZWJ, tatweel, RLM, ALM, an empty isolate
// pair, ZWSP, soft hyphen, word joiner), drawn by a seeded generator so the file can be made again.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const WORDS = 6000;
const PHRASES = 1000;
const SEED = 314159;
const FONTS = { R: 'test/fonts/NotoSansArabic-Regular.ttf', B: 'test/fonts/NotoSansArabic-Bold.ttf' };
const OUT = 'test/fixtures/arabic-shapes-hb.txt.gz';

const random = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const DUAL = [...'\u0628\u062a\u062b\u062c\u062d\u062e\u0633\u0634\u0635\u0636\u0637\u0638\u0639\u063a\u0641\u0642\u0643\u0644\u0645\u0646\u0647\u064a\u0626\u0649', ...'\u067e\u0686\u06a9\u06af\u06cc\u0679\u06c1\u06be\u0642'];
const RIGHT = [...'\u0627\u0623\u0625\u0622\u062f\u0630\u0631\u0632\u0648\u0624\u0629', ...'\u0698\u0688\u0691\u06d2\u06c0\u06d5\u0671'];
const NONE = ['\u0621'];
const MARKS = [...'\u064b\u064c\u064d\u064e\u064f\u0650\u0651\u0652\u0654\u0655\u0670\u0653'];
const OTHER = ['\u200c', '\u200d', '\u0640', '\u200f', '\u061c', '\u2067\u2069', '\u200b', '\u00ad', '\u2060'];

/** The words. Each draw is kept as it was first made (cuts and styles are drawn too), so the words stay the same. */
function generate() {
  const next = random(SEED);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const words = [];
  for (let n = 0; n < WORDS; n += 1) {
    const chars = [];
    const length = 2 + Math.floor(next() * 7);
    for (let i = 0; i < length; i += 1) {
      const r = next();
      if (r < 0.45) chars.push(pick(DUAL));
      else if (r < 0.7) chars.push(pick(RIGHT));
      else if (r < 0.75) chars.push(pick(NONE));
      else if (r < 0.8) chars.push('\u0644', pick(['\u0627', '\u0623', '\u0625', '\u0622']));
      else if (r < 0.92 && i > 0 && i < length - 1) chars.push(...pick(OTHER));
      else chars.push(pick(DUAL));
      const m = next();
      if (m < 0.3) chars.push(pick(MARKS));
      if (m < 0.12) chars.push(pick(MARKS));
      if (m < 0.04) chars.push(pick(MARKS));
    }
    // Draws that once chose cuts and styles: kept so that the words do not change.
    const cuts = new Set();
    const k = 1 + Math.floor(next() * 4);
    for (let c = 0; c < k; c += 1) cuts.add(1 + Math.floor(next() * (chars.length - 1)));
    if (next() < 0.3) {
      chars.forEach((ch, i) => {
        if (i > 0 && /\p{M}/u.test(ch) && next() < 0.8) {
          cuts.add(i);
          if (i + 1 < chars.length) cuts.add(i + 1);
        }
      });
    }
    for (let p = 0; p <= [...cuts].filter((c) => c > 0 && c < chars.length).length; p += 1) next();
    words.push({ text: chars.join(''), font: next() < 0.75 ? 'I' : 'N' });
  }
  return words;
}

const words = generate();
const dir = mkdtempSync(join(tmpdir(), 'arabic-shapes-'));
const file = join(dir, 'words.txt');
writeFileSync(file, `${words.map((word) => word.text).join('\n')}\n`);
const glyphs = {};
for (const [weight, font] of Object.entries(FONTS)) {
  const lines = execFileSync('hb-shape', ['--script=arab', '--direction=rtl', '--no-clusters', font, `--text-file=${file}`], { maxBuffer: 1 << 28 })
    .toString()
    .trim()
    .split('\n');
  if (lines.length !== WORDS) throw new Error(`hb-shape gave ${lines.length} lines for ${WORDS} words`);
  // The zero-advance space glyphs HarfBuzz puts in place of characters that are not drawn are left out.
  glyphs[weight] = lines.map((line) => line.replace(/^\[|\]$/g, '').split('|').filter((glyph) => glyph !== 'space+0').join('|'));
}
rmSync(dir, { recursive: true });

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const version = execFileSync('hb-shape', ['--version']).toString().split('\n')[0];
const header = [
  `# Glyphs drawn by ${version} (hb-shape --script=arab --direction=rtl), each word shaped whole.`,
  `# ${FONTS.R} sha256 ${sha256(FONTS.R)}`,
  `# ${FONTS.B} sha256 ${sha256(FONTS.B)}`,
  `# ${WORDS} words (seed ${SEED}) and ${PHRASES} phrases, written by scripts/make-arabic-shapes-fixture.mjs.`,
  '# W;<code points, hex>;<paragraph font: I Inter, N Noto Sans Arabic>;<Regular>;<Bold, or = when the same>',
  '#   glyphs in the order drawn, left to right: name, @x,y offset when not zero, +advance, in font units;',
  '#   the zero-advance glyphs of characters that are not drawn are left out.',
  '# P;<first word>;<second word>;<styles of the two: B bold, R regular>',
  '#   the first word, a space and the second word, the style changing at the space; each word is drawn as on',
  '#   its own line in its own weight, the first on the right.',
];
const body = words.map((word, i) => ['W', [...word.text].map((ch) => ch.codePointAt(0).toString(16)).join(' '), word.font, glyphs.R[i], glyphs.B[i] === glyphs.R[i] ? '=' : glyphs.B[i]].join(';'));
const phrases = Array.from({ length: PHRASES }, (_, k) => `P;${2 * k};${2 * k + 1};${k < PHRASES / 2 ? 'B R' : 'R B'}`);
const gz = gzipSync(Buffer.from(`${[...header, ...body, ...phrases].join('\n')}\n`), { level: 9 });
writeFileSync(OUT, gz);
console.log(`${OUT}: ${WORDS} words, ${PHRASES} phrases, ${gz.length} bytes`);
