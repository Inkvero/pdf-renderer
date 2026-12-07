# Limits, assets, errors and guarantees

This page lists what a render accepts and refuses, the bounds on its work, the errors it reports and what it promises about its output.

## Limits

Every render runs within limits on its work and memory. Each has a default; pass `limits` (type `Partial<Limits>`; the `Limits` type lists them all) to `render` to change any of them:

```ts
const strict = await render(document, { fonts, limits: { maxPages: 20, maxInputBytes: 2_000_000 }, timeoutMs: 5_000 });
```

Each limit is a whole number of at least 0. Misspelt names are not ignored: an unknown name, or a value that is not a whole number, is `DOCUMENT_INVALID` with the path `options.limits.<name>`. Past a limit, `render` rejects with `LIMIT_EXCEEDED` and `details` `{ limit, value }`: the name of the limit and the value in force. `details.limit` may also be `maxFonts` or `maxAssets`, two fixed bounds that are not fields of `Limits` (see below). One limit is reported differently: a PNG over `maxImagePixels` is `ASSET_INVALID` naming the asset.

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
| `maxItems` | 30,000 | Positioned items and tag elements the layout makes: every text run, rectangle, line, image and SVG shape on every page (header and footer content, repeated table header rows and blocks placed on every page counted once per page they are drawn on), and every element of the tag tree. Charged while the document is laid out, before the items are made. |

Notes on the defaults:

- Gradients and SVG paths are written once per page. A logo with gradients that is repeated on every page (in a header or footer, or a placed block with `pages: 'all'`) counts once per page against `maxGradients`, `maxGradientStops` and `maxPathSegments`.
- A 300 dpi scan of a whole A4 page as a PNG (about 8.7 million pixels) is over the default `maxImagePixels`. Scale such images down before you pass them.
- The writer needs up to about 20 bytes per pixel while it embeds a PNG with transparency. Two distinct 2048 by 2048 RGBA images, the most the defaults allow, were measured at a peak of about 314 MB for the whole process.
- Each item costs about 2 to 4.5 KB from layout to the written file. At the default `maxItems`, the heaviest documents measured (30,000 one-word lines, 15,000 empty table rows, 15,000 images, or an SVG of 2,000 shapes placed 14 times) peak at 281 to 296 MB for the whole process, of which about 153 MB is the process itself with its fonts loaded. For comparison, 200 pages of prose need about 12,400 items, a 200-row table with five columns about 3,500, and the three examples between 81 and 2,042. A table with five columns takes about 17 items per row (the text runs, the rule and the `TR`, `TD` and `P` elements): raise `maxItems` for a long table, and the memory grows with it.

### Fixed bounds

These cannot be changed:

| Bound | Error |
| --- | --- |
| At most 64 fonts per render | `LIMIT_EXCEEDED`, `{ limit: 'maxFonts', value: 64 }` |
| At most 256 assets per render | `LIMIT_EXCEEDED`, `{ limit: 'maxAssets', value: 256 }` |
| Lengths, font sizes, counts, strings and language tags of the document tree within the bounds listed in [document-tree.md](document-tree.md#bounds) | `DOCUMENT_INVALID` |
| QR code modules of at least 0.1 point | `DOCUMENT_INVALID`, with the path of the QR code's `size` |
| Blocks nested at most 64 levels deep | `DOCUMENT_INVALID` |
| Objects and arrays in the input nested at most 1,000 levels deep | `DOCUMENT_INVALID` |
| A PNG of at most 8 MB and at most 4,096 pixels on a side | `ASSET_INVALID` |
| An SVG of at most 512 KB, 20,000 elements and 64 levels of nesting, 0.01 to 100,000 units wide and high | `ASSET_INVALID` |
| Words of at most 100 characters are hyphenated; longer ones are cut at the line width | none |

## Time limit and abort

`timeoutMs` (a finite number greater than 0) and `signal` (an `AbortSignal`) stop a render: past the time limit it rejects with `TIMEOUT` (`details` `{ timeoutMs }`), after an abort with `ABORTED`. A signal that is already aborted stops the render before any work.

`timeoutMs` measures wall time from the start of the render. Renders that run at the same time share one thread and take turns, so the time limit of each also counts the turns the others take: three 22-page documents started together took about 7.6 s each, against 2.6 s for one alone. Set the time limit for the load you expect, or run fewer renders at once.

Both are checked at checkpoints inside every loop whose length depends on the input: blocks, lines, break opportunities, table rows, pages, assets, the pieces of a decompressed PNG, the rows of a PNG being rewritten, the elements of an SVG and the items written to the PDF. So a render stops at the first checkpoint after the limit has passed, after a small step of work rather than at the end of the document.

The render gives way to the event loop every 50 checkpoints, between top-level blocks, pages and assets, so several renders in one process take turns and a timer that aborts the signal gets to run. One very large block (a table of thousands of rows, say) is laid out without giving way: a timer cannot abort it until it is done, but the time limit still stops it, since the clock is read at every checkpoint. A failed render leaves nothing running and no listener on the signal.

Long documents are slow (see the timings in the [README](../README.md#timings)). If you render input you do not control, set `timeoutMs`.

## Errors

`render` rejects only with a `RenderError`: for every problem with the document, the options, the fonts or the assets, and with the code `INTERNAL` for anything else. It has a `code` (type `RenderErrorCode`), a `message` for people and `details` for programs:

| Code | When | `details` |
| --- | --- | --- |
| `DOCUMENT_INVALID` | The document tree or the options are malformed or outside their bounds, or the options have an unknown key; a font cannot be read, is a variable font or a collection, or is registered twice; no face is registered for a family, weight and style that the text uses; a QR payload cannot be encoded, or its modules would be smaller than 0.1 point. | `path`: in the tree relative to the document (`meta.title`, `content[0].rows[1][0]`, `page.header.content[0]`), in the options starting with `options.` (`options.limits.maxPages`, `options.fonts[0].data`, `options.assets.logo.data`, `options.timeoutMs`, `options.signal`). `family` and `reason` for a font file; `family`, `weight` and `italic` for a missing face. |
| `MISSING_GLYPH` | A character that is drawn is not in the font used for it. | `char` (for example `U+20AC`) and `font` (for example `Inter-400-normal`). |
| `ASSET_INVALID` | An asset is malformed, outside the accepted PNG or SVG subset, over `maxImagePixels`, or named by an image but not passed; or an SVG drawing is too large or too small for the image block that places it. | `asset` and `reason`; for an SVG refused where it is placed, also the `path` of the image block. |
| `LIMIT_EXCEEDED` | A limit or a fixed bound is passed. | `limit` (a field of `Limits`, or `maxFonts` or `maxAssets`) and `value`. |
| `TIMEOUT` | The render took longer than `timeoutMs`. | `timeoutMs`. |
| `ABORTED` | The signal was aborted. | none. |
| `LAYOUT_IMPOSSIBLE` | The content cannot be laid out: a piece taller than the page body, content kept together that does not fit on a page, content wider than its column, a band that reaches into the page body. | `path` of the block. |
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

The size checks below are made from the header before any image data is decompressed, and the image data of a rewritten file is decompressed only up to the length its header implies. The rewritten file is compressed at zlib level 4, in slices with a time check between them, so it can be larger than the original: compressing harder takes seconds for images of few distinct colours.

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

- the elements `svg`, `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `defs`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `title` and `desc`;
- the size from `viewBox`, or else from `width` and `height` (plain numbers or `px`);
- the presentation attributes `fill`, `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit`, `fill-rule`, `clip-rule`, `clip-path`, `display`, `visibility`, `stop-color` and the opacity properties at full opacity, both as attributes and in an inline `style` attribute (which wins);
- colours as `#rgb`, `#rrggbb`, `rgb(r, g, b)` with whole numbers or percentages, the 16 basic colour names and `currentColor` (drawn black);
- `transform` with `matrix`, `translate`, `scale`, `rotate`, `skewX` and `skewY`;
- linear and radial gradients in both unit modes (`objectBoundingBox`, `userSpaceOnUse`) with `gradientTransform`, and clip paths in user space;
- the five predefined entities and numeric character references.

Other attributes, such as `stroke-dasharray` or `font-family`, are ignored. The drawing is scaled to the size of the image block; its own size only gives the aspect ratio.

One refusal below depends on the image block as well as on the file: a drawing whose transforms reach millions of times its own size, scaled up to its block, would put numbers into the PDF that PDF/A does not allow (no integer beyond 2,147,483,647), so it is refused with `the drawing is too large or too small for the place it is drawn`. The same file can be accepted in a smaller block.

SVG files saved by design tools often carry `<style>` elements, `<metadata>` and elements of the editor that this subset refuses by design (`element <style> is not supported`, for example). Run such a file through an SVG optimiser that inlines styles and removes metadata before you pass it as an asset, and check the result.

Refused with `ASSET_INVALID`, among others. Where the reason names an element, attribute or value, the table shows the exact string for one example; angle brackets are part of the string only where shown (`element <script> is not supported`).

| Case | `reason` |
| --- | --- |
| any other element, for example `script`, `image`, `use`, `text`, `style`, `filter`, `mask`, `pattern`, `marker`, `foreignObject` | `element <script> is not supported` (the element name in angle brackets) |
| a nested `svg` element | `nested <svg> is not supported` |
| any `href` or `xlink:` attribute, any event attribute (`onload`, ...) | `attribute onload is not supported`, `attribute xlink:href is not supported` (the attribute name as written) |
| `javascript:` or `data:` in any value | `javascript: is not supported`, `data: is not supported` |
| a `url()` that is not a reference to an element of the same document | `only same-document references url(#id) are supported` |
| a reference to an id that does not exist | `reference #sky not found` |
| opacity other than full | `transparency is not supported` |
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
| a colour outside the list above | `colour "hsl(0, 0%, 0%)" is not supported` |
| a number larger than 10,000,000, also after transforms | `a number is out of range` |
| placed by an image block, a number of the drawing's transforms or gradients, scaled to the block, larger than 1,000,000,000 | `the drawing is too large or too small for the place it is drawn` (`details` also has the `path` of the image block) |
| more than 512 KB | `larger than 512 KB` |
| more than 20,000 elements | `more than 20000 elements` |
| nested deeper than 64 levels | `nested deeper than 64 levels` |
| more than 256 stops in one gradient | `a gradient has more than 256 stops` |
| more than 2,000 gradient stops used in one drawing, each stop counted once per fill or stroke that uses it | `the drawing uses too many gradient stops` |
| more than 500,000 path segments in one drawing | `the drawing is too complex` |
| UTF-16, or bytes that are not UTF-8 | `UTF-16 is not supported`, `not valid UTF-8` |

## Determinism

The same document, options, fonts and assets, the same library version and the same resolved dependencies give the same bytes on official Node.js builds, which bundle their own zlib, whether the render runs alone or next to others. The renderer reads no clock for the output (the dates come from `meta.creationDate`), uses no random numbers and reads no environment.

What is tested: CI renders the fixtures and the examples on Node 22 and Node 26 on Linux and requires the same SHA-256 from both, and the same bytes were observed on macOS (arm64) and on Linux (x86-64 and arm64). Other operating systems and processors are expected to give the same bytes, but are not tested.

Why the runtime matters: the PDF writer (pdfkit) compresses the content streams, the fonts, the images and the colour profile with the zlib of the Node.js build that runs it. Official Node.js builds bundle their own copy of zlib, so they compress alike. Node.js builds that link the operating system's zlib, such as the packages of Alpine Linux (`apk add nodejs`) or Fedora (which uses zlib-ng), compress differently: the same input then gives a valid PDF with the same content, but different bytes and a different hash. A future Node.js release that changes its bundled zlib could do the same.

Dependencies matter too. The library pins its direct dependencies exactly, but pdfkit and fontkit accept ranges of versions for some of theirs, so a later install of the same library version can resolve other versions. Commit a lockfile so that your installs stay the same.

What this means for stored files: a hash you stored of a file you stored stays valid, since the file does not change. What depends on the runtime is rendering the same input again and comparing the result with an earlier one: do that on the same kind of Node.js build, with the same lockfile.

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
