# @inkvero/pdf-renderer

## 0.23.0

### Minor Changes

- 03d23c7: Add `meta.custom`: named text values of your own, written into the PDF, for example `custom: { FormRevision: '3' }`. Each value is written as an entry of the document information dictionary and as a property in the XMP metadata (namespace `http://ns.adobe.com/pdfx/1.3/`, prefix `pdfx`, with the extension schema description PDF/A requires), so standard PDF readers show it and the file stays PDF/A-2a. The accepted form is fixed and anything outside it is `DOCUMENT_INVALID`: at most 32 keys of 1 to 64 ASCII letters and digits, a letter first, none of them a standard entry such as `Title` or `Producer`; values of 1 to 4,096 UTF-16 code units without control characters, lone surrogates or noncharacters; at most 16,384 bytes in all. Without `custom`, or with `custom: {}`, every PDF is the same bytes as before. `meta.templateVersion` is unchanged: it is returned in the render result and not written into the file; to have it in the file, also give it in `meta.custom`.

## 0.22.0

### Minor Changes

- 26fdff7: When `render` rejects with `LIMIT_EXCEEDED` for `maxItems`, `maxPathSegments`, `maxGradients` or `maxGradientStops` while the drawing of an SVG asset is being counted, `details` now also hold `asset`, the key of that asset in `options.assets`: for example `{ limit: 'maxItems', value: 30000, asset: 'logo' }`. This covers a drawing where an image block places it, in headers, footers, repeated table header rows and blocks placed on every page, and as it is written into the PDF. It names the drawing that was being counted when the limit was passed, not the asset that used the most, so a caller that wants to know whether the document fits without it renders it again without that asset. When anything else passes the limit (text, tables, lines, QR codes, PNG images, tag elements), `details` stay `{ limit, value }`, with no `asset` key. Which error is thrown, when, and its message do not change. See [Limits](docs/limits.md#limits).

## 0.21.1

### Patch Changes

- 7326c66: Render faster with CFF fonts and with fonts laid out by Apple layout tables (`morx`). A render keeps the outline of each glyph it draws until it ends, so that an outline asked for again is not made again; the kept outlines count against the memory the fonts of the render may take, up to 16,777,216 bytes. A render whose outlines pass that, or that would otherwise be refused for memory, lets them go and makes each outline again when it is asked for, so no document is refused for the outlines it keeps. The PDF is the same bytes.

## 0.21.0

### Minor Changes

- fc183aa: In a table with `splitRows`, a body row that does not fit the rest of the page is now cut where it stands also when it is kept with what stands before it: the header rows, a heading, or a group with `keepWithNext`. Before, such a row moved to the next page together with them whenever anything stood before them on the page, even when the row was taller than a page, so a long description or note under a header row or a heading left the rest of the page empty and the table took a page more. Now the header rows (or the heading, or the group) and the first piece of the row stay on the page, and the row continues below the header rows on the next one. The rules for a cut are those of every other row: every cell starts on the page, widow and orphan control and a heading kept with the line after it hold inside each cell, and empty lines stay with their neighbours. Where no cut there meets them, the row moves with what it is kept with. Where they start the page, nothing changes: their ordinary spacers are dropped first, and the row is placed whole or cut below them. The last rows kept together by `keepLastRows` are laid out as before.
  
  Behaviour change: tables with such a row lay out differently. The page the table starts on now holds the first piece of the row instead of leaving the rest of it empty, which often saves a page, and the first line of a group kept with the table no longer stands alone at the end of that page. A row that would fit a page whole but not the rest of the current one is now cut too, as a row that is not kept is. Because such rows now fill the page they are reached on, the content after them moves up too, so a long document can take fewer pages in all. Documents without such a row keep their bytes. See `docs/document-tree.md`.
- 7e76838: Add the render option `maxImageResolution`, in pixels per inch (a whole number from 72 to 1,200): each PNG picture is embedded with no more pixels than its widest drawing needs at that resolution, each pixel the exact area average of the pixels under it, so that a large photo or a signature from a tablet no longer makes the PDF large. One copy serves every drawing of a file, the drawn size does not change, SVG drawings are not affected, and a picture whose reduction would not be smaller is embedded as given. Without the option every PDF is the same bytes as before.

## 0.20.1

### Patch Changes

- b279dca: Font files are checked more strictly and read within bounds that follow from their size, and `timeoutMs` holds while a font is read or a text is laid out. In a TrueType font, the glyph offsets must ascend: the outline of each glyph starts at or after that of the glyph before it. A font that does not meet this is refused with `DOCUMENT_INVALID`, naming the family and the reason. WOFF2 files, which were not drawn correctly, are refused with `DOCUMENT_INVALID`. Colour fonts (with `COLR` and `CPAL` tables), whose colour glyphs were not drawn, are refused with `DOCUMENT_INVALID` and a reason that says colour fonts are not supported. The output for sound fonts does not change. See [Font files](docs/limits.md#font-files).
  
  WOFF files are now kept across renders like TrueType and OpenType files, so later renders with the same WOFF file use it as parsed the first time. A WOFF file counts against `maxInputBytes` by its size as passed; the WOFF files of one render or text checker may unpack to at most 4 times `maxInputBytes` together.
  
  A text checker used for many checks stays within the memory its fonts may take (`maxFontTables`): once what its checks have made of the fonts passes half of that, the next check reads the fonts again within its own `timeoutMs` and `signal`, and lets go of what was made. A single check whose text alone needs more than that is refused with `LIMIT_EXCEEDED`, and the checks after it go on. The memory the fonts of one render may take is counted from each font's file, what the font library makes of its tables (by the size of each part, when it is first read), each glyph by its kind, the last text laid out in each font, and what drawing holds while it runs; the bound follows `maxInputBytes`, so a host that passes more or larger fonts in one render raises `maxInputBytes` for them.
  
  Documents that use very many different characters of an OpenType font with CFF outlines, such as a font for Chinese, Japanese or Korean, need less memory: the outline of a glyph is kept only while it is written into the file. Such fonts are drawn as before, byte for byte.
  
  The work of laying out a text in a font is counted and bounded, in a render and in a text checker alike. A font whose layout tables would make each glyph slow to set up is refused when it is read, in a render and when a text checker is made (see Font files in the limits). If the fonts are not under your control, set `timeoutMs` for renders and for checks: without it, a damaged font can make one take a very long time.
  
  The errors that `render` and text checks reject with do not keep the fonts of that render or check alive, and neither does the document a render writes once its output has ended or the render has stopped.
  
  Rendering within these bounds costs some speed: with some fonts a render takes up to about 30 % longer, with most fonts much less. We expect to improve this in a later release.
- b1e50f3: Docs: the first renders of a process now say that `rememberText: true` on a small share of a CPU makes the early documents slower for longer, and that it pays in long-lived processes and large runs.
  
  A test no longer fails on the peak memory of the process, which it now reports.

## 0.20.0

### Minor Changes

- 8ee2ce8: New render option `rememberText`: with `rememberText: true`, a render keeps the texts it shapes, and a later render in the same process that sets the same text in the same font file with the same features uses them instead of shaping it again, which makes runs of similar documents (letters from one sender, say) faster. The result is the same bytes as without it. Like the faster font tables, it needs fontkit exactly as published: with another version or a bundled or minified copy, renders keep no texts. It is off by default, because it keeps the text of the documents in memory: at most 4,000,000 bytes, the least recently used forgotten first, and a render keeps and looks up texts only until it has kept half of that since it last found one.
  
  New function `clearMemory()`: empties what renders keep across renders in the process, the parsed fonts included; `clearMemory({ fonts: false })` keeps the fonts and empties the rest, for example between the documents of two clients.
  
  New function `fontLookups()`: tells whether `render` lays text out with the faster font tables, `{ fast: true }`, or why not: `{ fast: false, reason: 'version' }` when the installed fontkit's code is not that of the version this package depends on (another version, or a copy rewritten by a bundler or a minifier), `'shape'` when its code is that version's but its functions are not where that version has them. Renders say nothing of it, so an application that counts on the speed can assert `fontLookups().fast` in its own tests. It does not tell how a given font file is laid out: one past the bounds of the tables is laid out as before.
- a1a35ac: Keep PNG pictures across renders when `rememberPictures: true` is passed: a later render with the same PNG file takes what was read and compressed from it before instead of decoding and compressing its pixels again. The result is the same bytes, and every limit and error is as without it. At most 8 files and 32,000,000 bytes are kept, the one used longest ago forgotten first; `clearMemory()` empties it. Off by default.

## 0.19.2

### Patch Changes

- 7d2ce69: Text is laid out faster. Most of the time of an ordinary document went to the font library looking every glyph up in every rule of the font's features (ligatures, contextual forms, kerning) one by one. The renderer now looks a glyph up only in the rules that can apply to it, remembers which rules a set of features uses, and keeps the character map and the glyph classes of each font file as tables. The output is the same, byte for byte. A process that renders document after document in the same fonts gains the most: the tables are kept with the fonts it keeps (`rememberFonts`). They are bounded: at most 1 MB a font file and 8 MB in all, and a font past a bound is laid out as before. This needs the font library this package depends on exactly as it is published; a copy rewritten by a bundler or a minifier is used as it is. See `docs/limits.md` and `docs/render.md`.

## 0.19.1

### Patch Changes

- 8c6d360: A render that is given the same font files as an earlier one no longer copies and hashes them again: it compares the bytes with the copies earlier renders made, while they are still held, and takes an equal one. A process that renders document after document in the same fonts saves that work in every render. The output, the limits and the errors are unchanged, also when an array is changed after a render, during one or between renders that run side by side: a render always uses the bytes the array held when it read its options. Up to 64 copies are held for the comparison, weakly, so a copy the font memory forgets can still be freed. See `docs/render.md`.

## 0.19.0

### Minor Changes

- 37ba4ea: A line end in a text now starts a new line whichever character wrote it: besides the newline (`\n`) and the carriage return with newline (`\r\n`), a carriage return alone (`\r`), a vertical tab (U+000B), a form feed (U+000C), U+0085, the line separator U+2028 and the paragraph separator U+2029. Before, a carriage return, a vertical tab and a form feed were removed, so the two words around one joined, on the page and in every reader of the tag tree; U+0085, U+2028 and U+2029 failed the render with `MISSING_GLYPH`, unless a font mapped them, and then the character was drawn, and left in the text read back where the font of the text itself mapped it. They are now all laid out, drawn and read back exactly as a newline, and a form feed starts a line, not a page.
  
  Documents that hold one of these characters other than in `\r\n` change their layout: they have more lines, and perhaps more pages, and a `keep`, a band, a placed block or a page limit that the added lines no longer fit may now fail a render that succeeded. A text with something visible that ends in one of them gets an empty last line, as one that ends in a newline does. `\r\n` is still one line end, also where the carriage return ends one inline and the newline starts the next; any other pair is two, so `\r\r\n` and `\n\r` give two line ends, and a carriage return, a zero-width space and a newline give two as well. A document that holds none of these characters is written byte for byte as before, and its errors are unchanged. See `docs/document-tree.md`.

## 0.18.3

### Patch Changes

- 0bf821b: Line breaking takes less time on some texts.

## 0.18.2

### Patch Changes

- 2a65ab8: Simplify how the order of right-to-left text is computed. The output does not change.

## 0.18.1

### Patch Changes

- 4589e69: Rendering text with OpenType features no longer does work for features the font does not have.

## 0.18.0

### Minor Changes

- 90b791b: New: `createTextChecker(options)` makes a checker that tells whether `render` would refuse the text of one paragraph or heading, and with which error, without a document or a layout. `checker.check(paragraph, { style, lang })` throws the same `RenderError` that `render` throws for that text (`MISSING_GLYPH` for a character no font the text may come from has, a private-use character or a character refused by a right-to-left rule; `DOCUMENT_INVALID` for a face that is not among the fonts or a style change inside a Hebrew or Arabic word; `LIMIT_EXCEEDED` for the piece bound `maxItems` and the fixed right-to-left bounds), with the same `char`, `reason` and `font`. Use it, for example, to refuse a character that cannot be printed while an answer is typed into a form. The check has bounds of its own: 16,384 code units and 4,096 inlines, refused with `LIMIT_EXCEEDED` and `maxCheckLength` or `maxCheckInlines`. Where `render` and the check differ (a hyphen added at a line break in a face without one, the space at the end of a line in a face without one, the order of two characters on one right-to-left line, the geometry and the limits of the whole document, the caps, the form of the path) is listed in `docs/render.md`. `render` itself gives the same bytes and errors as before.

## 0.17.0

### Minor Changes

- 995a4ba: A newline (`\n`) followed by more visible text (any character other than white space, newlines, the characters that are never drawn and the direction characters, as defined under Tags in `docs/document-tree.md`) in a paragraph or heading is now read as a space through the tag tree. Before, `Door 3.\nPlease ring` was read by a screen reader, or by a tool that extracts text by structure, as `Door 3.Please ring`, the two words joined; it is now read as `Door 3. Please ring`. The space is drawn by itself at the end of the line, in the font of the last run, and takes no room, as for a line broken at a space.
  
  This changes the bytes of existing documents: every document with a newline followed by more visible text is written differently after the update (one extra positioned space for each such line, a few bytes each). Its visible page, its layout and the text taken by position on the page (for example by `pdftotext`) do not change, and a document without such a newline is written byte for byte as before.
  
  Where the font of the last run on a line has no space, a line that a newline ends gets no space, as before, and the render does not fail with `MISSING_GLYPH` for that. A line broken at a space still needs a space in that font. A reader may attach a line-end space to the piece that follows it when other text follows on the same line. See `docs/document-tree.md`.

## 0.16.1

### Patch Changes

- 25a5ba5: Rendering is faster on documents with much text. The output is unchanged. A render now keeps up to about 15 MB more memory while it runs, released when it ends.

## 0.16.0

### Minor Changes

- 142aecf: A line may now break at a space directly before a middle dot (U+00B7), so text joined with ` · ` wraps before the dot, as it does in other common engines. A paragraph without a space directly before a middle dot is laid out exactly as before. In a paragraph with one, lines may break before the dot, and the text on each side of the pair is hyphenated as a piece of its own, so a long word before or after the dot may now be hyphenated where it was cut or left whole before. An existing document with a space before a middle dot may therefore lay out differently after the update: its lines, its page count and the hyphenation beside the dot may change. To keep the dot with the word before it, write a no-break space (U+00A0) before the dot instead of a space: the line then never breaks before the dot, unless the word, the no-break space and the dot together are wider than a line. This is not the earlier layout: the no-break space keeps its width where a line starts.

## 0.15.0

### Minor Changes

- f3ce03f: `checkbox` and `choices` take three new optional keys. `drop` sets how far the bottom edge of the square sits below the first baseline of its label (0 to the square's `size`, default 0: on the baseline); the block grows to hold a dropped square. `thickness` sets the stroke width of the square (above 0 and at most 10 points, default 0.5), and `markThickness` the stroke width of the cross of a checked square (same range; it follows `thickness` unless given). Output without these keys, or with them at their defaults, is unchanged. See `docs/document-tree.md`.

## 0.14.1

### Patch Changes

- 626fc05: Replace the example letter, invoice and form, and their images, with generic documents. No change in behaviour.

## 0.14.0

### Minor Changes

- c5ed81f: New block `beside({ side, width, gap?, content })`: a flow of blocks beside one fixed block at the right. The content (paragraphs, headings, groups, spacers, tables with `splitRows` and their repeated headers) is laid out in the width left of the side and paginated like the body; the side is laid out whole beside the top of the content's first block, on the page where the content starts, and its column stays reserved, and empty, for the whole flow. What follows starts below the taller of the two. When the side does not fit in what is left of a page, the whole block (the side and the first piece of the content) starts on the next page; spacers before the content stay in front of it as in the body; a side taller than the page body is `LAYOUT_IMPOSSIBLE`. Allowed in the main flow only: refused with `DOCUMENT_INVALID` in a table or grid cell, a box, a placed block, a header or a footer, and a page break, a section, a placed block or another `beside` block is refused in its content; a group with `keepWithNext` that ends with a `beside` block whose content ends with a table with `splitRows` is refused, as one ending with such a table is. A document without the block gives the same bytes as before. A part whose advance is wider than its column is refused with `LAYOUT_IMPOSSIBLE` whatever its alignment, unlike a right-aligned table column; a PNG image laid out at a width or height of 0 is drawn at its own size and can leave its column, here as in table cells and the body, and an SVG image is then drawn at size 0; the width check is on the advance of the glyphs, which never leave their column, while their ink may reach past it in proportion to their size (about a tenth of the size for italic letters, more for some accented letters, marks and symbols). See `docs/document-tree.md`.

## 0.13.0

### Minor Changes

- 64527e7: In headers and footers (`header`, `footer`, `firstHeader`, `firstFooter`), a page count is now laid out as wide as the final page count, and a page number as wide as the widest page number the document prints, measured in the token's own font, size and features. An `auto`-width column, a grid or a line around a page number gets the width of the numbers actually printed, the same on every page, and no number in a header or footer is drawn outside the column or cell of its table or grid, or outside the band. Previously every token was measured as three digits. A footer with page numbers in an `auto`-width column, such as the one in the invoice example, is therefore laid out to the real numbers and its bytes change; bands without page tokens keep their output. In a fixed-width column, or any line whose width does not depend on the token, the output is unchanged when the line fits on one line both with three digits and with the real numbers; a line that wrapped only because of the three-digit reserve may now fit on one line, and with numbers wider than three digits a line may now wrap. With tabular figures (`tnum`), every page number with as many digits as the page count has the same width. Inside a box, a number may reach into the box's inset, as other text can. In the page body and in placed blocks a token still reserves the width of three digits, and a wider number is drawn past its line there. A header or footer that fitted with three digits but not with the real numbers now fails with `LAYOUT_IMPOSSIBLE`: for example a fixed column too narrow for the real page count fails with "the content of a cell is wider than its column". A line with a page number or count in a header or footer is held to its column on both edges, whatever its alignment or direction, so a right-aligned column too narrow for the real number fails the same way, and a token line outside a cell that is wider than the band fails with "the footer is wider than the page body" (or `header`, `firstHeader`, `firstFooter`). A band that does not fit with three digits still fails, even where the real numbers would fit.

## 0.12.0

### Minor Changes

- 477ba3f: A character drawn from a fallback font no longer moves its line. A line takes its ascent, descent and cap height from the face its text's style names, at the run's size, so a fallback glyph does not change the line or the lines after it; a glyph taller than that face may reach into the space above, and a line of only such characters is as tall as a line in that face even when the fallback font is smaller. Documents that hold such characters, Hebrew or Arabic taken from a fallback font included, change their layout; documents without them keep their bytes. A larger run in the text face, or a run whose style names another font, still counts for its line as before. A document mainly in Hebrew or Arabic should name a face for that script as its text face.

## 0.11.0

### Minor Changes

- 16ed6c4: Add `leading` to the document's `style`: `'around'` (the default, as before) or `'between'`. With `'between'` the extra line distance lies only between lines: a line runs from the cap height of its tallest run to its baseline, a paragraph from its first cap top to its last baseline, and a line fits a page when its baseline fits. A table row is its inset, its cell lines and its inset; a box ends at its last baseline plus its inset; the first line of a page, a cell, a box, a header or a placed block has its cap top at the top. `{ em }` line heights are taken against the paragraph's own size in this model. The option holds for the whole document and is refused on a block. Documents that do not set it, or set `'around'`, are laid out exactly as before.

## 0.10.0

### Minor Changes

- 39a13b2: Add `autoShrink` to `table` and `grid`: `'proportional'` (the default, as before) or `'fair'`. When the `auto` columns do not fit, `'fair'` lets the columns that are no wider than an equal share of the room keep their width, and divides what is left equally between the others, so a short value that cannot be broken, such as a date or an account number, is not cut while a long label wraps. Documents that do not set the option are laid out as before. The type `AutoShrink` is exported.
- 6ed7df3: A piece of text without letters, such as a date, an amount, a number or a stretch of punctuation, is now shaped with the script of the text around it. Before, it was shaped with the font's default script, which in some fonts applies its kerning differently from the script of the surrounding text: in Inter, the default script applies the kerning twice, so a piece standing alone, such as an amount alone in a table cell, was drawn narrower than the same characters inside a sentence: at 10 pt by up to a few points, more for longer pieces and bolder weights (the date `06.07.1997` by 3.1 pt in Regular and in Bold, `1,250.00` by 0.5 pt in Regular and 0.6 pt in Bold, `12,345,678.90` by 1.2 pt). Such pieces now get the same widths as inside a sentence, so they become wider. The piece takes the script of the nearest Latin, Greek or Cyrillic letter before it in the paragraph, else after it; with no such letter it takes the script of the `lang` in effect for the piece (the text's own `lang`, else the paragraph's, else the enclosing section's, else the document's `style.lang`, else `meta.lang`): Greek for `el`, Cyrillic for `ru`, `uk`, `be`, `bg` and `mk` (matched by the part before the first hyphen, any case), Latin for any other. Right-to-left text is shaped as before. The text itself, its reading order and the text read back from the PDF do not change, but the drawn widths do: the bytes of the output change for documents with such pieces, lines may break at other places, and a right-aligned cell moves its left edge. Page counts can change in some documents, and a document that fitted by a hair may now fail with a message about a cell wider than its column. Documents without such pieces are unchanged.
- 6ed7df3: A space or a no-break space next to a character drawn in a fallback font is now drawn in the font of the text, with that font's width. Before, a space after such a character took the fallback font's own space, which can be much wider (an emoji font's space is as wide as an emoji), so a sentence with a symbol in it had a gap after the symbol. A row of symbols separated by spaces, such as a row of check boxes, now has the spacing of the body font too. Lines may break at other places and pages may change where such a space occurs; the text itself, its reading order and the text read back are unchanged. Text with right-to-left characters is laid out as before. Each such space is a piece of its own, so a very long row of symbols separated by spaces counts more pieces against the limit of a block.

## 0.9.0

### Minor Changes

- 520907e: New grid option `rowGap`: the space between adjacent rows of a grid, from 0 to 14,400 points, `0` by default. There is no gap before the first row or after the last, and there is one between rows of height 0 too, as with `rowGap` on choices. The gaps count in the grid's height (a grid in a table cell makes its row taller by them, a group kept together counts them, and a grid taller than the page body with them is `LAYOUT_IMPOSSIBLE`, as any grid taller than it) but not in its natural width. Rows of fields, such as signatures, now need one grid instead of one grid per row with a spacer. `rowGap` is validated as `gutter` is (`DOCUMENT_INVALID` with its path); on a table it is an unknown key, as before, since a table's rules run the height of each row. Documents without the option, and with `rowGap: 0`, render to the same bytes as before. See `docs/document-tree.md`.
- b849ee4: `inset` on `table` and `box` now also takes `{ x, y }`: `x` is the padding left and right, `y` above and below, each 0 to 14,400 points, both required. A table of labels and values can drop the padding at the sides and keep a few points above and below without a grid. The x inset counts wherever the width of a column does (an `auto` column's natural width, `width` and `maxWidth`, which include it on both sides, the width a cell's content is laid out in and where it starts), the y inset wherever the height of a row does (row heights, where content starts, and the padding of each piece of a row cut by `splitRows`); a box takes the x inset in its content and natural width and the y inset in its height. Rules and tags are unchanged: lines under rows lie in the y padding, lines between columns and frames in the x padding. A number inset renders to the same bytes as before, and `{ x: n, y: n }` to the same bytes as `inset: n`. A number keeps its error messages; any other value that is not an object is now refused with "must be a finite number or { x, y }" (it was "must be a finite number"), and the object form names an unknown or missing key, or the key whose value is out of range. See `docs/document-tree.md`. Code that reads `inset` from the tree now gets `number | { x, y }`; the exported type `Inset` names it.

## 0.8.0

### Minor Changes

- 50907e7: New column form `{ auto: true, maxWidth: points }` for tables and grids: a column as wide as its widest content, but at most `maxWidth` (the whole column, the inset on both sides included, like `width`). Its width in the layout is the natural width of its widest cell plus the insets, or `maxWidth` when that is less; after that it is an `auto` column like any other, and shrinks with the other `auto` columns by the same factor when they do not fit beside the fixed ones. A maximum at or above the natural width changes nothing (the same bytes); below it, where the auto columns fit, the column is laid out exactly as the fixed column `{ width: maxWidth }`. A column with `maxWidth` is never wider than `maxWidth`. Where the space available to a table or grid does not depend on its content (a table or grid in the page body, or a grid in a cell of a fixed or `fr` column of one), a column with `maxWidth` is also, to within a millionth of a point, never wider than without its maximum, no other column of it is narrower for that maximum, and the maximum does not make its fixed columns and gutters too wide. A maximum changes the widths of the columns of its table or grid, so their content is laid out anew, as with any change of column widths: text wraps onto more or fewer lines, an image in a column that became wider is drawn larger, and the document may need more room than before. A grid in a cell of an `auto` column takes its width from its content, so a maximum in it can give it less room, as shorter text would; give the outer column a fixed or `fr` width there. A grid in an `auto` column counts such a column at the smaller of its widest cell and `maxWidth`. Use it for a block beside a title, such as an address that is short on most documents and long on a few. `maxWidth` is 0 to 14,400 points; on a `width` or `fr` column it is `DOCUMENT_INVALID` at `columns[i].maxWidth`. Documents without the option have the same bytes as before. See `docs/document-tree.md`.
- a19aaad: A group takes `keepTogether: 'ifFits'`: its content is kept on one page when it fits on one, and breaks across pages when it is taller than the page body, instead of failing. A form field with a short answer moves to the next page whole, as with `keepTogether: true`; a long answer starts where it stands and continues on the next pages, with the keeps inside the group (headings, `keepWithNext`, widow and orphan control, `keepTogether: true`) still applied. Such a group is never `LAYOUT_IMPOSSIBLE` because of its own height.
  
  Whether it fits is decided once, from the heights the layout has already measured, against the page body, which is the same on every page. Where `keepTogether: true` lays a document out, `'ifFits'` gives the same pages and the same bytes. A group that fits alone but not together with what it is kept with (a heading before it, or its own `keepWithNext`) moves to the next page first and breaks there. `docs/document-tree.md` states every rule.
  
  `keepTogether` accepts exactly `true`, `false` and `'ifFits'`; any other value is `DOCUMENT_INVALID` with its path, now with the message `must be one of true, false, "ifFits"`. `keepTogether: true` behaves as before, and documents that do not use the new value give the same bytes as with 0.6.0.

## 0.7.0

### Minor Changes

- bdd9c3a: Hebrew and Arabic inside left-to-right paragraphs, headings and table cells. A paragraph that holds Hebrew or Arabic, or a direction mark, isolate or embedding, is ordered by the Unicode Bidirectional Algorithm for a left-to-right paragraph, line by line after line breaking; Arabic is joined, mirrored characters such as brackets are drawn mirrored, and each line reads back as typed through the tag tree (`/ActualText`). A fallback font may now supply Hebrew and Arabic letters; a stretch of them is drawn in one font. A Hebrew or Arabic word is drawn in one style: in such a paragraph a change of style inside a word is refused with `DOCUMENT_INVALID` and the path of the inline. A soft hyphen typed inside a Hebrew or Arabic word is no longer a place to break the line in such a paragraph, unless a combining mark, a zero-width non-joiner or a direction mark (LRM, RLM, ALM) follows it; the previous release broke there, with a hyphen, where the paragraph's font had the letters. Refused with `MISSING_GLYPH`, naming the character, the path of the block and a reason; the type `CharacterRefusal` gains the reasons `direction override`, `presentation form`, `script not accepted`, `not in Unicode 13` and `joining not supported` (a character no font has keeps its details as before): the overrides LRO and RLO, Hebrew and Arabic presentation forms, other right-to-left scripts, Hebrew or Arabic characters added after Unicode 13, and letters whose joining the shaper does not know (U+08BE to U+08C7). Fixed bounds, `LIMIT_EXCEEDED`: at most 65,536 UTF-16 code units in one such paragraph (`maxBidiParagraphLength`), isolates and embeddings nested at most 16 deep (`maxBidiNesting`) and at most 1,024 of them opened in one paragraph (`maxBidiInitiators`). Documents without these characters keep their bytes. Documents that rendered before with a presentation form or with Syriac, Thaana, N'Ko, Samaritan or another right-to-left script (their font had the glyphs) are now refused. Documents that hold Hebrew or Arabic and rendered before (their font had the letters) are drawn differently: in the correct order, joined and mirrored. Documents that failed with `MISSING_GLYPH` for such a letter may now render when a fallback font has it. No new option and no new dependency: the levels come from the source of bidi-js 1.1.0 (MIT, Unicode 13 data), copied into `src/vendor/bidi-js`. See `docs/document-tree.md`.

## 0.6.0

### Minor Changes

- 8298bf0: A private-use character (U+E000 to U+F8FF, U+F0000 to U+FFFFD, U+100000 to U+10FFFD, as text pasted from an icon font often has) in text that is drawn is now refused with `MISSING_GLYPH` and `details.reason: 'private use'`, next to `char` and `font`, whatever glyphs the fonts have for it and with or without fallback fonts. Before, one that the font of its text mapped (Inter maps several hundred) was drawn, and the file failed PDF/A validation, which requires a replacement text for such a character; a glyph shared with another character could also make that character read back wrongly. This is a minor release because documents that rendered before are now refused, though what they rendered was not valid PDF/A. The new type `CharacterRefusal` lists the values of `reason` for characters refused by rule. A `MISSING_GLYPH` for a character no font has is unchanged and has no `reason`. The title, the author and alt texts keep such characters as before, and a document without them has the same bytes as before. See `docs/render.md`.
- e2a5d02: Fonts are parsed once per process and kept for later renders, found again by the SHA-256 and length of their bytes, so a one-page form renders in about a third of the time when its fonts were used before. Results never change: every document gives the same bytes as before, and only the time and memory of a render do. At most 64 font files and 16,000,000 bytes of them are kept, with the tables parsed from them, the least recently used forgotten first. The new render option `rememberFonts: false` turns this off for a render.

### Patch Changes

- 5480156: The PDF is now compressed by a deflate the library pins (pako 3.0.3, a new dependency), never by the zlib of the Node.js build that runs the render, so the same input gives the same bytes on every Node.js build: the official builds, the Node.js packages of Alpine Linux and Fedora (which link the system's zlib or zlib-ng and wrote other bytes before), and a later Node.js release that changes its bundled zlib. No output changes: the pinned deflate gives exactly the bytes the zlib of the official builds gave, so every document has the bytes it had with 0.5.0 on an official build. The limit "bytes depend on the runtime's zlib" is gone from the README and `docs/limits.md`; the bytes now depend on the pinned deflate, whose version changes only on purpose.
  
  A time limit or an abort now also stops the embedding of a large image: its pixels are compressed in pieces of 64 KB with a check after each, so a render past its time limit stops within a piece (measured 1 to 47 ms after the limit for a 2048 by 2048 RGBA image of two colours) instead of finishing up to a few seconds late. The bytes are those of compressing in one go.

## 0.5.0

### Minor Changes

- 2edcf84: A `choices` block: 1 to 100 check boxes with labels, placed left to right and wrapped onto new lines like words, with `size`, `gap`, `spacing` and `rowGap`. A checkbox takes a `gap` between its square and its label; without it nothing changes.
- 9a04c7f: New image option `valign`: `top`, `middle` or `bottom`. With it the image block is `maxHeight` high and the image sits at the top, middle or bottom of that box, for PNG and SVG; `align` places it across as before. An image that already fills `maxHeight` is placed as without the option. Without `valign` nothing changes: the block is as high as the image and the bytes are the same as before. The width an `auto` column gives the image is the same with and without it. Any other value is `DOCUMENT_INVALID` with the path of the option. See `docs/document-tree.md`.

### Patch Changes

- 08719e2: Text is no longer broken by rounding where it fits its width exactly: a checkbox label or a boxed text in an `auto` column of a grid or table, a text beside a checkbox in a nested grid, or a block given exactly the width of its text. A line now fits when it is no wider than the room plus a millionth of a point, the slack the layout already used elsewhere.
- 1c0c7a2: The variation selectors U+FE0E and U+FE0F (text and emoji presentation, often found after a symbol in pasted text, as in `☑️` or `⚠️`) are no longer refused with `MISSING_GLYPH`: they are removed from a text before it is laid out, so a text with them is laid out, drawn and read back exactly as the same text without them, and a symbol followed by one is drawn from a fallback font where the font of the text lacks it. Only these two: other variation selectors are characters like any other, and a symbol that only a colour emoji font has still fails with `MISSING_GLYPH`. The title, the author and alt texts keep them as before. A document without them has the same bytes as before. See `docs/document-tree.md`.

## 0.4.0

### Minor Changes

- c719b03: New render option `fallbackFonts`: an ordered list of registered font families. A character the font of its text has no glyph for is drawn from the first fallback family whose face has one: the family's face of the same weight and style or, when the family has no such face, its face of weight 400 and style normal. A character no font has still fails with `MISSING_GLYPH`. Without the option nothing changes, and with it a document in which no character falls back has the same bytes as before. At most 8 families, each with a face of weight 400 and style normal and a space character in every face. A fallback font supplies only characters of the Latin, Greek and Cyrillic scripts, characters that belong to no script (symbols, punctuation) and combining marks; a text that holds a character of another script, a direction mark or a variation selector is drawn as without the option, so such a character still fails with `MISSING_GLYPH` when the font of the text lacks it, and fallback fonts add no scripts. A mark, a space or a no-break space stays in the font of the character before it in the same text, when that font has it. No hyphen is added at a line break after a character from a fallback font that has no hyphen; a soft hyphen there still breaks the line. The texts of one paragraph are cut at most `maxItems` times for a change of font. See `docs/render.md`.

## 0.3.0

### Minor Changes

- 882190c: Tables can be ruled in a chosen width and colour, with lines between columns and a frame: `rules` now also takes `{ width, color, vertical?, frame? }` (type `TableRules`). The object form draws a line under every row, header rows included; `vertical` adds the lines between columns and `frame` the top and side lines, and a table that continues on another page is closed on each page. The lines are artifacts drawn over the cell padding, so they change no column width, row height or page break; each counts against `maxItems`. `rules: true` and tables without rules give the same bytes as before.
- b0f5433: Table rows can continue on the next page: with `splitRows: true` on a table, a body row that does not fit the space left on the page is cut between two lines of its text and continues below the repeated header rows, so a cell may hold more text than fits on one page. The body cells of such a table hold text only (paragraphs, headings and groups of them); other blocks there are `DOCUMENT_INVALID`, and so is such a table as the end of a group with `keepWithNext` or inside a group with `keepTogether`. Every cell of a row starts on the same page, widow and orphan control applies inside the cells, and the row stays one `TR` in the tag tree. A framed table is closed where a row is cut. Only a line, or a heading with the line after it, that fits on no page is still `LAYOUT_IMPOSSIBLE`. Without the option the output is the same bytes as before, and so it is with the option for a table whose rows all fit where they stand.
- cee599a: Text read through the tag tree is now the text of the paragraph or heading: a line that was broken at a space ends with that space, and a hyphen added at a line break is read as a soft hyphen, so a screen reader reads `Wohnungseigentümerinnen` whole where the page shows `Wohnungsei-` and `gentümerinnen`. The space is drawn by itself to the right of the last run of the line, in that run's font, and takes no room; the hyphenated run is a `Span` element with `/ActualText`. Nothing visible changes, and text extracted by position is the same. A document without such a line break has the same bytes as before; others differ in these additions only. The font of the last run of a line broken at a space must have a space character, or the render fails with `MISSING_GLYPH`. A newline in a text still adds nothing to the text read through the tag tree.

## 0.2.0

### Minor Changes

- 9c59938: Every valid PNG within the size limits is now accepted. 16-bit, interlaced and colour-key images, palette transparency below 8 bits or listing only part of a 256-colour palette, and RGB images with a suggested palette, refused until now, are rewritten as plain 8-bit images with the same pixels before they are embedded (16-bit samples reduced by `round(v / 257)`). PNG files accepted before are embedded unchanged, byte for byte.
- 4b627b8: The SVG reader draws masks: `mask="url(#id)"` on shapes, `g` and `use`, by luminance or by alpha (`mask-type`), with the mask region in bounding-box or user units and the content in the user space of the masked element, written as PDF soft masks and valid PDF/A-2a. New bounds: 64 mask elements and 256 mask uses per drawing; mask content counts against the element and segment budgets once per use, a masked element is one of the 256 transparency groups, and each placement of a masked element counts 16 against `maxItems` for the forms it makes in the PDF. A mask inside mask content, content in bounding-box units and a few settings that would move or fade a mask are refused with a reason. See docs/limits.md.
  
  `ASSET_INVALID` details gain an optional `feature`: `'filter'`, `'text'` or `'blend-mode'` for an SVG refused for a filter, live text or a blend mode (type `RefusedFeature`). No other refusal has the key.
  
  New export `checkAsset(data, options)`: checks one PNG or SVG file the way `render` checks an asset, and resolves with its kind and size or rejects with the same `RenderError`. Refusals that depend on where the image is placed and the limits of the whole document are found by `render` only.
  
  Behaviour change: drawings with a `mask` element or a `mask` property other than `none`, refused before, are now drawn. Other drawings accepted before give the same bytes.
  
  Also: `x` and `y` on a `use` now move its `clip-path` (and `mask`) with its content, as SVG 2 defines them; a drawing that clips a `use` with `x` or `y` is drawn differently, now matching browsers. `inherit` is refused for the applied properties that are not inherited (`opacity`, `stop-color`, `stop-opacity`, `overflow`, `clip-path`, `mask`, `mask-type`), which took their initial value instead of the parent's (a child with `opacity="inherit"` was drawn opaque). 0.1.1 accepted `inherit` on these too and drew the initial value, so a drawing that uses it is now refused instead of drawn wrong; `display: inherit`, which draws the same either way, and the inherited properties are unchanged, and elements may be nested at most 128 levels deep once `use` and masks are expanded.
- 90d76da: The SVG reader accepts more of what logos use: `<style>` elements in a fixed form (simple selectors `*`, element names, `.class` and `#id`, comma lists, comments), `use` and `symbol` within the same file (`width` and `height` on a `use` of anything but a `symbol` are ignored), gradients that inherit from another gradient of the file through `href`, the `color` property for `currentColor`, and transparency (`opacity`, `fill-opacity`, `stroke-opacity`, `stop-opacity`), written with PDF's own transparency and valid PDF/A-2a. New bounds: 8 style elements with 64 KB of text, 2,000 rules with 64 selectors and 64 declarations each, 16 classes per element, `use` nested 8 deep, 8 gradient references one after another, 20,000 elements once `use` is expanded (counted before), 256 transparency groups nested 8 deep. See docs/limits.md.
  
  Behaviour change: properties are now checked against one closed table, whether they come from presentation attributes, `style` attributes or style sheets. Properties that used to be ignored silently are now refused unless the table lists them: rendering hints, font and text properties, custom and editor properties are still ignored; `stroke-dasharray`, `stroke-dashoffset`, markers, `paint-order`, `mix-blend-mode`, `isolation`, `filter`, `mask` and `vector-effect` are accepted only at their initial value; anything else, such as `transform` inside CSS or `flood-color`, is refused with `property <name> is not supported`. Every declaration is checked, also one that another overrides. A drawing that uses a blend mode or a non-default `paint-order`, which was drawn without it before, is now refused; `currentColor` now takes the value of a `color` property instead of always black. The properties the table applies now have their values checked wherever they are declared, so a file 0.1.1 printed can now be refused: for example `color` with a value outside the colour forms, `overflow` other than `visible` on a `g`, a `display` value other than `inline`, `block`, `list-item`, `run-in`, `compact`, `marker`, `table`, `inline-table`, `table-row-group`, `table-header-group`, `table-footer-group`, `table-row`, `table-column-group`, `table-column`, `table-cell`, `table-caption`, `inline-block`, `flex`, `inline-flex`, `grid`, `inline-grid`, `flow-root`, `contents` and `none` and `inherit` (`display="NONE"`, `initial`, `unset`, `revert`, `inline list-item`, `block flow` and `-webkit-box` used to draw), or a property value longer than 4,096 characters. Other drawings accepted before give the same bytes. A reason repeats at most 64 characters of the file. A transparency group counts 7 against `maxItems` and a shape painted with a gradient with stop opacity counts 20 more, plus 2 for each of its stops, for what they cost to write.

## 0.1.1

### Patch Changes

- d70fccc: An SVG whose transforms would put numbers into the PDF that PDF/A does not allow, once it is scaled to its image block, is now refused with `ASSET_INVALID` instead of producing a file that fails validation. Documents that rendered before produce the same pages; only drawings with transforms millions of times their own size are affected, including a few that rendered before.

## 0.1.0

### Minor Changes

- First release. `render` lays out a plain document description (headings, paragraphs, tables, grids, boxes, lines, checkboxes, PNG and SVG images, QR codes, placed blocks, groups, sections, page breaks and spacers) and writes tagged PDF/A-2a, validated with veraPDF.
  
  - The same input, the same library version and the same resolved dependencies give the same bytes on official Node.js builds, which bundle their own zlib: tested between Node 22 and 26 on Linux in the test suite, and observed identical on macOS (arm64) and Linux (x86-64 and arm64). Node.js builds that link the operating system's zlib (for example the Alpine and Fedora packages) compress differently and give different bytes, and a future Node.js release that changes its bundled zlib could do the same; the PDF content is the same, the bytes are not. Commit a lockfile so that the dependencies stay the same; the library pins its direct dependencies exactly. A stored hash of a stored file stays valid; what depends on the runtime is rendering again and comparing.
  - No clock and no network; fonts and images are passed as bytes. The only file read is pdfkit's own sRGB colour profile, once per process.
  - Headers and footers with page numbers, widow and orphan control, keeps, table header rows repeated on every page, hyphenation for German, English, Turkish and Bosnian (words of up to 100 characters).
  - Every number, string and language tag of the document tree is bounded, so that an accepted tree gives a valid PDF/A-2a file: pages of 3 to 14,400 points, lengths of at most 14,400 points, font sizes from 0.1 to 2,000, strings of at most 32,767 bytes as written, well-formed language tags.
  - Limits on pages, input size, images, gradients, path segments, text work and items (`maxItems`, positioned items and tag elements), a time limit and an abort signal.
  - `render` rejects only with a `RenderError`, with a code and details: `DOCUMENT_INVALID`, `MISSING_GLYPH`, `ASSET_INVALID`, `LIMIT_EXCEEDED`, `TIMEOUT`, `ABORTED`, `LAYOUT_IMPOSSIBLE`, and `INTERNAL` for a defect in the library or a dependency. Paths of problems in the options start with `options.`.
