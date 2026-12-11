// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Writes two files from two files of the Unicode Character Database 13.0.0, the version of the bidirectional
// algorithm's data: ArabicShaping.txt and extracted/DerivedGeneralCategory.txt, from
// https://www.unicode.org/Public/13.0.0/ucd/.
//
//   node scripts/make-joining-table.mjs <directory with the two files>
//
// - test/fixtures/unicode/joining-13.txt: the joining type of every letter and mark of the Hebrew and Arabic blocks
//   (U+0590..06FF, U+0750..077F, U+08A0..08FF) assigned in Unicode 13, as Unicode 13 gives it. test/joining.test.ts
//   compares it, entry by entry, with the joining type the shaper gives.
// - src/text/joining.ts: the letters among them whose joining type in the shaper differs from Unicode 13's, which a
//   paragraph with right-to-left text refuses. A mark that differs stops this script: that needs a decision.
//
// The shaper's joining type is read from its behaviour: the letter between two dual-joining letters (U+0628), see
// `shaperJoining`. Each Unicode file is checked for its version line; their SHA-256 are written into both files.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArabicShaper } from 'fontkit/shapers/ArabicShaper';

const [dir] = process.argv.slice(2);
if (!dir) throw new Error('usage: node scripts/make-joining-table.mjs <directory with the Unicode 13.0.0 files>');
const TABLE = 'test/fixtures/unicode/joining-13.txt';
const OUT = 'src/text/joining.ts';
const fontkitVersion = JSON.parse(readFileSync('node_modules/fontkit/package.json', 'utf8')).version;

const read = (name) => {
  const text = readFileSync(join(dir, name), 'utf8');
  if (!text.startsWith(`# ${name.replace(/\.txt$/, '')}-13.0.0.txt`)) throw new Error(`${name} is not the 13.0.0 file`);
  return { text, sha256: createHash('sha256').update(text).digest('hex') };
};
const shaping = read('ArabicShaping.txt');
const categories = read('DerivedGeneralCategory.txt');
const category = new Map();
for (const line of categories.text.split('\n')) {
  const m = /^([0-9A-F]{4,6})(?:\.\.([0-9A-F]{4,6}))?\s*;\s*(\w+)/.exec(line);
  if (m) for (let c = parseInt(m[1], 16); c <= parseInt(m[2] ?? m[1], 16); c += 1) category.set(c, m[3]);
}
const listed = new Map();
for (const line of shaping.text.split('\n')) {
  const m = /^([0-9A-F]{4,6});[^;]*;\s*([A-Z]);/.exec(line);
  if (m) listed.set(parseInt(m[1], 16), m[2]);
}
// ArabicShaping.txt: "Those that are not explicitly listed and that are of General Category Mn, Me, or Cf have joining
// type T. All others not explicitly listed have joining type U."
const unicodeJoining = (c) => listed.get(c) ?? (['Mn', 'Me', 'Cf'].includes(category.get(c)) ? 'T' : 'U');

/** The shaper's joining type of a code point: D (or C), R, L, U or T, from the forms it gives between two U+0628. */
const font = { hasGlyphForCodePoint: () => true, glyphForCodePoint: () => ({ id: 0 }) };
const shaperJoining = (c) => {
  const glyphs = [0x0628, c, 0x0628].map((codePoint) => ({ codePoints: [codePoint], features: {} }));
  ArabicShaper.assignFeatures({ font }, glyphs);
  const [before, it, after] = glyphs.map((glyph) => glyph.features);
  if (it.medi) return 'D';
  if (it.fina) return 'R';
  if (it.init) return 'L';
  return before.init && after.fina ? 'T' : 'U';
};
// Join_Causing (C, tatweel and ZWJ) joins as a dual-joining letter does.
const same = (unicode, shaper) => (unicode === 'C' ? 'D' : unicode) === shaper;

const BLOCKS = [[0x0590, 0x06ff], [0x0750, 0x077f], [0x08a0, 0x08ff]];
const rows = [];
for (const [a, b] of BLOCKS) {
  for (let c = a; c <= b; c += 1) {
    const value = category.get(c) ?? 'Cn';
    if (/^[LM]/.test(value)) rows.push({ c, category: value, joining: unicodeJoining(c) });
  }
}
const hex = (c) => c.toString(16).toUpperCase().padStart(4, '0');
const differ = rows.filter((row) => !same(row.joining, shaperJoining(row.c)));
const marks = differ.filter((row) => row.category.startsWith('M'));
if (marks.length > 0) throw new Error(`marks whose joining differs: ${marks.map((row) => hex(row.c)).join(' ')}`);
const letters = rows.filter((row) => row.category.startsWith('L')).length;

const source = `#   ArabicShaping-13.0.0.txt          sha256 ${shaping.sha256}
#   DerivedGeneralCategory-13.0.0.txt sha256 ${categories.sha256}`;
writeFileSync(
  TABLE,
  `# The joining type of every letter and mark of the Hebrew and Arabic blocks (U+0590..06FF, U+0750..077F,
# U+08A0..08FF) assigned in Unicode 13.0.0, from the Unicode Character Database 13.0.0
# (https://www.unicode.org/Public/13.0.0/ucd/): ArabicShaping.txt, and for a code point it does not list, T for
# General_Category Mn, Me or Cf and U for any other, from extracted/DerivedGeneralCategory.txt.
# Written by scripts/make-joining-table.mjs; do not edit by hand. ${letters} letters, ${rows.length - letters} marks.
# Unicode data: Copyright (c) 1991-2020 Unicode, Inc., distributed under the Unicode License (UNICODE-LICENSE.txt).
${source}
# code point;General_Category;Joining_Type
${rows.map((row) => `${hex(row.c)};${row.category};${row.joining}`).join('\n')}
`,
);

const esc = (c) => `\\u${c.toString(16).padStart(4, '0')}`;
const ranges = [];
for (const { c } of differ) {
  const last = ranges.at(-1);
  if (last && c === last[1] + 1) last[1] = c;
  else ranges.push([c, c]);
}
const regex = ranges.length === 0 ? '/(?!)/u' : `/[${ranges.map(([a, b]) => (a === b ? esc(a) : `${esc(a)}-${esc(b)}`)).join('')}]/u`;
writeFileSync(
  OUT,
  `// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated by scripts/make-joining-table.mjs from the Unicode Character Database 13.0.0 and the shaper of fontkit
// ${fontkitVersion}; do not edit by hand. test/joining.test.ts checks it against the shaper in use.
// Unicode data: Copyright (c) 1991-2020 Unicode, Inc., distributed under the Unicode License
// (https://www.unicode.org/license.txt).
${source.replace(/^#/gm, '//')}

/**
 * The Hebrew and Arabic letters of Unicode 13 whose joining type in the shaper differs from Unicode 13's
 * (ArabicShaping.txt): the shaper would not join them as they are meant to join, so a paragraph with right-to-left
 * text refuses them. ${differ.length} code points.
 */
export const JOINING_NOT_SUPPORTED: RegExp = ${regex};
`,
);
console.log(`${TABLE}: ${letters} letters, ${rows.length - letters} marks; ${OUT}: ${differ.length} letters differ: ${differ.map((row) => hex(row.c)).join(' ')}`);
