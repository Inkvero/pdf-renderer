// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Writes test/fixtures/rtl-forms-hb.txt.gz: for 5,000 generated words, 4,000 Arabic and 1,000 Hebrew, each shaped
// whole by HarfBuzz in the Noto Sans font of its script, Regular and Bold, the joining form of every letter (Arabic)
// and how many glyphs are drawn: with an advance (letters) and without (marks and the dots a font draws apart). The
// test that reads it compares the renderer with these; they come from `hb-shape` alone, never from this library,
// which this script does not import. Run from the repository root with HarfBuzz's `hb-shape` on the PATH:
//
//   node scripts/make-arabic-forms-fixture.mjs
//
// The words are wider than those of arabic-shapes-hb.txt.gz: letters of Arabic, Persian, Urdu, Kurdish, Pashto and
// Sindhi, every lam-alef, tatweel runs, the common and the Quranic marks, superscript alef, maddah and hamza; Hebrew
// letters, points and cantillation; and the characters that draw nothing (ZWNJ, ZWJ, RLM, ALM, ZWSP, soft hyphen,
// word joiner, empty isolate pairs) at the start, inside and at the end of words. Every word keeps one direction
// (no Latin, digit, LRM or embedding in it), so that it is shaped as one piece.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const SEED = 20261211;
const ARABIC = 4000;
const HEBREW = 1000;
const FONTS = {
  arab: { R: 'test/fonts/NotoSansArabic-Regular.ttf', B: 'test/fonts/NotoSansArabic-Bold.ttf' },
  hebr: { R: 'test/fonts/NotoSansHebrew-Regular.ttf', B: 'test/fonts/NotoSansHebrew-Bold.ttf' },
};
const OUT = 'test/fixtures/rtl-forms-hb.txt.gz';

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
const next = random(SEED);
const pick = (list) => list[Math.floor(next() * list.length)];
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCodePoint(a + i));

const AR_LETTERS = [
  ...range(0x621, 0x63a), ...range(0x641, 0x64a),
  ...'\u067e\u0686\u0698\u06a9\u06af\u06cc', // Persian
  ...'\u0679\u0688\u0691\u06ba\u06be\u06c1\u06c3\u06d2\u06d3', // Urdu
  ...'\u06b5\u06b6\u06c6\u06ce\u06d5\u0695\u06a4\u06c7', // Kurdish
  ...'\u067c\u0681\u0685\u0689\u0693\u0696\u069a\u06ab\u06bc\u06cd\u06d0', // Pashto
  ...'\u067a\u067b\u067d\u067f\u0680\u0683\u0684\u0687\u068a\u068c\u068d\u068e\u068f\u0699\u06a6\u06b3\u06b1\u06bb', // Sindhi
  ...'\u0622\u0623\u0625\u0671\u0672\u0673', // alef forms
];
const ALEFS = [...'\u0622\u0623\u0625\u0627\u0671\u0672\u0673\u0675'];
const COMMON_MARKS = [...'\u064b\u064c\u064d\u064e\u064f\u0650\u0651\u0652\u0670\u0653\u0654\u0655'];
const QURANIC = [...range(0x656, 0x65f), ...range(0x6d6, 0x6dc), ...range(0x6df, 0x6e4), '\u06e7', '\u06e8', ...range(0x6ea, 0x6ed)];
const HE_LETTERS = range(0x5d0, 0x5ea);
const HE_POINTS = [...range(0x5b0, 0x5bd), '\u05bf', '\u05c1', '\u05c2', '\u05c4', '\u05c5', '\u05c7'];
const HE_CANTILLATION = range(0x591, 0x5af);
// Characters that draw nothing and keep the word in one direction.
const NOT_DRAWN = ['\u200c', '\u200d', '\u200f', '\u061c', '\u200b', '\u00ad', '\u2060', '\u2066\u2069', '\u2067\u2069', '\u2068\u2069'];
const HE_NOT_DRAWN = NOT_DRAWN.filter((ch) => ch !== '\u061c');

function arabicWord() {
  const chars = [];
  if (next() < 0.15) chars.push(pick(NOT_DRAWN));
  const n = 2 + Math.floor(next() * 7);
  for (let i = 0; i < n; i += 1) {
    const k = next();
    if (k < 0.6) chars.push(pick(AR_LETTERS));
    else if (k < 0.68) chars.push('\u0644', pick(ALEFS));
    else if (k < 0.73) chars.push('\u0640'.repeat(1 + Math.floor(next() * 4)));
    else if (k < 0.9 && i > 0) chars.push(pick(NOT_DRAWN));
    else chars.push(pick(AR_LETTERS));
    const m = next();
    if (m < 0.35) chars.push(pick(next() < 0.6 ? COMMON_MARKS : QURANIC));
    if (m < 0.15) chars.push(pick(next() < 0.6 ? COMMON_MARKS : QURANIC));
    if (m < 0.05) chars.push(pick(QURANIC));
  }
  if (next() < 0.15) chars.push(pick(NOT_DRAWN));
  return chars.join('');
}
function hebrewWord() {
  const chars = [];
  if (next() < 0.15) chars.push(pick(HE_NOT_DRAWN));
  const n = 2 + Math.floor(next() * 7);
  for (let i = 0; i < n; i += 1) {
    if (next() < 0.85 || i === 0) chars.push(pick(HE_LETTERS));
    else chars.push(pick(HE_NOT_DRAWN));
    const m = next();
    if (m < 0.5) chars.push(pick(HE_POINTS));
    if (m < 0.2) chars.push(pick(HE_POINTS));
    if (m < 0.1) chars.push(pick(HE_CANTILLATION));
  }
  if (next() < 0.15) chars.push(pick(HE_NOT_DRAWN));
  return chars.join('');
}

const words = [];
for (let i = 0; i < ARABIC; i += 1) words.push({ script: 'arab', text: arabicWord() });
for (let i = 0; i < HEBREW; i += 1) words.push({ script: 'hebr', text: hebrewWord() });
// Every lam-alef, alone and between behs, with and without marks; a joiner at each edge of a word.
for (const alef of ALEFS) for (const around of ['', '\u0628']) {
  words.push({ script: 'arab', text: `${around}\u0644${alef}${around}` }, { script: 'arab', text: `${around}\u0644\u0651${alef}\u064e${around}` });
}
for (const word of ['\u0628', '\u0647', '\u0644', '\u0640\u0640', '\u0628\u0628', '\u0627']) {
  words.push({ script: 'arab', text: `${word}\u200d` }, { script: 'arab', text: `\u200d${word}` }, { script: 'arab', text: `\u200d${word}\u200d` }, { script: 'arab', text: `${word}\u200c` });
}

const dir = mkdtempSync(join(tmpdir(), 'rtl-forms-'));
const shaped = {};
for (const script of ['arab', 'hebr']) {
  const list = words.filter((w) => w.script === script).map((w) => w.text);
  const file = join(dir, `${script}.txt`);
  writeFileSync(file, `${list.join('\n')}\n`);
  for (const [weight, font] of Object.entries(FONTS[script])) {
    const lines = execFileSync('hb-shape', [`--script=${script}`, '--direction=rtl', '--no-clusters', font, `--text-file=${file}`], { maxBuffer: 1 << 28 }).toString().trim().split('\n');
    if (lines.length !== list.length) throw new Error(`hb-shape gave ${lines.length} lines for ${list.length} words`);
    list.forEach((text, i) => { shaped[`${script}|${weight}|${text}`] = lines[i].replace(/^\[|\]$/g, '').split('|').filter((glyph) => glyph !== 'space+0'); });
  }
}
rmSync(dir, { recursive: true });

/** The joining form of each letter glyph in the order of the text, and the counts of glyphs with and without advance. */
const summary = (glyphs) => {
  const parsed = glyphs.map((glyph) => { const m = /^(.*?)(?:@-?\d+,-?\d+)?\+(-?\d+)$/.exec(glyph); return { name: m[1], advance: Number(m[2]) }; }).reverse();
  const letters = parsed.filter((g) => g.advance !== 0);
  const forms = letters.map((g) => ({ init: 'i', medi: 'm', fina: 'f' })[/\.(init|medi|fina)\b/.exec(g.name)?.[1]] ?? 'n').join('');
  // A ligature of two marks (`uni06510650`) counts as its two marks.
  const marks = parsed.filter((g) => g.advance === 0).reduce((n, g) => n + (/^uni(0[5-6][0-9A-F]{2}){2}$/.test(g.name) ? 2 : 1), 0);
  return { forms, letters: letters.length, marks };
};
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const version = execFileSync('hb-shape', ['--version']).toString().split('\n')[0];
const header = [
  `# Joining forms and glyph counts from ${version} (hb-shape --script=arab or hebr --direction=rtl), each word shaped whole.`,
  ...Object.values(FONTS).flatMap((fonts) => Object.values(fonts).map((font) => `# ${font} sha256 ${sha256(font)}`)),
  `# ${words.length} words (seed ${SEED}), written by scripts/make-arabic-forms-fixture.mjs.`,
  '# <A Arabic, H Hebrew>;<code points, hex>;<Regular>;<Bold, or = when the same>',
  '#   each: <joining form of every letter in the order of the text: i init, m medi, f fina, n isolated (always n in',
  '#   Hebrew)>,<glyphs with an advance>,<glyphs without one, a ligature of two marks counted as two>; the zero-advance',
  '#   space glyphs of characters that are not drawn are left out.',
];
const body = words.map((word) => {
  const [r, b] = ['R', 'B'].map((weight) => { const s = summary(shaped[`${word.script}|${weight}|${word.text}`]); return `${s.forms},${s.letters},${s.marks}`; });
  return [word.script === 'arab' ? 'A' : 'H', [...word.text].map((ch) => ch.codePointAt(0).toString(16)).join(' '), r, b === r ? '=' : b].join(';');
});
const gz = gzipSync(Buffer.from(`${[...header, ...body].join('\n')}\n`), { level: 9 });
writeFileSync(OUT, gz);
console.log(`${OUT}: ${words.length} words, ${gz.length} bytes; Bold differs from Regular in ${body.filter((l) => !l.endsWith(';=')).length}`);
