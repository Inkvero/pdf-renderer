# Limits, assets, errors and guarantees

This page lists what a render accepts and refuses, the bounds on its work, the errors it reports and what it promises about its output.

## Limits

Every render runs within limits on its work and memory. Each has a default; pass `limits` (type `Partial<Limits>`; the `Limits` type lists them all) to `render` to change any of them:

```ts
const strict = await render(document, { fonts, limits: { maxPages: 20, maxInputBytes: 2_000_000 }, timeoutMs: 5_000 });
```

Each limit is a whole number of at least 0. Misspelt names are not ignored: an unknown name, or a value that is not a whole number, is `DOCUMENT_INVALID` with the path `limits.<name>`. Past a limit, `render` rejects with `LIMIT_EXCEEDED` and `details` `{ limit, value }`: the name of the limit and the value in force. One limit is reported differently: a PNG over `maxImagePixels` is `ASSET_INVALID` naming the asset.

| Limit | Default | What it counts |
| --- | --- | --- |
| `maxPages` | 200 | Pages of the document. Pagination stops as soon as content reaches the page after the last one allowed. |
| `maxInputBytes` | 8,000,000 | The size of the input: the bytes of every font and asset, plus the document tree counted as 8 bytes for every value (object, array, string, number, boolean, null) and the UTF-8 length of every string and object key. Checked first, before the document is validated or any font or asset is read. |
| `maxGradientStops` | 20,000 | Gradient stops in the PDF, for every gradient written; a gradient drawn again on the same page with the same transform counts once. |
| `maxGradients` | 3,000 | Gradients in the PDF: every SVG shape painted with a gradient is one, except that the same gradient drawn again on the same page with the same transform counts once. |
| `maxImagePixels` | 4,194,304 | Pixels (width times height) of one PNG asset: a 2048 by 2048 image. Over it is `ASSET_INVALID`, found before the image data is read. |
| `maxDocumentImagePixels` | 8,388,608 | Pixels of all PNG assets together: two images of 2048 by 2048. Every asset passed is counted, used or not, since each is decompressed to be checked; the same bytes under two names count once. |
| `maxPathSegments` | 250,000 | Segments (move, line, curve, close) of the SVG paths and clip paths in the PDF, for every placement on every page. |
| `maxShapedCharacters` | 5,000,000 | Characters handed to the text shaper, in all. Text measured again in the same style is usually remembered and not counted again. A backstop for runaway text work, not a measure of document size. |

Notes on the defaults:

- Gradients and SVG paths are written once per page. A logo with gradients that is repeated on every page (in a header or footer, or a placed block with `pages: 'all'`) counts once per page against `maxGradients`, `maxGradientStops` and `maxPathSegments`.
- A 300 dpi scan of a whole A4 page as a PNG (about 8.7 million pixels) is over the default `maxImagePixels`. Scale such images down before you pass them.
- The writer needs up to about 20 bytes per pixel while it embeds a PNG with transparency. Two distinct 2048 by 2048 RGBA images, the most the defaults allow, were measured at a peak of about 314 MB for the whole process.

### Fixed bounds

These cannot be changed:

| Bound | Error |
| --- | --- |
| At most 64 fonts per render | `LIMIT_EXCEEDED`, `{ limit: 'maxFonts', value: 64 }` |
| At most 256 assets per render | `LIMIT_EXCEEDED`, `{ limit: 'maxAssets', value: 256 }` |
| Blocks nested at most 64 levels deep | `DOCUMENT_INVALID` |
| Objects and arrays in the input nested at most 1,000 levels deep | `DOCUMENT_INVALID` |
| A PNG of at most 8 MB and at most 4,096 pixels on a side | `ASSET_INVALID` |
| An SVG of at most 512 KB, 20,000 elements and 64 levels of nesting | `ASSET_INVALID` |

## Time limit and abort

`timeoutMs` (a finite number greater than 0) and `signal` (an `AbortSignal`) stop a render: past the time limit it rejects with `TIMEOUT` (`details` `{ timeoutMs }`), after an abort with `ABORTED`. A signal that is already aborted stops the render before any work.

Both are checked at checkpoints inside every loop whose length depends on the input: blocks, lines, break opportunities, table rows, pages, assets, the pieces of a decompressed PNG, the elements of an SVG and the items written to the PDF. So a render stops at the first checkpoint after the limit has passed, after a small step of work rather than at the end of the document.

The render gives way to the event loop every 50 checkpoints, between top-level blocks, pages and assets, so several renders in one process take turns and a timer that aborts the signal gets to run. One very large block (a table of thousands of rows, say) is laid out without giving way: a timer cannot abort it until it is done, but the time limit still stops it, since the clock is read at every checkpoint. A failed render leaves nothing running and no listener on the signal.

Long documents are slow (see the timings in the [README](../README.md#timings)). If you render input you do not control, set `timeoutMs`.

## Errors

`render` rejects with a `RenderError` for every problem with the document, the options, the fonts or the assets. It has a `code` (type `RenderErrorCode`), a `message` for people and `details` for programs:

| Code | When | `details` |
| --- | --- | --- |
| `DOCUMENT_INVALID` | The document tree or the options are malformed, or the options have an unknown key; a font cannot be read, is a variable font or a collection, or is registered twice; no face is registered for a family, weight and style that the text uses; a QR payload cannot be encoded. | `path` for the tree and the options; `family` and `reason` for a font file; `family`, `weight` and `italic` for a missing face. |
| `MISSING_GLYPH` | A character that is drawn is not in the font used for it. | `char` (for example `U+20AC`) and `font` (for example `Inter-400-normal`). |
| `ASSET_INVALID` | An asset is malformed, outside the accepted PNG or SVG subset, over `maxImagePixels`, or named by an image but not passed. | `asset` and `reason`. |
| `LIMIT_EXCEEDED` | A limit or a fixed bound is passed. | `limit` and `value`. |
| `TIMEOUT` | The render took longer than `timeoutMs`. | `timeoutMs`. |
| `ABORTED` | The signal was aborted. | none. |
| `LAYOUT_IMPOSSIBLE` | The content cannot be laid out: a piece taller than the page body, content kept together that does not fit on a page, content wider than its column, a band that reaches into the page body. | `path` of the block. |

Fonts and assets are checked before layout. Glyphs and layout problems are found while the content is laid out, so with several problems in one document the one layout reaches first is reported.

## PNG

Accepted: 8-bit RGB, RGB with alpha (transparency works), greyscale (1, 2, 4 or 8 bits) and greyscale with alpha, and palette images (1, 2, 4 or 8 bits). Transparency in a palette image needs 8 bits per pixel.

Refused with `ASSET_INVALID`, `details.reason` being exactly:

| Case | `reason` |
| --- | --- |
| more than 8 MB | `larger than 8 MB` |
| more than 4,096 pixels on a side | `larger than 4096 pixels on a side` |
| more pixels than `maxImagePixels` | `more than 4194304 pixels (maxImagePixels)` (with the limit in force) |
| 16 bits per sample | `16-bit PNG is not supported` |
| interlaced | `interlaced PNG is not supported` |
| transparency by colour key (`tRNS` in a greyscale or RGB image) | `transparency by colour key (tRNS) is not supported; use an alpha channel` |
| palette transparency below 8 bits per pixel | `palette transparency needs 8 bits per pixel` |
| a `tRNS` chunk that does not list all entries of a 256-colour palette | `palette transparency must list all 256 entries` |
| a suggested palette (`PLTE`) in an RGB or RGBA image | `a suggested palette (PLTE) in a truecolour PNG is not supported` |

A file that is not a well-formed PNG is refused as well, with reasons such as `not a PNG file`, `chunk CRC mismatch`, `truncated chunk`, `missing IHDR`, `missing IDAT`, `missing IEND`, `invalid PLTE`, `invalid tRNS`, `unknown critical chunk` followed by the chunk type, or `image data is damaged`.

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
| a unit other than `px` (or `%` where allowed) | `the unit in "2mm" is not supported` |
| a colour outside the list above | `colour "hsl(0, 0%, 0%)" is not supported` |
| a number larger than 10,000,000, also after transforms | `a number is out of range` |
| more than 512 KB | `larger than 512 KB` |
| more than 20,000 elements | `more than 20000 elements` |
| nested deeper than 64 levels | `nested deeper than 64 levels` |
| more than 256 stops in one gradient | `a gradient has more than 256 stops` |
| more than 2,000 gradient stops used in one drawing, each stop counted once per fill or stroke that uses it | `the drawing uses too many gradient stops` |
| more than 500,000 path segments in one drawing | `the drawing is too complex` |
| UTF-16, or bytes that are not UTF-8 | `UTF-16 is not supported`, `not valid UTF-8` |

## Determinism

The same document, options, fonts and assets give the same bytes with the same version of the library, on any supported Node version, whether the render runs alone or next to others. The renderer reads no clock for the output (the dates come from `meta.creationDate`), uses no random numbers and reads no environment.

What is tested: CI renders the fixtures and the examples on Node 22 and Node 26 on Linux and requires the same SHA-256 from both, and the same bytes were observed on macOS (arm64) and on Linux (arm64 and x86-64). Other operating systems and processors are expected to give the same bytes, but are not tested.

Text you format yourself is part of the input: `Intl` output for numbers and dates can differ between Node versions, because their locale data does. Format such values in your own code where the bytes must match.

The bytes are not promised to stay the same across versions of the library: the version is written into the file as the producer, and layout fixes change positions.

## Security

- Text is always text. Nothing in the document tree or in an asset is evaluated, interpreted as markup or used as a file name or address.
- Assets cannot reach files or the network. The renderer opens no files and makes no requests; SVG references must point inside the same file, and DOCTYPEs and entity declarations are refused.
- The document tree, the options, the fonts and the assets are read once, at the start of a render, into a private copy; font and asset bytes are copied. Changing them afterwards, while the render runs, has no effect.
- The tests scan every PDF they validate for the name tokens `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile`, `/SubmitForm`, `/ImportData`, `/RichMedia` and `/XFA`, and fail if one occurs.
- The limits and the time limit bound the work and memory of one render.

What the renderer does not protect against: the caller's own JavaScript. The input is expected to be plain data. Getters, proxies and other objects with code of their own run that code when the renderer reads them, before the renderer can check anything; whatever they throw becomes `DOCUMENT_INVALID`, but the code has run. Build the document from data you parsed yourself (for example with `JSON.parse`), not from objects handed to you by code you do not trust. The renderer also does not check what a document says: it lays out the text it is given.
