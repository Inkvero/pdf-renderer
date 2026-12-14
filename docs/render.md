# render and its options

```ts
render(document: DocumentNode, options: RenderOptions): Promise<RenderResult>
```

`document` is the document tree described in [document-tree.md](document-tree.md). `render` checks it at run time whatever its type says, exactly as `validateDocument` does, so JavaScript callers are checked too. In TypeScript, a tree parsed from JSON has no type yet: pass it through `validateDocument` first, which checks it and returns it as a `DocumentNode`:

```ts
const document = validateDocument(JSON.parse(await readFile('statement.json', 'utf8')));
const result = await render(document, { fonts });
```

`options` is a plain object with the fields below (type `RenderOptions`); any other key, symbol and non-enumerable keys included, is refused with `DOCUMENT_INVALID` and the path `options.<key>` (a symbol is named as `Symbol(description)`), so a misspelt option cannot be ignored silently. Every problem in the options is reported with a path that starts with `options.`, for example `options.fonts[0].data`, `options.fallbackFonts[1]`, `options.assets.logo.data`, `options.limits.maxPages`, `options.timeoutMs` or `options.signal`.

## Options

| Field | Type | Description |
| --- | --- | --- |
| `fonts` | `FontInput[]`, required | The font faces the text uses, each `{ family, weight, style, data }`: `family` a name of your choice, used as `font` in styles; `weight` `400`, `600` or `700`; `style` `'normal'` or `'italic'`; `data` the bytes of a static TrueType or OpenType file as a `Uint8Array` (a Node `Buffer` works). At most 64. Variable fonts and font collections are refused, and so is the same family, weight and style twice. |
| `fallbackFonts` | `string[]`, optional | Families of `fonts`, in order, to draw a character from when the font of its text has no glyph for it. At most 8, none twice; each needs a face of weight `400` and style `'normal'`, and every face of such a family needs a space character. See [Fallback fonts](#fallback-fonts). |
| `assets` | object, optional | The images that `image` blocks name, each `name: { type, data }`: `type` `'png'` or `'svg'`, `data` the file's bytes as a `Uint8Array`. At most 256. Every asset passed is checked, used or not. Which files are accepted: [limits.md](limits.md#png). |
| `limits` | `Partial<Limits>`, optional | Changes to the default limits, for example `{ maxPages: 20 }`. See [limits.md](limits.md#limits). |
| `timeoutMs` | number, optional | A time limit in milliseconds, a finite number greater than 0. Past it, the render rejects with `TIMEOUT`. It measures wall time: renders running at the same time share one thread, so each one's time limit also counts the turns the others take (see [limits.md](limits.md#time-limit-and-abort)). |
| `signal` | `AbortSignal`, optional | Aborting it stops the render with `ABORTED`; an already aborted signal stops it before any work. |
| `rememberFonts` | boolean, optional | Default `true`: the render may use fonts parsed by earlier renders in the same process and keep the fonts it parses for later ones. `false` parses every font from its bytes and keeps nothing. Anything but `true`, `false` or absent is `DOCUMENT_INVALID`. The result is the same bytes either way. See [Fonts kept across renders](#fonts-kept-across-renders). |

The options, the fonts and the assets are read once, at the start of a render, and the bytes are copied; changing them afterwards has no effect on the render.

## Fonts kept across renders

Reading a font file costs more than setting a short document in it: on a one-page form, most of the time went to parsing the fonts. So a render keeps the fonts it parses, and later renders in the same process with the same font files skip that work (measured on an Apple M2 on a busy machine: a one-page form in about 35 to 60 ms instead of about 95 to 140 ms; a form of over 100 pages about as before, since there the time goes to setting the text).

- A font is found again by its bytes: the SHA-256 of the file and its length, never its family or the array it came in. The same file passed in a new `Uint8Array` or a `Buffer` is found; two different files with the same family, weight and style are never taken for each other.
- What is kept is the font file (the render's own copy of the bytes) and the tables parsed from it. Nothing of a document is kept: each render gets its own font objects on top of the shared tables, with the glyphs and layouts it makes for itself, so a result never depends on what was rendered before or at the same time.
- The bound is on the font files: at most 64 files and 16,000,000 bytes of them, the fonts of two renders at the default `maxInputBytes`; past either bound, the font used least recently is forgotten, and a single file larger than the bound is not kept. The parsed tables come on top of the files. For ordinary text fonts they are small: five fonts of 2.3 MB of files held about 2 MB in all after a document of over 100 pages. Fonts with large layout tables hold more: 32 such fonts of 7.8 MB of files held about 32 MB in all, about three times the files in tables. So in the worst case measured the memory holds up to about 16 MB of files and about 50 MB of tables.
- Only static TrueType and OpenType files are kept; other formats (WOFF, WOFF2) are parsed in every render.
- A font is kept once it is accepted for a render. A file refused when it is read (not a font, a collection, a variable font) is read and refused again in every render with the same error. A file that is broken deeper, in a table that is read only when it is first used, is kept, and fails in every render exactly where it fails without the memory: a table that cannot be read is not kept. Limits count as without the memory: `maxShapedCharacters` counts the same characters in a later render as in the first.
- A render that fails, times out or is aborted leaves the kept fonts as they were.
- Pass `rememberFonts: false` to parse the fonts of that render alone and keep nothing; renders with and without it can run side by side.

What a caller can notice: memory that stays after the render, within the bound above; and the time of a render, which is shorter when the same font files were used recently in the same process. So the time of a render shows whether a font file was used recently; a server that renders for several tenants and treats that as sensitive can pass `rememberFonts: false`. For the same reason a time limit (`timeoutMs`) can be met or missed depending on earlier renders. Each worker thread, and each copy of the package loaded in a process, has a memory of its own.

## Fallback fonts

Text is drawn in the font its style names. With `fallbackFonts`, a character that font has no glyph for is drawn from the first fallback family that has one:

```ts
const result = await render(document, {
  fonts: [...inter, { family: 'Symbols', weight: 400, style: 'normal', data: symbols }],
  fallbackFonts: ['Symbols'],
});
```

- The order of a character's fonts is: the face of its text, then each fallback family in the order given. From a fallback family the face of the same weight and style is taken, or, when the family has none, its face of weight 400 and style normal. Weight and style are never synthesised.
- The choice is made for each character. Neighbouring characters in the same face are drawn together, so text that needs no fallback is measured, broken into lines and drawn exactly as without the option: a document in which no character falls back has the same bytes, and a fallback font that is never used is not embedded.
- A combining mark stays in the face of the character before it when that face has it and both are in the same text (the same string or `text(...)` of the content). Soft hyphens, the zero-width characters U+200B, U+200C, U+200D and U+2060, and newlines have no glyph and stay where the character before them is. The variation selectors U+FE0E and U+FE0F are removed from a text before any of this (see [the document tree](document-tree.md)), so `☑️` (U+2611 U+FE0F) is drawn from a fallback font exactly as `☑` is.
- A space or a no-break space is drawn in the font of the text whenever that font has it, also next to or between characters drawn in a fallback font, so a sentence with a symbol in it and a row of symbols separated by spaces have the spacing of the text font. Only a text whose font has no space character takes the space from the face of the character before it (every face of a fallback family has a space).
- A character that no face in the order has still fails with `MISSING_GLYPH`; `font` in its details is the face of the text, not a fallback face.
- Page numbers and page counts are always drawn in the face of their text.
- No hyphen is added at a line break after a character from a fallback face that has no hyphen-minus (U+002D), as many symbol fonts have none. A soft hyphen there is still a place to break, and the line then ends without a hyphen; hyphenation offers no break there.
- A character from a fallback font sits on the baseline of its line with its own font's shapes: it may look lighter, heavier or wider than its neighbours. There is no kerning between characters of different fonts. A line takes its ascent, descent and cap height from the face its text's style names, at the run's size, also for a character drawn from a fallback font (a Hebrew or Arabic stretch included), so a fallback glyph never moves its line or the lines after it. A fallback glyph taller than the face of the text may reach into the space above the line; the line keeps its place. A line of only fallback characters is as tall as a line in the face of the text, also when the fallback font is smaller. A larger run in the face of the text, or a run whose style names another font, still counts for its line as before.
- A document that is mainly Hebrew or Arabic should name a face for that script as the font of its text. Where the script comes from a fallback face, its lines take the metrics of the face of the text, and tall letters and marks may reach into the space above the line.
- Cost: every stretch of text in one font is shaped and drawn by itself. Measured with Inter as the font of the text and DejaVu Sans Mono as the fallback, text with fallback characters took about as long as the same text all in Inter: a form of 60 lines with three check boxes each 111 ms against 116 ms, a table of 100 rows with a check box in one column 225 ms against 220 ms, 300 one-line paragraphs with nine check boxes or stars each about 0.46 to 0.48 s against 0.43 to 0.62 s. The cost stays linear in the text; `maxItems` bounds the number of stretches and `timeoutMs` the time, as for every render.
- A change of face ends an item: `ab☐cd` with the box from a fallback font is three items against `maxItems`, where `abcd` is one. The texts of one paragraph or heading are cut at most `maxItems` times; more is `LIMIT_EXCEEDED` with `{ limit: 'maxItems' }` before the paragraph is laid out. Where a paragraph both passes this bound and holds a character that fails with `MISSING_GLYPH`, either error may be the one reported.
- A fallback font supplies only these characters: those of the Latin, Greek and Cyrillic scripts, those that belong to no script (symbols, punctuation, digits, arrows, box drawing and the like) and combining marks that take the script of their base; and, in a paragraph with [right-to-left text](document-tree.md#right-to-left-text), Hebrew and Arabic. Not among them: the characters of every other script (Thai, Lao, the Indic scripts, Hangul, Han and so on), the other right-to-left scripts, and every character that is ignored when it cannot be shown: the byte order mark and the variation selectors other than U+FE0E and U+FE0F (those two are removed before, see above). The direction characters of right-to-left text are not drawn at all.
- In a paragraph without Hebrew or Arabic, a text (one string or one `text(...)` of the content) is drawn with fallback fonts only when all its characters are of that list. A text that holds any other character is drawn as without the option, all of it in its own font: when that font lacks the character, the render fails with `MISSING_GLYPH` for it, though a fallback font has it; when that font has it, the text still gets no fallback, so another character of the same text that the font lacks fails with `MISSING_GLYPH` too. The reason: a text cut into stretches would be shaped stretch by stretch, by whatever each stretch begins with. In a paragraph with Hebrew or Arabic every stretch is shaped with its own script and direction, so each character there gets its font by itself, under the same list.
- A Hebrew or Arabic stretch in one style is drawn in one font, the first of the order that has all its letters and marks; what a stretch is, and what is reported when no font has them all, is under [Right-to-left text](document-tree.md#right-to-left-text). Bold or italic right-to-left text is drawn from the fallback family's face of the same weight and style; when the family has none, from its face of weight 400 and style normal, as for any fallback character: register the bold face of the fallback family if bold text should look bold.

### Characters refused by rule

Some characters are refused in text that is drawn whatever glyphs the fonts have for them, with or without fallback fonts: `MISSING_GLYPH` as for a character no font has, with `details.reason` naming the rule (type `CharacterRefusal`). A `MISSING_GLYPH` without `reason` is a character that no font used for it has.

| `reason` | Raised for |
| --- | --- |
| `direction override` | The overrides LRO (U+202D) and RLO (U+202E), in a paragraph with [right-to-left text](document-tree.md#right-to-left-text), where text is reordered: they make a line show other text than it holds. `details` are `path` (the block), `char` and `reason`. |
| `presentation form` | A presentation form of Hebrew or Arabic (U+FB1D to U+FDFF, U+FE70 to U+FEFC) in such a paragraph: a letter already shaped, which would be shaped again. `details` as above. |
| `script not accepted` | A character of a right-to-left script other than Hebrew and Arabic (Syriac, Thaana, N'Ko, Samaritan and the others) in such a paragraph. `details` as above. |
| `not in Unicode 13` | A Hebrew or Arabic character assigned after Unicode 13, the version of the data the bidirectional algorithm uses, in such a paragraph. `details` as above. |
| `joining not supported` | A Hebrew or Arabic letter of Unicode 13 that the shaper does not join as Unicode 13 says it joins, in such a paragraph: today U+08BE to U+08C7, which the shaper's data predates and would draw unjoined. `details` as above. |
| `private use` | A private-use character: U+E000 to U+F8FF, U+F0000 to U+FFFFD and U+100000 to U+10FFFD. It has no meaning but what a font gives it (icon fonts put their symbols there, and pasted text keeps them), and a PDF/A file that draws one without a replacement text fails validation; a glyph the font uses for another character as well would make that character read back wrongly. Refused even where the font of the text maps it, as Inter maps several hundred: `details` are `char`, `font` (the face of the text) and `reason`. |

A style, not a character, is refused in one more case: in a paragraph with [right-to-left text](document-tree.md#right-to-left-text), a change of style inside a Hebrew or Arabic word is `DOCUMENT_INVALID` with `details` `{ path }`, the path of the inline that begins after the change, and the character there named in the message.

Which error comes first in a paragraph with right-to-left text: a character refused by its rules (`direction override`, `presentation form`, `script not accepted`, `not in Unicode 13`, `joining not supported`); then, inline by inline, a face that is not registered (`DOCUMENT_INVALID`) and a character that no font it may come from has (`MISSING_GLYPH`); then a change of style inside a word; a private-use character (`private use`) that the font of its text maps is reported only after all of these, when the lines are laid out; one that this font does not map is reported where it stands, inline by inline, with the characters no font has (`MISSING_GLYPH` with reason `private use`). Other paragraphs report their errors in the order of earlier releases.

The rule applies wherever text is drawn: paragraphs, headings, table cells, labels of checkboxes and choices, headers, footers and placed blocks. The title, the author and alt texts are not drawn and may hold such characters. A text that holds one is drawn as one that holds a character a fallback font may not supply: it is not cut for fallback fonts. In a paragraph without right-to-left text, without fallback fonts, the first character of a text that is refused or missing is the one reported; with them, as for other characters outside the list above, the refused character is reported before an earlier character of the same text that a fallback font may supply (a box or an emoji, for example, whether or not a font has it); an earlier character outside that list is still reported first. In a paragraph with [right-to-left text](document-tree.md#right-to-left-text), where Hebrew and Arabic may come from fallback fonts as well, a character that no font may draw is reported in the order of the text, with or without fallback fonts; a private-use character that the font of its text does not map is reported among them, in that order, and one that this font maps only after them, when the lines are laid out (see which error comes first, above).

What is refused, with `DOCUMENT_INVALID` and the path `options.fallbackFonts` or `options.fallbackFonts[i]`: a value that is not an array, more than 8 entries (checked before any entry is read), an entry that is not a string, a family named twice, a family with no registered font, a family without a face of weight 400 and style normal, and a family with a face that has no space character.

Loading a PNG and an SVG and using them in `image` blocks:

```ts
const assets = { stamp: { type: 'png' as const, data: await readFile('stamp.png') }, logo: { type: 'svg' as const, data: await readFile('logo.svg') } };
const content = [image({ asset: 'logo', maxWidth: mm(30), maxHeight: mm(15), decorative: true }), image({ asset: 'stamp', maxWidth: mm(25), maxHeight: mm(25), alt: 'Stamp of the office' })];
const result = await render({ ...document, content }, { fonts, assets });
```

## Result

The type of the result is `RenderResult`.

| Field | Type | Description |
| --- | --- | --- |
| `pdf` | `Uint8Array` | The PDF file. |
| `sha256` | string | The SHA-256 of `pdf`, lower-case hex. |
| `pageCount` | number | The number of pages. |
| `renderer` | string | The name, version and conformance level of the renderer, for example `inkvero-pdf-renderer 0.1.0 a-2a`; also written into the file as its producer. |
| `templateVersion` | string, optional | `meta.templateVersion` of the document, when it has one. |

When something is wrong, `render` rejects with a `RenderError` instead, and never with another kind of error: anything else thrown inside a render is a defect and is reported as `RenderError` with the code `INTERNAL`. The codes and their `details` are listed in [limits.md](limits.md#errors).

## checkAsset

```ts
checkAsset(data: Uint8Array, options?: { maxImagePixels?: number; timeoutMs?: number; signal?: AbortSignal }): Promise<{ kind: 'png' | 'svg'; width: number; height: number }>
```

Checks one PNG or SVG file the way `render` checks an asset, without a document: for example when a logo is uploaded, to tell at once whether it can be printed. A file that starts with the PNG signature is read as PNG, anything else as SVG. It runs the same reader as `render`, with the same bounds and checkpoints.

It resolves with the kind and the size: in pixels for a PNG, in the drawing's own units for an SVG (its view box, or else its `width` and `height`), which give the aspect ratio of the image block.

It rejects only with a `RenderError`, the one `render` gives for the same bytes and options:

| Code | When | `details` |
| --- | --- | --- |
| `ASSET_INVALID` | The file is outside the accepted PNG or SVG subset, or over `maxImagePixels`. | `asset` (always `'asset'`), `reason`, and `feature` for an SVG refused for a filter, live text or a blend mode. The reasons are listed in [limits.md](limits.md#png). |
| `TIMEOUT`, `ABORTED` | Past `timeoutMs`, or the signal was aborted; the messages say `the check took longer than ... ms` and `the check was aborted`. | as for `render` |
| `DOCUMENT_INVALID` | `options` is not a plain object, has another key, or a value outside its range; `data` is not a `Uint8Array`. | `path`: `options`, `options.<key>` or `data` |
| `LIMIT_EXCEEDED` | The file alone is past a limit `render` applies to the whole input with its defaults: more than 8,000,000 bytes (`maxInputBytes`), or, with `maxImagePixels` raised, a PNG over `maxDocumentImagePixels`. | `limit` and `value` |
| `INTERNAL` | A defect, as for `render`. | `cause` |

| Option | Type | Description |
| --- | --- | --- |
| `maxImagePixels` | number, optional | As the limit of the same name of `render`: a whole number of at least 0, 4,194,304 by default. |
| `timeoutMs` | number, optional | As for `render`. |
| `signal` | `AbortSignal`, optional | As for `render`. |

What it does not find, because it depends on the document: a drawing too large or too small for the image block that places it, and the limits of the whole document, such as `maxPathSegments`, `maxGradients`, `maxItems` and `maxPages`. [limits.md](limits.md#checking-an-asset-before-a-render) lists them. A file `checkAsset` accepts may still be refused by every render at the default limits when it alone has more than 250,000 path segments or needs more than `maxItems`.

```ts
try {
  const { kind, width, height } = await checkAsset(upload, { timeoutMs: 2_000 });
} catch (error) {
  if (error instanceof RenderError && error.code === 'ASSET_INVALID') {
    // error.details.reason says why; error.details.feature is 'filter', 'text' or 'blend-mode' for those three causes.
  }
}
```

## Other exports

- `checkAsset(data, options)` checks a PNG or SVG file as `render` checks an asset (see above).
- `validateDocument(tree)` checks a document tree the way `render` does before layout, and returns it or throws `RenderError('DOCUMENT_INVALID', ...)` with the `path` of the first problem.
- `version` is the version of the package, for example `'0.1.0'`.
- `A4` and `mm(n)` are the A4 page size in points and a conversion from millimetres to points.
- The builders (`heading`, `paragraph`, `table`, ...) and the types of the document tree are described in [document-tree.md](document-tree.md).

The exported types are `RenderOptions`, `RenderResult`, `Limits`, `FontInput`, `RenderErrorCode`, `RefusedFeature` (the values of `details.feature`), `CharacterRefusal` (the values of `details.reason` of a `MISSING_GLYPH`) and, for the document tree, `DocumentNode`, `Block`, `Inline`, `PageSetup`, `Band`, `ParagraphStyle`, `TextStyle`, `Column`, `Inset`, `Size` and `AutoShrink`.
