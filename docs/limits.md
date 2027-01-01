# Limits, assets, errors and guarantees

This page lists what a render accepts and refuses, the bounds on its work, the errors it reports and what it promises about its output.

## Limits

Every render runs within limits on its work and memory. Each has a default; pass `limits` (type `Partial<Limits>`; the `Limits` type lists them all) to `render` to change any of them:

```ts
const strict = await render(document, { fonts, limits: { maxPages: 20, maxInputBytes: 2_000_000 }, timeoutMs: 5_000 });
```

Each limit is a whole number of at least 0. Misspelt names are not ignored: an unknown name, or a value that is not a whole number, is `DOCUMENT_INVALID` with the path `options.limits.<name>`. Past a limit, `render` rejects with `LIMIT_EXCEEDED` and `details` `{ limit, value }`: the name of the limit and the value in force, and also `asset` when the limit was passed while the drawing of an SVG asset was counted (see below). `details.limit` may also be `maxFonts`, `maxAssets` or `maxFontTables`, fixed bounds that are not fields of `Limits` (see below). One limit is reported differently: a PNG over `maxImagePixels` is `ASSET_INVALID` naming the asset.

`details.asset` is the key of the asset in `options.assets`, as in `ASSET_INVALID`: for example `{ limit: 'maxPathSegments', value: 250000, asset: 'logo' }`. It is there for `maxItems`, `maxPathSegments`, `maxGradients` and `maxGradientStops` when the count that passed the limit was that of an SVG asset's drawing: where an image block places it (`maxItems` and `maxPathSegments`), where header and footer content, repeated table header rows and blocks placed on every page are counted once per page they are drawn on (`maxItems`), where a table counts the copy of its header rows that it repeats on later pages, once for the table as it is laid out (`maxItems`), and as it is written into the PDF (`maxPathSegments`, `maxGradients` and `maxGradientStops`). It names the drawing that was being counted when the limit was passed, not the asset that used the most of it: what was counted before may have taken nearly all of the limit. To know whether the document fits without that asset, render it again without it. When anything else passes the limit (text, a table, a line, a QR code, a PNG image, or an element of the tag tree, the `Figure` of the image block that places a drawing included), `details` have no `asset` key. Nor do they when `maxItems` is passed by what a header or footer with a page number or page count makes beyond its first layout, once it is laid out again for the real numbers, since a drawing in it counts the same in both layouts.

| Limit | Default | What it counts |
| --- | --- | --- |
| `maxPages` | 200 | Pages of the document. Pagination stops as soon as content reaches the page after the last one allowed. |
| `maxInputBytes` | 8,000,000 | The size of the input: the bytes of every font and asset, plus the document tree counted as 8 bytes for every value (object, array, string, number, boolean, null) and the UTF-8 length of every string and object key. Checked first, before the document is validated or any font or asset is read. |
| `maxGradientStops` | 20,000 | Gradient stops in the PDF, for every gradient written; a gradient drawn again on the same page with the same transform counts once. |
| `maxGradients` | 3,000 | Gradients in the PDF: every SVG shape painted with a gradient is one, except that the same gradient drawn again on the same page with the same transform counts once. |
| `maxImagePixels` | 4,194,304 | Pixels (width times height) of one PNG asset: a 2048 by 2048 image. Over it is `ASSET_INVALID`, found before the image data is read. |
| `maxDocumentImagePixels` | 8,388,608 | Pixels of all PNG assets together: two images of 2048 by 2048. Every asset passed is counted, used or not, since each is decompressed to be checked; the same bytes under two names count once. |
| `maxPathSegments` | 250,000 | Segments (move, line, curve, close) of the SVG paths and clip paths in the PDF, for every placement on every page. Each placement of a drawing is charged while the document is laid out, before its shapes are copied, and the writer counts again what it writes. |
| `maxShapedCharacters` | 5,000,000 | Characters handed to the text shaper, in all. Text measured again in the same style is usually remembered and not counted again. A backstop for runaway text work, not a measure of document size. |
| `maxItems` | 30,000 | Positioned items and tag elements the layout makes: every text run, rectangle, line, image, SVG shape and SVG transparency group on every page (header and footer content, repeated table header rows and blocks placed on every page counted once per page they are drawn on), and every element of the tag tree. An SVG transparency group counts 7 (it is written as a form XObject of its own), a masked one 9 more (its mask is a second form, with a soft mask; see [Masks](#masks)) and a shape painted with a gradient with stop opacity counts 20 more, plus 2 for each of its stops (it is written with a soft mask, a second shading and a page-sized pattern). Charged while the document is laid out, before the items are made. With [fallback fonts](render.md#fallback-fonts), every change of font inside a text ends an item, and the texts of one paragraph or heading may be cut at most this many times for a change of font; more is refused before the paragraph is laid out, even where fewer items would have been drawn in the end (stretches of spaces at line ends draw nothing). |

Notes on the defaults:

- Gradients and SVG paths are written once per page. A logo with gradients that is repeated on every page (in a header or footer, or a placed block with `pages: 'all'`) counts once per page against `maxGradients`, `maxGradientStops` and `maxPathSegments`.
- A 300 dpi scan of a whole A4 page as a PNG (about 8.7 million pixels) is over the default `maxImagePixels`. Scale such images down before you pass them.
- The writer needs up to about 20 bytes per pixel while it embeds a PNG with transparency. Two distinct 2048 by 2048 RGBA images, the most the defaults allow, were measured at a peak of about 314 MB for the whole process.
- With [`maxImageResolution`](render.md#picture-resolution), the writer embeds each picture with the pixels its drawing needs, and its 20 bytes per pixel apply to those. `maxImagePixels` and `maxDocumentImagePixels` still count the pixels of the files as given, as every file is checked before the layout. Raising `maxDocumentImagePixels` then costs time in proportion to those pixels, and little memory: each file is checked piece by piece before the layout and reduced row by row after it, one file after the other, and only its small result is kept. Files that are rewritten (see [PNG](#png)), interlaced files among them, are rewritten whole when they are checked, as without the option, and their rewrite is then reduced row by row like any other file.
- Font files are kept across renders, with the tables parsed from them: at most 64 files and 16,000,000 bytes of files, with the tables on top (small for ordinary text fonts, up to about three times the files for fonts with large layout tables, so up to about 16 MB of files and 50 MB of tables in the worst case measured). This memory stays after the render; turn it off with `rememberFonts: false` (see [render.md](render.md#fonts-kept-across-renders)).
- Laying out text keeps tables for each font file it uses, which make the next texts in that file faster: at most 1,048,576 bytes of tables a file, made with at most 1,048,576 steps of work a file (each range of glyphs a table is made from counts its width, at most the number of glyphs of the font) and with at most 64 remembered lists of lookups a file, and at most 8,388,608 bytes for all files together. Each table counts 512 bytes besides its contents. The tables of a file the font memory keeps stay with it and go when it forgets the file and no render uses it any longer; those of a file parsed for one render (with `rememberFonts: false`, or a file the memory does not keep) are given back when that render ends, however it ends. Past a bound, that table is not made and is not tried again for that file: that part of the layout runs as it did before these tables, at the same speed and with the same result, and the output never changes. The fonts of the three examples (four faces of Inter and DejaVu Sans Mono) use about 0.71 MB of tables for all three documents. They are counted before they are made, so a font made to pass the bounds costs no more than the bounds. A render allocates less with these tables, so the JavaScript engine collects its garbage later, and the peak memory of the process can be higher than without them; under a heap limit (`--max-old-space-size`, or `resourceLimits` of a worker) the peak stays within about 5 % of what it was before.
- With `rememberPictures: true`, PNG assets are kept across renders: the file to embed and its colour and transparency as compressed (with `maxImageResolution`, the reduced file, by the file and its reduced size), at most 8 files and 32,000,000 bytes in all. A picture whose kept data (the file plus its colour and transparency as compressed) is over 16,000,000 bytes is not kept. Past either bound, the one used longest ago is dropped first. This memory stays after the render until `clearMemory()` empties it (see [render.md](render.md#pictures-kept-across-renders)). Without the option nothing of a picture is kept.
- Each item costs about 2 to 4.5 KB from layout to the written file. At the default `maxItems`, the heaviest documents measured (30,000 one-word lines, 15,000 empty table rows, 15,000 images, or an SVG of 2,000 shapes placed 14 times) peak at 281 to 296 MB for the whole process, of which about 153 MB is the process itself with its fonts loaded. For comparison, 200 pages of prose need about 12,400 items, a 200-row table with five columns about 3,500, and the three examples between 81 and 2,042. A table with five columns takes about 17 items per row (the text runs, the rule and the `TR`, `TD` and `P` elements): raise `maxItems` for a long table, and the memory grows with it. With `rules` as an object, each row counts one line under it, one for each line between columns with `vertical`, and two with `frame`: a five-column table with both takes about 23 items per row instead of 17. Where `splitRows` cuts a row, each piece but the last counts its own lines as well (the top line of a framed table counts once).
- A render keeps the shaped glyphs of the text it draws until it ends: at most 262,144 of them. That is at most about 15 MB more, and only a document with very much text reaches it.
- With `rememberText: true`, shaped texts are kept across renders: at most 4,000,000 bytes (counted as 2 bytes for each character of a text, 4 bytes for each number of its glyphs, positions and shaping steps, and 320 bytes for each text, which covers what holds it), in two generations of half as much each; a render that has kept half of it since it last found a text there keeps and looks up no more texts until it ends. It stays after the render until its texts are forgotten or `clearMemory` empties it; it is off by default (see [render.md](render.md#texts-kept-across-renders)).

### Fixed bounds

These cannot be changed:

| Bound | Error |
| --- | --- |
| At most 64 fonts per render | `LIMIT_EXCEEDED`, `{ limit: 'maxFonts', value: 64 }` |
| At most 256 assets per render | `LIMIT_EXCEEDED`, `{ limit: 'maxAssets', value: 256 }` |
| The tables read from the fonts of one render, estimated, take at most 32 times `maxInputBytes`, and at least 256,000,000 bytes whatever `maxInputBytes` is (256,000,000 bytes at the default); see [Font files](#font-files) | `LIMIT_EXCEEDED`, `{ limit: 'maxFontTables', value }`, `value` the bound in force |
| Font files within the rules listed in [Font files](#font-files) | `DOCUMENT_INVALID`, naming the family and the reason |
| At most 8 fallback font families per render | `DOCUMENT_INVALID`, with the path `options.fallbackFonts` |
| Lengths, font sizes, counts, strings, language tags and the values of `meta.custom` of the document tree within the bounds listed in [document-tree.md](document-tree.md#bounds) | `DOCUMENT_INVALID` |
| QR code modules of at least 0.1 point | `DOCUMENT_INVALID`, with the path of the QR code's `size` |
| Blocks nested at most 64 levels deep | `DOCUMENT_INVALID` |
| Objects and arrays in the input nested at most 1,000 levels deep | `DOCUMENT_INVALID` |
| A PNG of at most 8 MB and at most 4,096 pixels on a side | `ASSET_INVALID` |
| An SVG of at most 512 KB, 20,000 elements and 64 levels of nesting, 0.01 to 100,000 units wide and high | `ASSET_INVALID` |
| Words of at most 100 characters are hyphenated; longer ones are cut at the line width | none |
| A paragraph with [right-to-left text](document-tree.md#right-to-left-text) has at most 65,536 UTF-16 code units | `LIMIT_EXCEEDED`, `{ limit: 'maxBidiParagraphLength', value: 65536 }` |
| Isolates and embeddings in such a paragraph are nested at most 16 deep, together | `LIMIT_EXCEEDED`, `{ limit: 'maxBidiNesting', value: 16 }` |
| Such a paragraph opens at most 1,024 isolates and embeddings, together (LRE, RLE, LRI, RLI and FSI; a closing PDF or PDI opens nothing), counted over the whole text of the paragraph, heading or cell, before its order is computed. The time of that computation grows with the number of isolates: at this bound and 65,536 code units it took 8 ms (at most 30 ms, the first time in a process) on an Apple M1, as for text without them | `LIMIT_EXCEEDED`, `{ limit: 'maxBidiInitiators', value: 1024 }` |

### Font files

A font file is read within bounds that follow from its size and from `maxInputBytes`, before and while the font library uses it; a file outside them is refused with `DOCUMENT_INVALID`, naming the family and the reason, and `timeoutMs` and `signal` hold while a font is read and while a text is laid out in it.

- **Kinds of file.** TrueType and OpenType files are read, and WOFF files, which are unpacked first; every file counts against `maxInputBytes` by its size as passed, and the WOFF files of one render or text checker unpack to at most 4 times `maxInputBytes` together, checked on the sizes their tables declare before anything is unpacked (past it `LIMIT_EXCEEDED`, `{ limit: 'maxFontTables', value }`, `value` 4 times `maxInputBytes`). WOFF2 files, font collections and other kinds are refused (`a WOFF2 file is not read; pass the TrueType or OpenType file`). Colour fonts, whose glyphs are drawn from a `COLR` and a `CPAL` table, are refused (`colour fonts (COLR and CPAL) are not supported; pass a font whose glyphs are outlines`): their colour glyphs would not be drawn. A font with only one of the two tables is drawn from its outlines, as before.
- **Tables.** At most 64 tables, each inside the file, with the tables that size each other in agreement (the glyph offsets ascend and end inside the outlines, there are no more widths than glyphs). Tables that no render uses are left out and never read. The numbers read from a table are bounded by its length, and a table that cannot be read within its own length counts as absent.
- **Glyphs.** A glyph is checked before it is first used: its outline has at most 150,000,000 points times contours; a glyph put together from parts has parts that are in the font, at most 16 levels deep and with at most 65,535 points together; a CFF glyph program runs at most 65,536 operators, with subroutines at most 10 deep and a stack of at most 48 values. At most 64 kerning tables.
- **Laying out a text.** A font has at most 2,048 ranges of glyph classes and mark attachment classes together, checked when the font is read; lookups that call lookups are nested at most 16 deep; a run of text gives at most 16 glyphs a character plus 64, and never more than 16,384 (or the characters of the run, if more); the work of layout is counted and bounded at 2,000,000 steps a character; one set of marks holds at most 262,144 glyphs, and the distances, in glyphs, from the marks of a run to the glyphs they are placed on add up to at most 50,000,000. Within one lookup, steps are counted together in sums of up to 4,096, or when the lookup is done; a larger piece of work is counted on its own as soon as its size is known, and one whose size the font's tables give is checked against the bound and the time limit before it runs. The time limit is checked at least every 262,144 counted steps and every 1,024 numbers read from a table.
- **Memory.** What the font library holds of a font is counted as it is made: each part of a table by the size of what the font library makes of it, when it first reads it; each glyph by its kind, with what the library keeps of it by glyph and each glyph id up to the highest one used; the last text laid out in a font, which the font library keeps until the next one; plus 1,048,576 bytes a font and the bytes of its file. The outlines of a render's glyphs (or a text check's) are kept until it ends and count while they are kept, up to 16,777,216 bytes counted; a render whose outlines pass that, or that would otherwise be refused for memory, lets them go and from then on makes each outline again when it is asked for, counted while it is in use. For the fonts of one render together, what is counted is at most 32 times `maxInputBytes`, and never less than 256,000,000 bytes, so that a low `maxInputBytes` does not refuse fonts that a render with the default reads. The bound follows `maxInputBytes`: a host that passes more or larger fonts in one render and raises `maxInputBytes` for them raises this bound with it. Past it the render rejects with `LIMIT_EXCEEDED`, `{ limit: 'maxFontTables', value }`. So `maxFontTables` names two bounds: this one on what the tables read from the fonts take (`value` the bound in force), and the one on what the WOFF files unpack to (`value` 4 times `maxInputBytes`, see Kinds of file).

These bounds hold the same with and without the faster layout tables (see [`fontLookups`](render.md#fontlookups)) and with and without the font memory. A damaged font that is accepted may still be drawn with wrong or missing glyphs. To bound the memory of the whole process as well, run the renderer in a process or container of its own with a memory limit.

The bound on the memory of the fonts is a bound on what one render holds while it runs. What a refused render held is garbage once it has rejected, but the JavaScript engine collects it later, so renders one after another that each reach the bound can take the process higher than one of them. Measured with two such renders in a row, each refused at the default bound, the peak resident memory of the process was 618 to 633 MiB without a heap limit, 559 to 570 MiB with `--max-old-space-size=448` and 496 to 538 MiB with `--max-old-space-size=384`, with the same answers. A host that needs a hard bound on the process sets such a heap limit, or runs the renderer in a process or container of its own with a memory limit.

The memory of the fonts' tables is counted as fontkit 3.0.0, which this library pins, and the versions of fontkit's dependencies it is tested with (restructure 3.0.2, brotli 2.2.0, fflate 0.8.3, dfa 2.0.0, unicode-properties 2.0.2, unicode-trie 3.0.0) build them. fontkit accepts ranges of versions for these, so an install can resolve newer ones; commit a lockfile so that your installs stay the same. The count rests on two functions of that code, restructure's `LazyArrayValue.get` and fontkit's `UnboundedArrayAccessor.getItem`, keeping each item they read in their list and leaving it as it is once given. Where the code that reads the tables is not that code, as in a bundled or rewritten copy, each item of a list is counted as the list holds it after each read; memory that such code keeps outside the list, or adds to an item after it gave it, is not counted, and the bound on the memory of the tables is not promised for versions other than these.

## Time limit and abort

`timeoutMs` (a finite number greater than 0) and `signal` (an `AbortSignal`) stop a render: past the time limit it rejects with `TIMEOUT` (`details` `{ timeoutMs }`), after an abort with `ABORTED`. A signal that is already aborted stops the render before any work.

`timeoutMs` measures wall time from the start of the render. Renders that run at the same time share one thread and take turns, so the time limit of each also counts the turns the others take: three 22-page documents started together took about 7.6 s each, against 2.6 s for one alone. Set the time limit for the load you expect, or run fewer renders at once.

Both are checked at checkpoints inside every loop whose length depends on the input: blocks, lines, break opportunities, table rows, the pieces of a group with `keepTogether: 'ifFits'` while it is decided whether it fits, the pieces of a page laid out again when such a keep is given up, pages, assets, the pieces of a decompressed PNG, the rows of a PNG being rewritten or reduced, the pieces of the pixels of an image being embedded, the elements of an SVG and the items written to the PDF. So a render stops at the first checkpoint after the limit has passed, after a small step of work rather than at the end of the document.

Embedding an image is one synchronous step: the writer (pdfkit) decodes a PNG with transparency at once and the library compresses its colour and alpha again, and nothing else runs meanwhile. For most pictures that is a few milliseconds; for an RGBA image at the default pixel limit (2048 by 2048) with few colours it was measured at 2.5 to 4 s. The pixels are compressed in pieces of 64 KB with a checkpoint after each, so a time limit that passes inside this step stops the render within a piece: the largest stretch without a checkpoint is the decoding (about 20 ms for that image) or one piece (about 11 ms, up to 90 ms on a heavily loaded machine), and a render with a time limit of 100 ms to 2 s on that image was measured to stop 1 to 47 ms after it. The event loop does not get a turn inside the step, so a timer that aborts the signal runs only after it; an abort that is already visible in `signal.aborted` stops it within a piece too. If you render images you do not control, lower `maxImagePixels` to bound this step: its time and memory grow with the number of pixels. With `maxImageResolution`, the step embeds the reduced picture, with its fewer pixels; the reduction before it has a checkpoint at every row, and compresses its result in the slices a rewritten file is compressed in.

The render gives way to the event loop every 50 checkpoints, between top-level blocks, pages and assets, so several renders in one process take turns and a timer that aborts the signal gets to run. One very large block (a table of thousands of rows, say) is laid out without giving way: a timer cannot abort it until it is done, but the time limit still stops it, since the clock is read at every checkpoint. A failed render leaves nothing running and no listener on the signal.

Long documents are slow (see the timings in the [README](../README.md#timings)). If you render input you do not control, set `timeoutMs`. This holds for fonts too: without it, a render with a damaged font can take a very long time.

## Errors

`render` rejects only with a `RenderError`: for every problem with the document, the options, the fonts or the assets, and with the code `INTERNAL` for anything else. It has a `code` (type `RenderErrorCode`), a `message` for people and `details` for programs:

| Code | When | `details` |
| --- | --- | --- |
| `DOCUMENT_INVALID` | The document tree or the options are malformed or outside their bounds, or the options have an unknown key; a font cannot be read, is a variable font, a collection, a WOFF2 file or a colour font, is outside the [bounds on font files](#font-files), or is registered twice; no face is registered for a family, weight and style that the text uses; a QR payload cannot be encoded, or its modules would be smaller than 0.1 point. | `path`: in the tree relative to the document (`meta.title`, `content[0].rows[1][0]`, `page.header.content[0]`), in the options starting with `options.` (`options.limits.maxPages`, `options.fonts[0].data`, `options.assets.logo.data`, `options.timeoutMs`, `options.signal`, `options.maxImageResolution`). `family` and `reason` for a font file; `family`, `weight` and `italic` for a missing face. |
| `MISSING_GLYPH` | A character that is drawn is not in the font of its text, nor in any of the [fallback fonts](render.md#fallback-fonts); or it is refused by rule, whatever the fonts have (a private-use character, see [characters refused by rule](render.md#characters-refused-by-rule)). | `char` (for example `U+20AC`) and `font`, the face of the text (for example `Inter-400-normal`); for a character refused by rule also `reason` (type `CharacterRefusal`), for example `private use`. |
| `ASSET_INVALID` | An asset is malformed, outside the accepted PNG or SVG subset, over `maxImagePixels`, or named by an image but not passed; or an SVG drawing is too large or too small for the image block that places it. | `asset` and `reason`; for an SVG refused where it is placed, also the `path` of the image block; for an SVG refused for a filter, live text or a blend mode, also `feature` (see [Refusals with a feature](#refusals-with-a-feature)). |
| `LIMIT_EXCEEDED` | A limit or a fixed bound is passed. | `limit` (a field of `Limits`, or the fixed bounds `maxFonts`, `maxAssets`, `maxFontTables`, `maxBidiParagraphLength` or `maxBidiNesting`) and `value`; also `asset` when `maxItems`, `maxPathSegments`, `maxGradients` or `maxGradientStops` was passed while the drawing of an SVG asset was counted (see [Limits](#limits)). |
| `TIMEOUT` | The render took longer than `timeoutMs`. | `timeoutMs`. |
| `ABORTED` | The signal was aborted. | none. |
| `LAYOUT_IMPOSSIBLE` | The content cannot be laid out: a piece taller than the page body, content kept together that does not fit on a page (a group with `keepTogether: 'ifFits'` never is, for its own height), content wider than its column, a band that reaches into the page body, also when it does so only with the real page numbers and count, and a band that does not fit with three digits, even where the real numbers would fit; a page number or count in a band wider than its column or than the band is refused too. | `path` of the block. |
| `INTERNAL` | A defect in the library or one of its dependencies, not a problem with the input. Please [report it](https://github.com/Inkvero/pdf-renderer/issues) with the input that causes it, if you can share it. The message is always `internal error in the renderer or a dependency`. | `cause`: the message of the original error, as a string. Nothing else of the original error is passed on. |

Fonts and assets are checked before layout. Glyphs and layout problems are found while the content is laid out, so with several problems in one document the one layout reaches first is reported.

## PNG

Accepted: every colour type and bit depth of the PNG specification (greyscale, greyscale with alpha, RGB, RGB with alpha and palette images, 1 to 16 bits per sample), interlaced or not, with transparency from an alpha channel, a colour key (`tRNS` in a greyscale or RGB image) or a palette.

Files of 8 bits per sample or fewer, not interlaced, are embedded as they are, except the kinds below. These are first rewritten as plain 8-bit, non-interlaced files with the same pixels, and that file is what the PDF holds:

- 16 bits per sample: reduced to 8 bits, each sample `v` becoming `round(v / 257)`;
- interlaced files;
- transparency by colour key: the key becomes an alpha channel, compared at the image's own bit depth;
- palette transparency below 8 bits per pixel, or a `tRNS` chunk that lists only some entries of a 256-colour palette: the palette becomes RGB with alpha;
- a suggested palette (`PLTE`) in an RGB or RGBA image: the palette is dropped.

The size checks below are made from the header before any image data is decompressed, and the image data of a rewritten file is decompressed only up to the length its header implies. The rewritten file is compressed at deflate level 4, in slices with a time check between them, so it can be larger than the original: compressing harder takes seconds for images of few distinct colours.

Memory depends on the picture, not only on its size. For a single image of 4,194,304 pixels (the default `maxImagePixels`) that is rewritten, the whole process peaked at 240 to 355 MB (230 to 340 MiB) over repeated runs of smooth, noisy and two-valued pictures and of pictures of a few colours at random. The highest were 16-bit RGBA and RGBA with a suggested palette, of a few colours at random: their rewritten files and PDFs are the largest (PDFs of up to about 15 MB). Two such images in one document, which `maxDocumentImagePixels` allows, peaked at 310 to 337 MB; the same two pictures given as plain 8-bit RGBA files peaked at 270 to 322 MB. Lower `maxImagePixels` or `maxDocumentImagePixels` if that is too much for your process.

Gamma (`gAMA`), chromaticities (`cHRM`), `sRGB` and colour profiles (`iCCP`) are not applied: the samples are drawn as they are, as for every PNG.

Refused with `ASSET_INVALID`, `details.reason` being exactly:

| Case | `reason` |
| --- | --- |
| more than 8 MB | `larger than 8 MB` |
| more than 4,096 pixels on a side | `larger than 4096 pixels on a side` |
| more pixels than `maxImagePixels` | `more than 4194304 pixels (maxImagePixels)` (with the limit in force) |

A file that is not a well-formed PNG is refused as well, with reasons such as `not a PNG file`, `chunk CRC mismatch`, `truncated chunk`, `missing IHDR`, `missing IDAT`, `missing IEND`, `invalid PLTE`, `invalid tRNS`, `unknown critical chunk` followed by the chunk type, or `image data is damaged` (image data that is longer or shorter than its header implies or has an unknown filter type; for a file that is rewritten, also a palette index beyond the palette). A palette file embedded as it is is not checked for indexes beyond its palette, as in earlier versions.

## SVG

The renderer reads a small subset of SVG, meant for logos and similar drawings. It has its own reader, works only on the bytes it is given, and never fetches anything.

Accepted:

- the elements `svg`, `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `defs`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`, `use`, `symbol`, `style`, `title` and `desc`;
- the size from `viewBox`, or else from `width` and `height` (plain numbers or `px`);
- properties as presentation attributes, in an inline `style` attribute and in style sheets, all checked against one table (below);
- colours as `#rgb`, `#rrggbb`, `rgb(r, g, b)` with whole numbers or percentages, the 16 basic colour names and `currentColor` (the value of the `color` property, black by default);
- `transform` with `matrix`, `translate`, `scale`, `rotate`, `skewX` and `skewY`;
- linear and radial gradients in both unit modes (`objectBoundingBox`, `userSpaceOnUse`) with `gradientTransform`, and clip paths in user space;
- a gradient that names another gradient of the same file with `href` or `xlink:href` (`#id`), inheriting what it does not set itself: the units, the spread method and the transform from any gradient, the coordinates from a gradient of its own kind, and the stops when it has none (at most 8 references one after another; inherited stops count against the stop bounds like its own);
- transparency: `opacity`, `fill-opacity`, `stroke-opacity` and `stop-opacity`, as a number from 0 to 1 or a percentage (values outside are clamped to that range, as CSS does);
- masks, by luminance and by alpha (see [Masks](#masks));
- the five predefined entities and numeric character references.

The drawing is scaled to the size of the image block; its own size only gives the aspect ratio.

### Properties

One table decides every property, whether it is given as a presentation attribute, in a `style` attribute or in a style sheet. Every declaration is checked, also one that another declaration overrides or a rule that matches no element.

| Kind | Properties | Treatment |
| --- | --- | --- |
| Applied | `fill`, `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit`, `fill-rule`, `clip-rule`, `clip-path`, `display`, `visibility`, `color`, `stop-color`, `opacity`, `fill-opacity`, `stroke-opacity`, `stop-opacity`, `overflow`, `mask`, `mask-type` | Drawn. `overflow` is accepted with any keyword on the root (which is always clipped to its view box), on `use` (where it changes nothing) and on `symbol` (`visible` and `auto` draw the symbol unclipped); elsewhere only `visible`. `mask` is `none` or `url(#id)` naming a `mask` element, on shapes, `g` and `use`; `mask-type` (`luminance` or `alpha`) is read on `mask` elements and changes nothing elsewhere. |
| Ignored | `enable-background`, `xml:space`, `shape-rendering`, `text-rendering`, `image-rendering`, `color-rendering`, `color-interpolation`, `pointer-events`, `cursor`; the font and text properties `font`, `font-*`, `text-*`, `letter-spacing`, `word-spacing`, `line-height`, `inline-size`, `white-space`, `writing-mode`, `direction`, `dominant-baseline`, `alignment-baseline`, `baseline-shift`, `kerning`, `unicode-bidi`, `glyph-orientation-horizontal`, `glyph-orientation-vertical`; custom properties (`--*`); properties of editors and browsers (`-inkscape-*`, `-webkit-*`, `-moz-*`, `-ms-*`) | Accepted with any value; they cannot change what is drawn (no text is drawn). |
| Initial value only | `stroke-dasharray` (`none`), `stroke-dashoffset` (`0`), `marker`, `marker-start`, `marker-mid`, `marker-end` (`none`), `paint-order` (`normal`), `mix-blend-mode` (`normal`), `isolation` (`auto`), `filter` (`none`), `vector-effect` (`none`) | Any other value is refused. |
| Anything else | for example `transform` or `x` in CSS, `flood-color`, `transform-origin` | Refused. |

`inherit` takes the parent's value for the properties SVG and CSS inherit (`fill`, `fill-opacity`, `fill-rule`, `stroke`, `stroke-width`, `stroke-opacity`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit`, `clip-rule`, `visibility`, `color`, and the properties accepted only at their initial value) and for `display`, where it draws the same as the initial value. For the applied properties that are not inherited (`opacity`, `stop-color`, `stop-opacity`, `overflow`, `clip-path`, `mask`, `mask-type`) it is refused. `initial`, `unset` and `revert` are refused for every applied property. A value is at most 4,096 characters long in each of the three places, checked before it is read; keywords are matched as written, in lower case (`display` takes exactly `inline`, `block`, `list-item`, `run-in`, `compact`, `marker`, `table`, `inline-table`, `table-row-group`, `table-header-group`, `table-footer-group`, `table-row`, `table-column-group`, `table-column`, `table-cell`, `table-caption`, `inline-block`, `flex`, `inline-flex`, `grid`, `inline-grid`, `flow-root`, `contents` and `none`, and `inherit`; every other value is refused, including `initial`, `unset`, `revert`, two-keyword values such as `inline list-item` and prefixed ones such as `-webkit-box`; every value but `none` draws the element). An attribute that is not a property (`id`, `class`, `data-*`, attributes of editors such as `inkscape:label`) is ignored, as before; an attribute named like a presentation attribute of SVG goes through the table.

### Style sheets

A `style` element holds rules in a fixed form: a comma list of selectors, each `*`, an element name, `.class` or `#id`, and declarations. `/* comments */` are allowed. Rules apply in the order of the cascade: presentation attributes first, then the rules by specificity (`#id` over `.class` over an element name over `*`) and, among equals, the later one, then the `style` attribute. The `type` attribute, if present, must be `text/css` and `media` must be `all`.

### use and symbol

A `use` element draws a shape, a `g` or a `symbol` of the same file, named by `href` or `xlink:href` as `#id`. `x` and `y` move the element after its own transform, as one more translation (SVG 2): its content, and its `clip-path` and `mask` with it; the properties of the `use` are inherited by what it draws. `width` and `height` on a `use` of a shape or a `g` are ignored, as they have no effect there; on a `use` of a `symbol` they are refused. Inside a `clipPath`, a `use` draws a shape. A `symbol` is drawn only through `use`, clipped to a viewport of the drawing's size where the `use` puts it unless its `overflow` is `visible` or `auto`.

### Transparency

A shape with only a fill or only a stroke takes `opacity` into that paint. `opacity` on a `g`, on a `use`, or on a shape with both fill and stroke draws its content as a transparency group, so that where its parts overlap the result is not darker. The PDF uses PDF's own transparency (the opacity of the graphics state, soft masks of gradients with `stop-opacity`, and transparency group XObjects), which PDF/A-2 allows.

### Masks

`mask="url(#id)"` (as an attribute, in a `style` attribute or in a style sheet) on a shape, a `g` or a `use` draws the element through the `mask` element it names:

- The content of the `mask` element is what a `g` may hold (shapes, `g`, `use`, with gradients, clip paths and opacity). It is drawn in the user space of the masked element, that element's own `transform` included, and inherits the properties of the `mask` element and its ancestors. A `mask` element is never drawn where it stands.
- `mask-type` (as an attribute or a property of the `mask` element) is `luminance`, the default, or `alpha`. A luminance mask takes the luminance of its content, 0.2125 R + 0.7154 G + 0.0721 B of the sRGB values (as librsvg reads it), times its opacity; an alpha mask takes the opacity alone.
- The mask region clips the result: `x`, `y`, `width` and `height` of the `mask` element, -10 %, -10 %, 120 % and 120 % by default. With `maskUnits="objectBoundingBox"` (the default) they are fractions or percentages of the bounding box of what the masked element draws, in its own coordinates; with `maskUnits="userSpaceOnUse"` they are lengths, or percentages of the drawing's width and height.
- `maskContentUnits` must be `userSpaceOnUse`, the default.
- A mask whose content draws nothing hides the element.

The PDF uses soft masks (`/S /Luminosity` and `/S /Alpha`) over transparency groups in DeviceRGB, which PDF/A-2 allows. A luminance mask's content is written in grey of the luminance above, so every viewer reads the same mask.

Bounds and how masks are counted:

- At most 64 `mask` elements in a drawing, and 256 uses of masks: every element drawn with a mask counts each time it is drawn (through `use` too).
- Mask content counts against the 20,000 elements after expansion and the 500,000 path segments once for every use, charged before it is drawn: its elements when `use` elements are counted, its segments (and the 5 of the region, for each of its shapes) as it is drawn.
- `mask` and `mask-type` are properties, so their values are held to the 4,096 characters of every property value. `maskUnits`, `maskContentUnits`, `x`, `y`, `width` and `height` are attributes of the `mask` element, not properties: the units are compared as written, and a number of the region may have at most 64 characters (no number needs more). All of them are read by scanning, without regular expressions. Keywords (`mask-type`, `maskUnits`, `maskContentUnits`, `none`, `url(`) are case-sensitive.
- Each masked element is one of the 256 transparency groups (written as two forms: its content and its mask), and the groups inside mask content count once per use. A masked element is nested one level above both its content and its mask, within the 8 levels allowed.
- A region in `objectBoundingBox` units needs the bounding box of the masked element: for a shape it is computed once from its outline, which is read once whatever uses it; for a `g` or `use` it is taken from the outlines it drew, without reading text again, and their segments are charged once more against the 500,000 before the box is computed.
- In the document, each placement of a masked element counts 16 against `maxItems` (7 as a transparency group and 9 for its mask), besides the shapes of its content and its mask: the writer makes two forms and a graphics state for it, about 70 KB of memory while the PDF is written. With the defaults, about 1,600 placements of a one-mask drawing fit (measured at a peak of about 230 MB for the whole process), and drawings that mix masks with groups or with gradients of stop opacity stay below about 245 MB.

### Refusals with a feature

Three kinds of SVG feature are refused with `details.feature` next to the reason, so a caller can tell them apart without reading the reason (type `RefusedFeature`):

| `feature` | Refusals |
| --- | --- |
| `'filter'` | a `filter` element, any filter primitive (an element whose name starts with `fe` and an upper-case letter, such as `feGaussianBlur`), a `filter` property other than `none` |
| `'text'` | a `text`, `tspan`, `textPath` or `tref` element |
| `'blend-mode'` | a `mix-blend-mode` property other than `normal` |

No other refusal has the key.

### Bounds

| Bound | Value |
| --- | --- |
| File size | 512 KB |
| Elements | 20,000, and 20,000 once every `use` is replaced by what it draws and every masked element by its mask's content as well, counted before anything is expanded (a `use` of a group of 1,000 elements counts 1,000 more) |
| Nesting of elements | 64 levels |
| Nesting of `use` inside the content of `use` | 8 levels |
| Nesting of elements once every `use` and mask is expanded | 128 levels, the root counted, checked before the drawing is walked and before mask content is searched; gradient references are followed earlier, at most 8 one after another |
| Gradient references one after another | 8 |
| Style elements | 8, with 64 KB of text (UTF-8) in all |
| Style rules | 2,000 in all; 64 selectors and 64 declarations in one rule |
| Classes in the `class` attribute of one element | 16 |
| Transparency groups | 256 in one drawing, nested at most 8 deep; a masked element is one, the groups in mask content count once per use |
| Masks | 64 `mask` elements; 256 uses, each element drawn with a mask counted every time it is drawn |
| Gradient stops | 256 in one gradient; 2,000 used in one drawing, each stop counted once per fill or stroke that uses it |
| Path segments | 500,000 in one drawing |
| Numbers | at most 10,000,000 in magnitude, also after transforms |
| One property value | 4,096 characters; path data, points and transforms are bounded by the file size and read once per element |
| One number of a mask region | 64 characters |

One refusal below depends on the image block as well as on the file: a drawing whose transforms reach millions of times its own size, scaled up to its block, would put numbers into the PDF that PDF/A does not allow (no integer beyond 2,147,483,647), so it is refused with `the drawing is too large or too small for the place it is drawn`. The same file can be accepted in a smaller block.

SVG files saved by design tools often carry `<metadata>`, elements of the editor, CDATA sections or style sheets beyond the fixed form, which this subset refuses (`element <metadata> is not supported`, for example). Run such a file through an SVG optimiser that removes metadata and inlines styles before you pass it as an asset, and check the result.

Refused with `ASSET_INVALID`, among others. Where the reason names an element, attribute, property or value, the table shows the exact string for one example; angle brackets are part of the string only where shown (`element <script> is not supported`). A reason repeats at most 64 characters of a name or value from the file; a longer one is cut and ends with `…`.

| Case | `reason` |
| --- | --- |
| any other element, for example `script`, `image`, `text`, `filter`, `pattern`, `marker`, `foreignObject` | `element <script> is not supported` (the element name in angle brackets); `feature` `'filter'` or `'text'` where [it applies](#refusals-with-a-feature) |
| a nested `svg` element | `nested <svg> is not supported` |
| `href` or `xlink:href` on any element but `use` and the gradients, any other `xlink:` attribute, any event attribute (`onload`, ...) | `attribute onload is not supported`, `attribute xlink:href is not supported` (the attribute name as written) |
| a `use` or gradient reference that is not `#id` | `only same-document references #id are supported` |
| a gradient reference to an element that is not a gradient | `#logo is not a gradient` |
| gradient references that lead back to a gradient already named | `gradient references form a cycle` |
| more than 8 gradient references one after another | `gradient references nested deeper than 8 levels` |
| `javascript:` or `data:` in any value or style sheet | `javascript: is not supported`, `data: is not supported` |
| a `url()` that is not a reference to an element of the same document | `only same-document references url(#id) are supported` |
| a reference to an id that does not exist | `reference #sky not found` |
| a property outside the table | `property flood-color is not supported` |
| a property value longer than 4,096 characters | `the value of fill is longer than 4096 characters` (for `filter` and `mix-blend-mode`, with their `feature`) |
| a keyword outside a property's list, also in another case | `display NONE is not supported`, `fill-rule winding is not supported` |
| a property accepted only at its initial value, at another value | `mix-blend-mode multiply is not supported` (`feature` `'blend-mode'`), `filter url(#f) is not supported` (`feature` `'filter'`), `paint-order stroke is not supported` |
| a `mask` that is not `none` or one `url(#id)` | `invalid mask`; a `url()` naming anything outside the file is refused before, with `only same-document references url(#id) are supported` |
| `inherit` for an applied property that is not inherited: `opacity`, `stop-color`, `stop-opacity`, `overflow`, `clip-path`, `mask`, `mask-type` | `opacity inherit is not supported` (the property's name) |
| `initial`, `unset` or `revert` for an applied property | the property's refusal of an unknown value, for example `invalid number "initial"`, `colour "unset" is not supported`, `invalid mask` |
| a `mask` reference to an element that is not a `mask` | `#logo is not a mask` |
| a `mask` on an element other than a shape, `g` or `use` | `mask on <svg> is not supported`, `mask on <symbol> is not supported`, `mask on <clipPath> is not supported` |
| a `mask` on an element inside a `clipPath`, also on a shape a `use` inside the `clipPath` draws | `mask inside a clipPath is not supported` |
| a `mask` on a `mask` element | `mask on a mask element is not supported` |
| a `mask` on anything a mask draws, directly, deeper or through `use` (which also refuses every cycle through masks); every `mask` element is checked, used or not | `mask inside a mask is not supported` |
| `transform`, `clip-path` or an `opacity` below 1 on a `mask` element | `transform on mask is not supported`, `clip-path on mask is not supported`, `opacity on mask is not supported` |
| `maskUnits` other than `objectBoundingBox` and `userSpaceOnUse`; `maskContentUnits` other than `userSpaceOnUse` | `maskUnits viewport is not supported`, `maskContentUnits objectBoundingBox is not supported` |
| `mask-type` other than `luminance` and `alpha` | `mask-type shape is not supported` |
| a number of the mask region longer than 64 characters | `invalid number "…"` with the first 64 characters |
| a mask region of zero or negative width or height | `a mask region of zero or negative size is not supported` |
| a mask in `objectBoundingBox` units on an element whose bounding box has no width or no height (a horizontal line, for example) | `a mask in objectBoundingBox units on an element with an empty bounding box is not supported` |
| `overflow` other than `visible` where it is not accepted | `overflow hidden is not supported` |
| an @-rule in a style sheet | `@-rule @media is not supported` |
| a selector with a combinator (`g rect`, `g > rect`) | `selector combinators are not supported` |
| a compound selector (`g.a`, `.a.b`) | `compound selectors are not supported` |
| a pseudo-class or pseudo-element | `pseudo-classes and pseudo-elements are not supported` |
| an attribute selector | `attribute selectors are not supported` |
| `!important` | `!important is not supported` |
| a style sheet or `style` attribute that is not well formed | `invalid style sheet`, `invalid style attribute` |
| a `style` element with another `type` or `media` | `style type text/less is not supported`, `style media print is not supported` |
| an element inside a `style` element | `elements inside <style> are not supported` |
| `width` or `height` on a `use` of a `symbol` | `width and height on a use of a symbol are not supported` |
| a `use` without a reference; `href` and `xlink:href` that differ on a `use` or gradient | `use without a reference is not supported`, `use with two different references is not supported` |
| a `use` of an element other than a shape, `g` or `symbol` | `use of <linearGradient> is not supported`, `use of the root element is not supported` |
| a `use` of a `g` or `symbol` inside a `clipPath` | `use of <g> inside a clipPath is not supported` |
| a `use` that draws itself or an element that contains it, directly or through other `use` elements | `use elements form a cycle` |
| a `symbol` with `viewBox`, `preserveAspectRatio`, `x`, `y`, `width`, `height`, `refX`, `refY` or `transform` | `symbol with a viewBox is not supported`, `symbol with preserveAspectRatio is not supported`, `width on symbol is not supported`, `transform on symbol is not supported` |
| a DOCTYPE | `DOCTYPE is not supported` |
| an entity declaration | `entity declarations are not supported` |
| an entity reference other than the five predefined | `entity reference &nbsp; is not supported` |
| a CDATA section | `CDATA sections are not supported` |
| a processing instruction | `processing instructions are not supported` |
| `spreadMethod` other than `pad` | `spreadMethod reflect is not supported` |
| `clipPathUnits` other than `userSpaceOnUse` | `clipPathUnits objectBoundingBox is not supported` |
| `clip-path` on a `clipPath` element, or on an element inside one | `clip-path on a clipPath is not supported`, `clip-path inside a clipPath is not supported` |
| a size (from the view box, or from `width` and `height`) of 0 or less | `the SVG size must be positive` |
| a width or a height below 0.01 or above 100,000 units | `the SVG width and height must each be from 0.01 to 100000` |
| a unit other than `px` (or `%` where allowed) | `the unit in "2mm" is not supported` |
| a colour outside the list above, for example `hsl()` or `var()` | `colour "hsl(0, 0%, 0%)" is not supported`, `colour "var(--fill-0, #B88CD9)" is not supported` |
| a `transform` or `gradientTransform` that is not a list of the functions above with numbers (decimal commas such as `translate(0,5, 0,5)` included) | `invalid transform` |
| a number larger than 10,000,000, also after transforms | `a number is out of range` |
| placed by an image block, a number of the drawing's transforms or gradients, scaled to the block, larger than 1,000,000,000 | `the drawing is too large or too small for the place it is drawn` (`details` also has the `path` of the image block). This upper bound is the only check on the placed numbers: "too large" and "too small" both mean that a number goes over it, through transforms that reach far beyond the drawing's own size or through a drawing so small that its block scales its transforms up many times. |
| more than 512 KB | `larger than 512 KB` |
| more than 20,000 elements | `more than 20000 elements` |
| more than 20,000 elements once `use` elements and mask content are expanded | `more than 20000 elements after use elements are expanded` |
| nested deeper than 64 levels | `nested deeper than 64 levels` |
| `use` nested deeper than 8 levels | `use elements nested deeper than 8 levels` |
| elements nested deeper than 128 levels once every `use` and mask is expanded | `nested deeper than 128 levels once use elements are expanded` |
| more than 8 style elements | `more than 8 style elements` |
| more than 64 KB of style text | `style sheets larger than 64 KB` |
| more than 2,000 style rules | `more than 2000 style rules` |
| more than 64 selectors or 64 declarations in one rule | `a style rule has more than 64 selectors`, `a style rule has more than 64 declarations` |
| more than 16 classes on one element | `an element has more than 16 classes` |
| more than 256 transparency groups | `more than 256 transparency groups` |
| more than 64 `mask` elements | `more than 64 mask elements` |
| more than 256 uses of masks | `more than 256 mask uses` |
| transparency groups nested deeper than 8 levels | `transparency groups nested deeper than 8 levels` |
| more than 256 stops in one gradient | `a gradient has more than 256 stops` |
| more than 2,000 gradient stops used in one drawing, each stop counted once per fill or stroke that uses it | `the drawing uses too many gradient stops` |
| more than 500,000 path segments in one drawing | `the drawing is too complex` |
| UTF-16, or bytes that are not UTF-8 | `UTF-16 is not supported`, `not valid UTF-8` |

## Checking an asset before a render

`checkAsset(data, options)` runs the reader a render runs for an asset on one file, and tells at once whether the file can be printed (see [render.md](render.md#checkasset)). It uses the same code, the same bounds and the same checkpoints, so for the same bytes and the same `maxImagePixels` it accepts what a render accepts and refuses with the same error, `reason` and `feature`.

What it does not cover, found by `render` only:

- refusals that depend on where the image is placed: a drawing whose transforms, scaled to its image block, are too large for the PDF (`the drawing is too large or too small for the place it is drawn`);
- the limits of the whole document: `maxPathSegments` (250,000 by default, below the 500,000 segments one drawing may have), `maxGradients`, `maxGradientStops`, `maxItems`, `maxPages`, `maxDocumentImagePixels` with the other assets, and `maxInputBytes` with the fonts, the document tree and the other assets counted. `checkAsset` counts the file alone against the default `maxInputBytes` and `maxDocumentImagePixels`.

So a file `checkAsset` accepts may still be refused by every render at the default limits: one drawing may have up to 500,000 path segments, twice the default `maxPathSegments`, and one drawing can need more than `maxItems` on its own (masked groups count 16, transparency groups 7, see [Limits](#limits)). In practice, a logo repeated in a header counts its own shapes on every page and 16 more for each of its masks: 48 to 112 for a logo with 3 to 7 masks. Whether it reaches all 200 pages the default `maxPages` allows depends on its shapes as much as on its masks; a logo with 17 masks and few shapes reaches about 96 pages at the default `maxItems`. Raise `maxItems` for long documents with such logos. A render refused at `maxItems`, `maxPathSegments`, `maxGradients` or `maxGradientStops` while the logo's drawing was counted names the logo in `details.asset`: an invoice with a shop's logo in its header may be refused with `{ limit: 'maxItems', value: 30000, asset: 'logo' }`. That names the drawing counted when the limit was passed, not the part of the document that used the most of it; to know whether the invoice fits without the logo, render it again without it.

## Checking a text before a render

`createTextChecker(options)` makes a checker whose `check(paragraph, { style, lang })` tells whether `render` would refuse the text of one paragraph or heading, and with which error (see [render.md](render.md#createtextchecker)). It runs the code that `render` runs to cut a text into runs and to look up each character, so for the same fonts, fallback fonts, style, language and `maxItems` it throws the same `MISSING_GLYPH`, `DOCUMENT_INVALID` or `LIMIT_EXCEEDED` as `render` does for the text, apart from the documented differences.

What it does not cover, found by `render` only: geometry (`LAYOUT_IMPOSSIBLE`), the limits of the whole document (`maxPages`, `maxShapedCharacters`, the document's own `maxItems` charge), assets, and `INTERNAL`.

Its bounds are its own, and each refuses (a text over one is never accepted), checked before the work they bound:

| Bound | Value | Error |
| --- | --- | --- |
| UTF-16 code units of one paragraph, a page token counted as 3 | 16,384 | `LIMIT_EXCEEDED`, `{ limit: 'maxCheckLength', value: 16384 }` |
| inlines of one paragraph | 4,096 | `LIMIT_EXCEEDED`, `{ limit: 'maxCheckInlines', value: 4096 }` |
| fonts, fallback families, font bytes | as for `render`: 64, 8, `maxInputBytes` | as for `render` |
| the copy of the paragraph | what `maxInputBytes` leaves after the fonts; a string used by several inlines counts at every use | `LIMIT_EXCEEDED`, `maxInputBytes` |

`render` takes longer left-to-right texts, so a text over a cap can be drawn by a render and still be refused by the check. A check does no shaping and its work is linear in the text. Nothing yields inside one paragraph, so a check under way holds the event loop until it ends; `timeoutMs` stops it (with `TIMEOUT`), and an aborted `signal` is read before any work. A checker holds its parsed fonts until it is dropped, outside the bound of `rememberFonts`. What its checks make of the fonts is counted against `maxFontTables` and let go once it passes half of that, when the next check reads the fonts again within its own time limit. With fonts you do not control, set `timeoutMs` on each check as well: without it, a check with a damaged font can take a very long time.

## Determinism

The same document, options, fonts and assets, the same library version and the same resolved dependencies give the same bytes on every Node.js build, whether the render runs alone or next to others, and whatever was rendered before it in the same process: fonts and texts kept across renders (see [render.md](render.md#fonts-kept-across-renders) and [render.md](render.md#texts-kept-across-renders)) and pictures kept with `rememberPictures` (see [render.md](render.md#pictures-kept-across-renders)) change the time a render takes, never its result. The renderer reads no clock for the output (the dates come from `meta.creationDate`), uses no random numbers and reads no environment.

What is tested: CI renders the fixtures and the examples on Node 22 and Node 26 (official builds) and on the Node.js packages of Alpine Linux and Fedora on Linux, and requires the same SHA-256 from all of them; the same bytes were observed on macOS (arm64) and on Linux (x86-64 and arm64). Other operating systems and processors are expected to give the same bytes, but are not tested.

Why the runtime does not matter: every compressed byte of the PDF (the content streams, the fonts, the images, rewritten and reduced PNGs and the colour profile) comes from the deflate the library pins, [pako](https://github.com/nodeca/pako) 3.0.3, and never from the zlib of the Node.js build that runs the render. Node.js builds that link the operating system's zlib, such as the packages of Alpine Linux (`apk add nodejs`) or Fedora (which uses zlib-ng), compress differently from the official builds, and a Node.js release may change its bundled zlib; neither changes the PDF. The pinned deflate gives exactly the bytes the zlib of the official Node.js builds gives, which the library used before it pinned its own, so the switch to it changed no output written on an official build. What the bytes depend on is that pinned version: a later change of it may change the bytes of every document, and is announced as such. Decompressing the PNGs and fonts you pass still uses the runtime's zlib, which cannot change the output: decompression has one right result.

Dependencies matter too. The library pins its direct dependencies exactly, but pdfkit and fontkit accept ranges of versions for some of theirs, so a later install of the same library version can resolve other versions. Commit a lockfile so that your installs stay the same.

What this means for stored files: a hash you stored of a file you stored stays valid, since the file does not change. Rendering the same input again and comparing the result with an earlier one works on any Node.js build, with the same library version and the same lockfile.

Text you format yourself is part of the input: `Intl` output for numbers and dates can differ between Node versions, because their locale data does. Format such values in your own code where the bytes must match.

The bytes are not promised to stay the same across versions of the library: the version is written into the file as the producer, and layout fixes change positions.

## Security

- Text is always text. Nothing in the document tree or in an asset is evaluated, interpreted as markup or used as a file name or address.
- Assets cannot reach files or the network. The renderer opens no files of its own and makes no requests; SVG references must point inside the same file, and DOCTYPEs and entity declarations are refused. The one file read is pdfkit's sRGB colour profile (`pdfkit/js/data/sRGB_IEC61966_2_1.icc`), which pdfkit loads from its own package directory once per process. If you bundle your application, keep pdfkit external or ship that file next to it.
- The document tree, the options, the fonts and the assets are read once, at the start of a render, into a private copy; font and asset bytes are copied. Changing them afterwards, while the render runs, has no effect.
- The library never writes the PDF names `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile`, `/SubmitForm`, `/ImportData`, `/RichMedia` or `/XFA` as PDF objects. The tests parse every PDF they validate and fail if one of these names occurs in any of its objects.
- Compressed streams are binary and can hold any byte sequence by chance, the bytes of those names included. A scanner that searches the raw file for them, instead of parsing the PDF, will now and then flag a valid file: for a short name such as `/JS` about once in 280 files of 60 KB. The same input gives the same bytes on every retry, so such a file is flagged every time.
- The limits and the time limit bound the work and memory of one render.

What the renderer does not protect against: the caller's own JavaScript. The input is expected to be plain data. Getters, proxies and other objects with code of their own run that code when the renderer reads them, before the renderer can check anything; whatever they throw becomes `DOCUMENT_INVALID`, but the code has run. Build the document from data you parsed yourself (for example with `JSON.parse`), not from objects handed to you by code you do not trust. The renderer also does not check what a document says: it lays out the text it is given.
