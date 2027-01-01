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
| `rememberText` | boolean, optional | Default `false`: the render shapes all its text itself. `true`: the render may use texts shaped by earlier renders with `rememberText: true` in the same process, and keep the texts it shapes for later ones; this keeps the text of the documents in memory. Needs `rememberFonts` (the default). Anything but `true`, `false` or absent is `DOCUMENT_INVALID`. The result is the same bytes either way. Asking for it costs the first document of a process a little (the font library's code is checked once, and that document's texts are recorded); from the second on, documents that share text with earlier ones render faster when that text fits in the memory. `createTextChecker` refuses it, as it refuses `assets`: a checker shapes no text. See [Texts kept across renders](#texts-kept-across-renders). |
| `rememberPictures` | boolean, optional | Default `false`: the render reads, checks and compresses its PNG assets itself. `true`: the render may use PNG files read by earlier renders with `rememberPictures: true` in the same process, found by their bytes, and keep the ones it reads for later ones; this keeps the pictures of the documents in memory, at most 8 files and 32,000,000 bytes. Anything but `true`, `false` or absent is `DOCUMENT_INVALID`. The result is the same bytes either way. `createTextChecker` refuses it, as it refuses `assets`: a checker reads no picture. See [Pictures kept across renders](#pictures-kept-across-renders). |
| `maxImageResolution` | number, optional | The most pixels per inch a PNG picture is embedded with, a whole number from 72 to 1,200, for example `300`. Default: none, and every PNG is embedded with all its pixels. With it, a PNG drawn smaller than its pixels need is embedded with the pixels its widest drawing needs at that resolution; its drawn size does not change. Anything else is `DOCUMENT_INVALID`. `createTextChecker` refuses it, as it refuses `assets`. See [Picture resolution](#picture-resolution). |

The options, the fonts and the assets are read once, at the start of a render, and the bytes are copied; changing them afterwards has no effect on the render.

## Fonts kept across renders

Reading a font file costs more than setting a short document in it: on a one-page form, most of the time went to parsing the fonts. So a render keeps the fonts it parses, and later renders in the same process with the same font files skip that work (measured on an Apple M2 on a busy machine: a one-page form in about 35 to 60 ms instead of about 95 to 140 ms; a form of over 100 pages about as before, since there the time goes to setting the text).

- A font is found again by its bytes: the SHA-256 of the file and its length, never its family or the array it came in. The same file passed in a new `Uint8Array` or a `Buffer` is found; two different files with the same family, weight and style are never taken for each other.
- A render compares each font file it is given byte for byte with the copies earlier renders made of the files they hashed for the memory, while those copies are still held; when one is equal, the render uses that copy, and the file is neither copied nor hashed again. Up to 64 such copies are held for the comparison, weakly: a copy the memory forgets can be freed. The bytes used are always those the array held when the render read its options: an array changed after a render, during one or between two that run side by side is read as it is then, with the same limits and errors as before.
- What is kept is the font file (the render's own copy of the bytes) and the tables parsed from it. Nothing of a document is kept: each render gets its own font objects on top of the shared tables, with the glyphs and layouts it makes for itself, so a result never depends on what was rendered before or at the same time.
- The bound is on the font files: at most 64 files and 16,000,000 bytes of them, the fonts of two renders at the default `maxInputBytes`; past either bound, the font used least recently is forgotten, and a single file larger than the bound is not kept. The parsed tables come on top of the files, and are bounded too: past 256,000,000 bytes counted for what was read of the kept fonts (the counted memory of each font, as for `maxFontTables`), the font used least recently is forgotten, after each render. For ordinary text fonts they are small: five fonts of 2.3 MB of files held about 2 MB in all after a document of over 100 pages. Fonts with large layout tables hold more: 32 such fonts of 7.8 MB of files held about 32 MB in all, about three times the files in tables. So in the worst case measured the memory holds up to about 16 MB of files and about 50 MB of tables.
- Static TrueType and OpenType files are kept, and so are WOFF files: a WOFF file is unpacked once, and counted in the bound above by the size of the file it unpacks to. WOFF2 files are not read, and colour fonts (with `COLR` and `CPAL` tables) are refused (see [limits.md](limits.md#font-files)).
- With each file the render also keeps the tables that make laying out text in it faster, within the bounds listed in [limits.md](limits.md#limits); without the memory they last as long as the render. They need the font library this package depends on (fontkit) exactly as it is published: a copy of it rewritten by a bundler or a minifier, or of another version, is used as it is, without these tables, more slowly and with the same output. [`fontLookups()`](#fontlookups) tells whether they are used.
- A font is kept once it is accepted for a render. A file refused when it is read (not a font, a collection, a variable font) is read and refused again in every render with the same error. A file that is broken deeper, in a table that is read only when it is first used, is kept, and fails in every render exactly where it fails without the memory: a table that cannot be read is not kept. A font refused at one of the bounds on fonts (see [limits.md](limits.md#font-files)), including a glyph found to be outside them, is forgotten, and read again by the next render that passes it. Limits count as without the memory: `maxShapedCharacters` counts the same characters in a later render as in the first.
- A render that fails, times out or is aborted leaves the kept fonts as they were, except: a font refused at a bound on fonts is forgotten; a font whose reading the time limit or the signal stopped is forgotten; and when the tables read from the fonts of a render pass `maxFontTables`, every font of that render is forgotten.
- Pass `rememberFonts: false` to parse the fonts of that render alone and keep nothing; renders with and without it can run side by side.

What a caller can notice: memory that stays after the render, within the bound above and the bounds of the layout tables; and the time of a render, which is shorter when the same font files were used recently in the same process. So the time of a render shows whether a font file was used recently; a server that renders for several tenants and treats that as sensitive can pass `rememberFonts: false`. For the same reason a time limit (`timeoutMs`) can be met or missed depending on earlier renders. Each worker thread, and each copy of the package loaded in a process, has a memory of its own.

## Texts kept across renders

Most of the time of a render goes to shaping its text: finding the glyphs of each word and line in the font, and their positions. Documents that are much alike shape many of the same texts again: in a run of one-page letters from one sender, with the same header, footer, greetings and labels, more than half of the text each letter shapes was shaped by an earlier one. With `rememberText: true`, a render keeps the texts it shapes, and a later render with `rememberText: true` that sets the same text takes what was kept instead of shaping it again.

```ts
const result = await render(letter, { fonts, rememberText: true });
```

- A text is found again by the font file it is set in (the file as the font memory knows it, by its bytes), the OpenType features of the text that the font has, the script of a piece of text that has none of its own, and the text itself, compared exactly, character by character. A text in another file, with other features or with another script is shaped again; two different texts are never taken for each other. The size is not part of it: the same text at another size is found too.
- What is kept for each text: the text, and the glyphs and positions shaping gave for it. A text is kept once its shaping has finished, and only when its glyphs cover its characters in order, each glyph at least one (a ligature covers two or more), and its positions are whole numbers, as they are for most text in most fonts. Any other text is shaped in every render, as without the memory: for example a character drawn with several glyphs, marks put in another order, or text shaped right to left; so is a piece of a paragraph with [right-to-left text](document-tree.md#right-to-left-text) that is shaped as Hebrew or Arabic.
- Texts are kept only for font files the font memory keeps (see [Fonts kept across renders](#fonts-kept-across-renders)): with `rememberFonts: false` nothing is kept or used, and neither for a file the font memory does not keep, nor for a font with Apple's layout table (`morx`), nor for a font with a layout table (GSUB or GPOS) that lists scripts but none of the default ones (`DFLT`, `dflt`) or Latin (`latn`), since the font library then lays out a text of a script the table does not list with the script of the text before it. Like the faster font tables, the text memory needs the font library this package depends on (fontkit) exactly as it is published: with another version of it, a copy rewritten by a bundler or a minifier, or a function of it replaced in the process before the first render with `rememberText: true`, renders keep and find no texts, with the same output.
- The result is the same bytes as without it, whatever was rendered before and in whatever order, and also after a render that failed, timed out or was aborted. Limits count as without it: `maxShapedCharacters` counts a text found in the memory as if it were shaped, so a render stops at the same text either way.
- The bound: at most 4,000,000 bytes, counted as 2 bytes for each character of a text (with its font file, features and script), 4 bytes for each number of its glyphs, positions and shaping steps, and 320 bytes for each text, which covers what holds it. It is kept in two generations of half as much each: new texts go into the newer one, which becomes the older one when it is full, the older one being forgotten then, and a text found in the older one moves into the newer one. So a text not used again is forgotten once two generations of other texts have been kept after it, and a single text larger than a generation is not kept.
- A render that has kept texts filling half the bound since it last found one in the memory keeps and looks up no more texts until it ends, and shapes the rest as without the memory: its text is more than the memory holds for it, and keeping more would push out what it kept first. A later render of the same document can find the texts it kept.
- The texts are kept as they are, so the memory holds the content of earlier documents, names, addresses and other personal data included, in the memory of the process, until they are forgotten or emptied. Nothing reads them but the shaping of the same text: no error, `details`, result or function of the library holds or returns anything of a kept text. It is off unless a render asks for it, and `clearMemory({ fonts: false })` empties it (`clearMemory()` empties the fonts too), for example between the documents of two clients.

What a caller can notice: memory that stays after the render, within the bound above, until it is emptied; and the time of a render, which is shorter when its texts were shaped recently in the same process. So the time of a render can show whether another render with `rememberText: true` set the same text recently; a server that renders for several clients and treats that as sensitive leaves it off, or empties it between clients. A time limit (`timeoutMs`) can be met or missed depending on earlier renders. Each worker thread, and each copy of the package loaded in a process, has a memory of its own.

### The first renders of a process

The first renders in a new process are slower than later ones, with or without kept fonts and texts: the code is compiled while it runs, and the fonts are read on first use. A long-lived process can render one document with its fonts when it starts, so that the first real document does not pay for loading and compiling. Render it with the options the real documents use (`rememberText` included), so that what it keeps is what they use.

On a small share of a CPU (half a core, for example), the tables that make laying out text faster (see [Fonts kept across renders](#fonts-kept-across-renders)) make the documents after the first in a freshly started process somewhat slower than without them, up to about the tenth; from a few dozen documents on, the process is faster than without them. A process that needs its first real documents fast on such a share can render a few documents with its fonts when it starts.

With `rememberText: true` on such a share, the early documents of a freshly started process are slower for longer: in a run of one-page letters, the first 30 and the first 60 documents together took longer than without it, and from about 150 documents on the total was less. It pays in a long-lived process and in large runs.

## Pictures kept across renders

A PNG costs a render most when it is embedded with transparency: the writer decodes its pixels and compresses its colour and alpha again, every time. With `rememberPictures: true`, a render keeps what it read and compressed of each PNG asset, and a later render with `rememberPictures: true` in the same process that is given the same file takes that instead of reading, decoding and compressing it again. Off by default.

- A PNG is found again by its bytes: the SHA-256 of the file as the render read it, never its asset name or the array it came in. A caller who changes the bytes of an array after a render gets the new picture in the next one.
- What is kept of a file: the file to embed (the file itself, or its plain 8-bit rewrite when the writer would draw the original wrongly, see [limits.md](limits.md#png)) with its size in pixels, and the colour and alpha of its pixels as compressed for the PDF. The bound counts all three: at most 8 files and 32,000,000 bytes in all; a picture that would take more than 16 MB (16,000,000 bytes) in memory is not kept; past either bound, the file used longest ago is forgotten.
- A file is kept once a render has read it and embedded it whole. An asset that is passed but drawn by no `image` block is read and checked as without the memory, and not kept. A render that fails, times out or is aborted while it reads or embeds a PNG keeps nothing of that file; what it embedded whole before that stays kept.
- Limits and errors are as without the memory: a file found in it is checked against `maxImagePixels` with the same error, and counted against `maxDocumentImagePixels` at the same point. On a file found in it, the work of reading, decoding and compressing it is skipped, and with it the checkpoints of that work (those of reading the file and of compressing its pixels while it is embedded), so a time limit may be met where it was missed without the memory.
- The result is the same bytes, whatever was rendered before, and renders with and without `rememberPictures` can run side by side. `clearMemory()` empties it; a render under way when it is called keeps none of its pictures.
- With [`maxImageResolution`](#picture-resolution), a file the render reduces is embedded as its reduction, and that is what is kept: the reduced file and its colour and alpha as compressed, found by the file and the size in pixels it was reduced to, within the same bounds. A later render that reduces the same file to the same size takes it instead of reducing and compressing again; another size is another entry. The file as given is then not embedded, so it is not kept: a later render reads and checks it again, with the same limits and errors, before it takes the reduction.

What a caller can notice: memory that stays after the render, within the bound above, holding the pictures of earlier documents; and the time of a render, which is shorter when the same PNG was used recently in the same process. Each worker thread, and each copy of the package loaded in a process, has a memory of its own.

## Picture resolution

Pictures are often given with more pixels than their printed size needs: a signature from a tablet of 2,000 by 1,000 pixels, printed 50 mm wide, is about 1,000 pixels per inch, where 300 are enough to print it well. With `maxImageResolution`, each PNG picture is embedded with no more pixels than its drawing needs at that resolution, so the PDF is smaller and the writer has fewer pixels to compress. Off by default; without it every PDF is the same bytes as without the option.

```ts
// A delivery note signed on a tablet, with the shop's logo. The signature is 2,000 by 1,000 pixels.
const assets = {
  logo: { type: 'png' as const, data: await readFile('shop-logo.png') },
  signature: { type: 'png' as const, data: await readFile('signature.png') },
};
const content = [
  image({ asset: 'logo', maxWidth: mm(40), maxHeight: mm(20), decorative: true }),
  paragraph(['Delivered to Example Bakery, 12 Mill Lane: 4 boxes of paper cups.']),
  image({ asset: 'signature', maxWidth: mm(50), maxHeight: mm(25), alt: 'Signature of the recipient' }),
];
const result = await render({ ...deliveryNote, content }, { fonts, assets, maxImageResolution: 300 });
// The signature, drawn 50 mm wide, is embedded at 591 by 296 pixels.
```

- It takes a whole number of pixels per inch from 72 to 1,200. Anything else (`71`, `300.5`, `NaN`, `Infinity`, a string) is `DOCUMENT_INVALID` with the path `options.maxImageResolution`. It is not a limit: it never refuses a document, and `limits` does not take it.
- The size is decided after layout. Each PNG file, found by its bytes (the same bytes under two names are one file), takes the width `w` in points of its widest drawing, and a file of `W` by `H` pixels is embedded `min(W, ceil(w × r / 72))` pixels wide and `min(H, max(1, round(H × width / W)))` high, `r` being the resolution and halves rounded up. A file drawn at no more than `r` pixels per inch is embedded as without the option.
- One copy, for the widest drawing: a file drawn at 80 mm and at 40 mm is embedded once, with the pixels the 80 mm drawing needs, and the 40 mm drawing then prints at twice the resolution. Every drawing keeps the place and size it has without the option; only the pixels change.
- Each pixel of the result is the exact area average of the pixels under it, computed in whole numbers, so the result is the same bytes on every machine. With transparency the average is weighted by alpha, so a transparent ground lends no colour to the edge of a drawing. Values are averaged as they are stored: there is no colour management, and gamma, chromaticities, `sRGB` and colour profiles are ignored, as for every PNG (see [limits.md](limits.md#png)). A line narrower than a pixel of the result prints lighter and a little wider, with all its ink.
- The result is a plain 8-bit file, as for a file that is rewritten (see [limits.md](limits.md#png)): grey stays grey, a palette becomes RGB (with alpha when it has transparency), a colour key becomes alpha, 16-bit samples become 8-bit (`round(v / 257)`), and a picture without transparency gets none.
- No reduction where it would not be smaller: when the reduced file is not smaller in bytes than the file embedded without the option (the file as given, or its rewrite), that file is embedded, as without the option. Files of few colours in few bits, such as a 2-bit palette, can grow when they become RGB. A palette file whose image data holds an index beyond its palette, which is accepted and embedded as it is (see [limits.md](limits.md#png)), is embedded as given too.
- Only PNG: SVG drawings are not affected, and JPEG is not accepted as an asset.
- Limits and errors are as without the option. Every file is still checked before the layout, and `maxImagePixels` and `maxDocumentImagePixels` count the pixels of the files as given, since the drawn sizes are known only after the layout: raise `maxDocumentImagePixels` for many large pictures (twelve signatures of 2,000 by 1,000 pixels and a logo of 2,048 by 2,048 need 28,194,304). With the option, raising it costs time in proportion to those pixels and little memory (see [limits.md](limits.md#limits)). A reduction is checked against `timeoutMs` and the signal at every row of the picture.
- 300 is the value to use for signatures and thin lines: their thinnest strokes then print about as dark as from the original, and fainter at lower values.
- With [`rememberPictures`](#pictures-kept-across-renders), the reduction of a file is kept and found again by the file and its reduced size.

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
- A combining mark stays in the face of the character before it when that face has it and both are in the same text (the same string or `text(...)` of the content). Soft hyphens, the zero-width characters U+200B, U+200C, U+200D and U+2060, and line ends have no glyph and stay where the character before them is. The variation selectors U+FE0E and U+FE0F are removed from a text before any of this (see [the document tree](document-tree.md)), so `☑️` (U+2611 U+FE0F) is drawn from a fallback font exactly as `☑` is.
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
| `templateVersion` | string, optional | `meta.templateVersion` of the document, when it has one. It is not written into the file; to have it there, also give it in `meta.custom` (see [document-tree.md](document-tree.md#values-of-your-own)). |

When something is wrong, `render` rejects with a `RenderError` instead, and never with another kind of error: anything else thrown inside a render is a defect and is reported as `RenderError` with the code `INTERNAL`. The codes and their `details` are listed in [limits.md](limits.md#errors). A `LIMIT_EXCEEDED` for `maxItems`, `maxPathSegments`, `maxGradients` or `maxGradientStops` passed while the drawing of an SVG asset was counted also names that asset, in `details.asset` (see [Limits](limits.md#limits)).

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

## createTextChecker

```ts
createTextChecker(options: Omit<RenderOptions, 'assets' | 'rememberText' | 'rememberPictures' | 'maxImageResolution'>): Promise<TextChecker>

interface TextChecker {
  check(
    paragraph: Extract<Block, { type: 'paragraph' | 'heading' }>,
    options: { style: DocumentNode['style']; lang: string; signal?: AbortSignal; timeoutMs?: number },
  ): void;
}
```

Tells whether `render` would refuse the text of one paragraph or heading, and with which error, without a document and without laying anything out: for example while a person types an answer into a form, to say at once that a character cannot be printed. Make a checker once from the fonts, then call `check` for every text. The fonts are read, hashed and parsed when the checker is made, with the same refusals as `render` for them (`fonts`, `fallbackFonts`, `limits` and `rememberFonts` are read as `render` reads them, and `signal` and `timeoutMs` bound the reading of the fonts; any other key, `assets`, `rememberText`, `rememberPictures` and `maxImageResolution` included, is refused). A call to `check` is a linear scan of the text with no shaping.

`check` is synchronous. It returns when the text is accepted and throws a `RenderError` when it is not, the one `render` throws for the same text. It reports the first refusal only, as `render` does.

| Argument | Description |
| --- | --- |
| `paragraph` | The whole paragraph or heading as the document will hold it: `{ type: 'paragraph', content }` or `{ type: 'heading', level, content }`, with the typed text in place and its inlines composed as in the document (see below). Any other block type is refused at `paragraph.type`. |
| `style` | The document style, the `style` of the document (its `font` is required). A `lang` in it wins over `lang` below, as `style.lang` wins over `meta.lang` in a render. For a paragraph in a section with a language of its own, pass that language as `style.lang`: `{ ...documentStyle, lang: sectionLang }`, as a render applies the section's. |
| `lang` | The document's language, `meta.lang`. |
| `signal`, `timeoutMs` | As for `render`. Nothing yields inside one paragraph, so a check under way is stopped only by `timeoutMs`; an aborted signal is read before any work. For text or fonts you do not control, set `timeoutMs`: it bounds a check as it bounds a render, and without it a check with a damaged font can take a very long time. |

### The promise

For a paragraph checked with the same `style`, `lang`, fonts, fallback fonts (in the same order) and `maxItems` as the document that holds it, `check` throws exactly when `render` would refuse the document for that paragraph's text, with the same `code` and the same details:

| Code | `details` that are the same |
| --- | --- |
| `MISSING_GLYPH` | `char`, `reason` (present or absent), and `font` or `path` |
| `DOCUMENT_INVALID` | `path`; for a face that is not among the fonts, also `family`, `weight` and `italic` |
| `LIMIT_EXCEEDED` | `limit` and `value` |

Messages are not compared. This holds wherever the text stands: in a body paragraph or heading, a table or grid cell (fixed, fractional or `auto` columns), the label of a checkbox or of a `choices` item (pass the label as `{ type: 'paragraph', content: label }`), the four bands, and the content of sections, groups, boxes, `beside` and `placed` blocks. A page number or page count in the text is checked as `render` checks it, with its digits in the face of the text. One call covers every context, because every context lays text out through the same code.

What the caller has to pass, because the verdict depends on it:

- the whole paragraph, with its inlines composed as in the document. A character that a fallback font may not supply keeps its whole inline in the face of the inline, and the word styles of Hebrew and Arabic are checked across inlines;
- a heading as a heading: its level sets the weight 700 or 600, and that face is looked up even when its inlines set another weight;
- the document style (with the language of the section that holds the paragraph, if it has one, as its `lang`) and the document's `meta.lang`;
- the same fonts, the fallback families in the same order, and the same `maxItems`, which also bounds the pieces a paragraph is cut into.

Three points hold, and the tests hold them:

1. Equivalence in both directions for what the check covers (below): when the check passes, a render of a document with that paragraph, the same fonts, style and language does not refuse it for its text, and when the check throws, `render` throws the same code and `char`. The differences listed below are the only exceptions.
2. The fallback order is applied as in `render`, including characters that are never taken from a fallback (the default-ignorable ones) and characters drawn from a symbols fallback.
3. The weight and the italic select the face as in `render`, from the document style and the paragraph as built.

### What it does not cover

The check covers a text's refusals on the path to the glyphs: `MISSING_GLYPH` (a character no font has, and a character the rules of right-to-left text do not accept, with a `reason`), and the `DOCUMENT_INVALID` and `LIMIT_EXCEEDED` refusals of that path (no face for the style, a style change inside a Hebrew or Arabic word, a malformed paragraph, the piece bound `maxItems`, and the bounds on isolates and embeddings, `maxBidiNesting` (16) and `maxBidiInitiators` (1,024)). The bound `maxBidiParagraphLength` is never reached by a check, because its own cap of 16,384 code units comes first. It does not cover geometry (`LAYOUT_IMPOSSIBLE`), the limits of the whole document (`maxPages`, `maxShapedCharacters`, the document's `maxItems` charge), assets, or `INTERNAL`.

### Known differences

These are documented, and a text that meets one is either refused by the check and accepted by `render`, or the other way round, or refused by both with other details:

1. A hyphen added at a break. `render` adds U+002D at a hyphenation or soft-hyphen break; when the text face has no U+002D it refuses the document there, which depends on the width. The check accepts such a text unless it holds a hyphen itself. It needs `hyphenate: true` and a hyphenation language, or a soft hyphen, and a text face without U+002D (every Latin face has one; the case needs a subset or symbol face).
2. The space at the end of a line, in a text face without U+0020. The check refuses a space that `render` never draws, before a line end (a newline or any other, see [the document tree](document-tree.md#inlines)) or at the end of the text. At a soft wrap `render` checks the space in the face of the last run, so it can refuse where the check accepts.
3. The order on one right-to-left line. `render` checks the runs of a line in visual order, the check in logical order. When two characters on one line are found only when glyphs are looked up (a private-use character the font maps, a mirrored character), both give the same code and `reason`, but `char` and `font` can differ.
4. What the check leaves out. `render` may refuse first, or instead, with a refusal outside the check: a line of an `auto` column of more than 20,000 code units, a label without room, the document's `maxItems` charge.
5. The caps. A text over 16,384 UTF-16 code units in all (a page token counts as 3) is refused with `LIMIT_EXCEEDED` and `{ limit: 'maxCheckLength', value: 16384 }`; one of more than 4,096 inlines with `{ limit: 'maxCheckInlines', value: 4096 }`. This holds whatever `render` does with the text.
6. The path is relative. `details.path` of the check starts at the paragraph (`paragraph.content[2]`), where `render`'s starts at the block's place in the document. For a label, `render`'s path ends in `.label[n]` or `.items[i].label[n]`, and a refusal by a right-to-left rule names the block that owns the text. `details.font` is the same `family-weight-style` key in both.

### Errors of the check itself

| Code | When | `details` |
| --- | --- | --- |
| `DOCUMENT_INVALID` | An option, the `style` or the `lang` is not accepted (more than 8 fallback families included), or the paragraph is malformed. | `path`, starting at `options`, `paragraph`, `options.style` or `options.lang`; for more than 8 fallback families it is `options.fallbackFonts` |
| `LIMIT_EXCEEDED` | A cap above, a limit on the fonts (`maxFonts`, `maxInputBytes`, `maxFontTables`), or the input over what `maxInputBytes` leaves after the fonts. | `limit` and `value` |
| `TIMEOUT`, `ABORTED` | Past `timeoutMs`, or the signal was aborted. | as for `render` |

A checker holds the parsed fonts until it is dropped. They are outside the 16,000,000 bytes that `rememberFonts` keeps between renders, so many checkers with large fonts hold that much memory each.

The glyphs the checks make of the fonts stay with the checker, and are counted against the memory the fonts of one render may take (`maxFontTables`, see [Font files](limits.md#font-files)). Once they pass half of it, the next check reads the fonts again first, within its own `timeoutMs` and `signal`, and what the checks before made is let go: a checker used for any number of checks stays within that memory and is not refused for what earlier checks made. One check whose text alone makes more than the fonts may take is refused with `LIMIT_EXCEEDED`, `{ limit: 'maxFontTables', value }`, and the checks after it go on.

```ts
const checker = await createTextChecker({ fonts, fallbackFonts: ['DejaVu Sans Mono'] });

// The name field of a registration form, checked as it is typed.
const answer = 'Ada Lovelace \u{1f600}';
try {
  checker.check({ type: 'paragraph', content: [answer] }, { style: documentStyle, lang: 'en' });
  // In a section with its own language, pass that language in the style: { style: { ...documentStyle, lang: 'de' }, lang: 'en' }.
} catch (error) {
  if (error instanceof RenderError && error.code === 'MISSING_GLYPH') {
    // error.details.char is 'U+1F600': no font the text may come from has it.
  }
}
```

## clearMemory

```ts
clearMemory(options?: { fonts?: boolean }): void
```

Empties what renders keep across renders in this process: the parsed fonts (`rememberFonts`), the shaped texts (`rememberText`) and the pictures (`rememberPictures`). With `{ fonts: false }` the parsed fonts stay and everything else is emptied, for example after a run of documents for one client, before the documents of the next. Renders under way give the same bytes; the fonts and texts they read after the call are kept again for later renders, as their options allow, while a render under way keeps none of its pictures: only renders started after the call keep pictures again. Each worker thread, and each copy of the package loaded in a process, has memories of its own, and `clearMemory` empties those of the thread that calls it.

`options` must be absent or a plain object whose only key is `fonts`, `true`, `false` or absent (the default empties the fonts too); anything else throws `RenderError` with the code `DOCUMENT_INVALID` and the path `options` or `options.<key>`, and empties nothing.

## fontLookups

```ts
fontLookups(): { fast: boolean; reason?: 'version' | 'shape' }
```

Tells whether `render` lays text out with the tables that make it faster (see [Fonts kept across renders](#fonts-kept-across-renders)), in this thread. They need the font library this package depends on (fontkit) exactly as it is published; with any other copy of it, `render` lays text out with fontkit as it is, more slowly, with the same output, and nothing in its result and no warning shows it. `fontLookups()` makes the checks a render makes before it uses the tables, on a small font of its own, and answers:

- `{ fast: true }`: fontkit is the version this package depends on, as published, and renders use the tables.
- `{ fast: false, reason: 'version' }`: fontkit's code is not that version's: another version, a copy rewritten by a bundler or a minifier, or a function of it replaced in the process.
- `{ fast: false, reason: 'shape' }`: fontkit's code is that version's, but a function is not where that version has it: missing from fontkit's classes, or set on its objects themselves.

The answer `fast: false` means slower layout, not weaker bounds: the [bounds on fonts](limits.md#font-files) hold either way. When both hold, the reason is `'version'`. Each call checks again and changes nothing a render does, so the answer is the same before any render as after renders; it changes only when fontkit's code changes in the process. Each copy of the package loaded in a process answers for the fontkit it loads.

An application that counts on the speed can assert it in its own tests, run as the application is installed and built (bundled, if it bundles its server), for example with Node's test runner:

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fontLookups } from '@inkvero/pdf-renderer';

test('text is laid out with the faster font tables', () => {
  assert.deepEqual(fontLookups(), { fast: true });
});
```

What it does not tell is how a given font file is laid out. `fast` is `true` although a single font file past the bounds of the tables ([limits.md](limits.md#limits)) is laid out as before, at fontkit's speed, for the tables it does not get; and a font with Apple's layout table (`morx`) gets the table of its character map only.

## Other exports

- `checkAsset(data, options)` checks a PNG or SVG file as `render` checks an asset (see above).
- `createTextChecker(options)` makes a checker that tells whether `render` would refuse the text of a paragraph or heading (see above).
- `clearMemory(options)` empties what renders keep across renders (see above).
- `fontLookups()` tells whether `render` lays text out with the tables that make it faster, or why not (see above).
- `validateDocument(tree)` checks a document tree the way `render` does before layout, and returns it or throws `RenderError('DOCUMENT_INVALID', ...)` with the `path` of the first problem.
- `version` is the version of the package, for example `'0.1.0'`.
- `A4` and `mm(n)` are the A4 page size in points and a conversion from millimetres to points.
- The builders (`heading`, `paragraph`, `table`, ...) and the types of the document tree are described in [document-tree.md](document-tree.md).

The exported types are `RenderOptions`, `RenderResult`, `TextChecker`, `Limits`, `FontInput`, `RenderErrorCode`, `RefusedFeature` (the values of `details.feature`), `CharacterRefusal` (the values of `details.reason` of a `MISSING_GLYPH`) and, for the document tree, `DocumentNode`, `Block`, `Inline`, `PageSetup`, `Band`, `ParagraphStyle`, `TextStyle`, `Column`, `Inset`, `Size` and `AutoShrink`.
