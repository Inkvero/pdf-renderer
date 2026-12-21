# fontkit 3.0.0 lookups (copied and changed source)

Parts of the OpenType layout code of [fontkit](https://github.com/foliojs/fontkit) 3.0.0 by Devon Govett, under the
MIT License (`LICENSE.txt` beside this file, copied byte for byte from the npm package `fontkit@3.0.0`,
`https://registry.npmjs.org/fontkit/-/fontkit-3.0.0.tgz`, integrity
`sha512-sjSkmtEw6RYJcvEbd+LHHLp2HFDaXdAia2RTbaGcBu/5QaDhxz35249eH9G07E0PzrtlkPF9FYXHF6YXxcAa1w==`; SHA-256 of the
licence file `cf22b8198f0886a8d4626121579114f23141070e1fceab02ab3c1c361e163440`). This library uses them to lay out
text faster, with exactly the glyphs and positions fontkit gives.

## What is copied, and what is changed

`lookups.ts` holds, in TypeScript:

- **The loop of `OTProcessor.applyLookups`** (fontkit's `src/opentype/OTProcessor.js`), line for line, with one
  change: a lookup is tried at a glyph only if one of its subtables' first coverage holds that glyph. For every GSUB
  lookup type (1 to 8) and GPOS type (1 to 9), fontkit's `applyLookup` first looks the current glyph up in one
  coverage and returns `false`, having changed nothing, when it is not there; so skipping those glyphs gives the same
  result. fontkit offers every glyph to every lookup, and most lookups of a font with rich features (contextual
  alternates, kerning) reject most glyphs after a linear search of their coverage. The first coverages of a lookup are
  kept as a bitmap over the glyphs of the font. A chaining context of format 3 looks at its backtrack coverages
  before its first input coverage: it gets a bitmap only when each of them is a table, so that skipping a glyph can
  never skip an error fontkit would raise. A lookup with a subtable whose first coverage cannot be told (another
  coverage format, a missing table) has no bitmap and is tried at every glyph, as in fontkit.
- **`OTProcessor.lookupsForFeatures`**, fontkit's own function, with its result remembered by language system (a
  table object of the font), variation, feature tags and exclusions, which is all it reads.
- **`OTProcessor.getClassID`** for a class definition of format 2: fontkit's loop over the ranges is kept as an array
  over the glyph range, filled so that the first range holding a glyph gives its class, as in the loop. A glyph past
  the array is looked up by fontkit's loop. fontkit's glyph objects look up the classes of the font's `GDEF` table
  through `OTProcessor.prototype`, which this code does not change; those lookups stay fontkit's.
- **`CmapProcessor.lookup`** (fontkit's `src/CmapProcessor.js`), fontkit's own function, with the glyph of each code
  point below U+10000 without a variation selector remembered in a table of 65,536 entries for each character map
  subtable.

`counted.ts` holds, in TypeScript, fontkit's own functions changed only to count the work they do and to check it:

- **`GSUBProcessor.applyLookup` and `GPOSProcessor.applyLookup`** (fontkit's `src/opentype/GSUBProcessor.js` and
  `GPOSProcessor.js`), case for case. Each step they take over the run, each glyph they put in it and each distance
  between a mark and its base is counted before it is taken; the glyphs of a multiple substitution are counted before
  they are made. In GPOS, the fall-through from a pair adjustment of an unknown format to the cursive attachment is
  written as a call of the same code.
- **`OTProcessor.applyLookupList`**, with its depth of nesting counted, a step for each record and each subtable,
  and the width of a mark filtering set counted before fontkit makes the set.
- **`OTProcessor.coverageIndex`** and **`OTProcessor.match`**, with the glyphs and ranges each search looks at counted.
- **`OTProcessor.applyChainingContext`**, unchanged but for a check before each backtrack it copies.

The counts go to a meter of the render (`src/text/shaping-meter.ts`), which also ticks the render's clock. Within one try of a lookup (its subtables tried at one glyph by the loop of `applyLookups`, with the lookups they call), the steps are added up and given to the meter when the try ends, or as soon as they pass 4,096 (`PIECE_STEPS`): a piece of more than 4,096 steps is counted at once, before the work it counts where it comes first. A piece whose size the tables give (the glyphs or ranges of a coverage, the pairs of a pair set, the backtrack of a chaining context) and which is larger than 4,096 is checked against the bound and the clock, with the sum so far, before it runs; its exact count is added when it is done. Anything else the meter checks (glyphs, mark sets and distances, nesting) is checked after the steps before it are counted. A try that ends in an error leaves its sum behind; the next pass begins with none. The copied
functions call fontkit's for the rest (`applyContext`, `applyPositionValue`, `applyAnchor`,
`getAnchor` and the matching of sequences); like the functions above, their code is checked to be 3.0.0's before any
copy is put in place, and the copy stands aside otherwise.

`apple-ligature.ts` holds **`AATMorxProcessor.processLigature`** (fontkit's `src/aat/AATMorxProcessor.js`), the step
of a ligature subtable of Apple's layout table (`morx`), line for line, changed only to count, inside its loop, the
characters each component puts in front of those already gathered, with those gathered. It is put on the processor of a
font object only where fontkit's own function and `getProcessor` are 3.0.0's code (`FONTKIT_APPLE_CODE` in
`src/text/shaping-meter.ts`); elsewhere fontkit's own step runs, and the characters it gathers are counted as it reads
them.

Nothing else of fontkit is copied. The original functions are called for everything the changes do not cover. Like
the other copied sources, this directory is not linted (`.oxlintrc.json`); it is type-checked with the rest.

## The bounds of the tables

No table is made before its cost is counted, from records fontkit has already read, and only when it fits:

| | Bound |
| --- | --- |
| Tables of one font file | 1,048,576 bytes |
| Range-width steps of one font file (filters and class arrays together) | 1,048,576 |
| Remembered lookup lists of one font file | 64 |
| Tables of all font files | 8,388,608 bytes |

A bitmap costs the glyph count / 8 bytes, a class array 2 bytes a glyph of its range, a lookup list 64 bytes an
entry, a character map table 131,072 bytes, and every table 512 bytes more for the objects that hold it. Each range
counts its width in steps, clamped to the glyph count and at least 1; a glyph listed in a coverage counts 1. Counting
stops as soon as a bound is passed, and steps counted for a table that is then refused stay counted. Past a bound,
that table is not made and not tried again for that file: the lookup has no bitmap, the class definition keeps
fontkit's loop, no further lookup list is remembered, the code point is looked up as fontkit does. A font past a
bound is laid out at fontkit's speed with fontkit's result.

Nothing is decoded ahead of fontkit: a lookup's bitmap is made when that lookup first runs, from the subtables fontkit
decoded with the lookup; a class array at the first look-up in that class definition; a character map table at the
first look-up in that subtable. The one value read before fontkit may read it is the glyph count, taken from the two
bytes of the `maxp` table that hold it.

## How it is installed

`installFasterLookups` in `src/fonts.ts` puts these methods on the font objects that a render's font book makes, as
own properties, never on fontkit's classes: every other font object, and every other user of fontkit in the process,
is left as it was. fontkit makes a font object's layout engine (with its GSUB and GPOS processors) and its character
map processor once, when they are first used; the font object gets a getter of its own for each, which lets fontkit
make it, keeps it as the same property fontkit makes, and then puts the methods on it.

The tables hang off fontkit's table objects of the parse they were made for. A font file the font memory keeps
(`rememberFonts`) keeps them with it across renders; a parse made for one render gives them back when that render
ends, however it ends. Each render's font book holds the parses it uses until the render ends, and the font memory
holds the files it keeps; a parse's tables leave the bound of all files once neither holds it.

Only `render` installs them. The font book of a text checker (`createTextChecker`), which lives as long as the caller
keeps the checker, and a font book made directly, use fontkit as it is.

## When it stands aside

fontkit has no version it can be asked for at run time, so its code is what is checked: the copied code is used only
where the installed fontkit's code is the code it was copied from. Before anything is installed, every fontkit function
these methods replace or rely on (listed in `FONTKIT_LOOKUP_CODE` in `src/fonts.ts`) must have the source text of
fontkit 3.0.0, and must be found on fontkit's classes, not on the object. For any other version, a fontkit rewritten by
a bundler or minifier, or a function replaced in the process, that part is not installed and fontkit runs as it is.
Each part is checked on its own: the GSUB and GPOS processors of a font object's layout engine together, and its
character map processor. A fontkit whose GPOS code is not the expected one, but whose character map code is, keeps
the faster character map and runs its OpenType lookups as they are (`test/lookup-tables.test.ts` shows this with a
replaced method). Each function is read once per process.

`fontLookups()` (in `src/fonts.ts`, exported by the package) makes the same checks on a small font of its own, with a
character map and GSUB and GPOS tables, and tells whether every part would get the copied code: `{ fast: true }`, or
`{ fast: false, reason }` with `'version'` when a function checked has other source text, `'shape'` when one is not
found on fontkit's classes (or is on the object), a processor is not of its font or fontkit makes none; `'version'`
when both. `test/font-lookups.test.ts` fakes each case.

## Updating

fontkit is pinned exactly. On a new release of fontkit: read the changes to the functions above and to
`GSUBProcessor.applyLookup` and `GPOSProcessor.applyLookup` (the first check of every lookup type), apply them here,
and replace the entries of `FONTKIT_LOOKUP_CODE` with those of the new release's functions (`fingerprint` in
`src/fonts.ts`, of each function's source text). `test/lookup-tables.test.ts` compares the glyphs, code points and
positions of every test font with and without these methods, and checks the bounds. Once a released fontkit filters
lookups by their first glyph itself, this copy can be removed.
