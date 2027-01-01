# The document tree

A document is a plain object: the metadata, the page setup, a default style and a list of blocks. You can write the objects by hand or build them with the helper functions the package exports (`heading`, `paragraph`, `table`, ...); a helper only fills in the `type` field and returns a plain object. The TypeScript types are exported as well (`DocumentNode`, `Block`, `Inline`, `PageSetup`, `Band`, `ParagraphStyle`, `TextStyle`, `Column`, `Inset`, `Size`, `AutoShrink`). How to call `render`, its options and its result are described in [render.md](render.md).

The samples on this page import from the package:

```ts
import { A4, box, checkbox, choices, grid, group, heading, image, line, mm, pageBreak, pageCount, pageNumber, paragraph, placed, qr, section, spacer, table, text } from '@inkvero/pdf-renderer';
import type { Band, DocumentNode, PageSetup } from '@inkvero/pdf-renderer';
```

`render` checks the whole tree before it lays anything out and rejects with `DOCUMENT_INVALID` and the `path` of the first problem (for example `content[3].rows[0]`). Unknown keys are refused, and so are the keys `__proto__`, `constructor` and `prototype`. You can run the same check on its own with `validateDocument(tree)`.

## Units

All lengths are in points (1/72 inch). `mm(n)` converts millimetres to points, and `A4` is `{ width: 595.28, height: 841.89 }`.

Some style lengths (`lineHeight`, `spaceAfter`) take a `Size`: a number of points, or `{ em: n }`, a multiple of the font size.

The `inset` of a table or a box takes a number of points for all four sides, or `{ x, y }` with `x` for the left and right and `y` for the top and bottom.

## Bounds

Every number and every string that reaches the PDF has bounds, so that a tree the check accepts always gives a valid PDF/A-2a file. A value outside them is `DOCUMENT_INVALID` with its path.

| What | Bounds |
| --- | --- |
| Page `width` and `height` | 3 to 14,400 points (the smallest and largest page side PDF/A allows) |
| Page margins | 0 to 14,400 points each, leaving a page body wider and higher than 0 (otherwise the path is `page.margins`) |
| Every other length: band `offset`; `inset` (a number, or each of its `x` and `y`), `gutter`, column `width` and `maxWidth`; box `stroke.width` and `radius`; line `width` and `thickness`; checkbox `size` and `gap`; grid `rowGap`; choices `size`, `gap`, `spacing` and `rowGap`; image `maxWidth` and `maxHeight`; QR `size`; placed `width` and `height`; spacer `height`; `lineHeight` and `spaceAfter` in points | 0 to 14,400 points (`lineHeight` at least 0.1) |
| Checkbox and choices `drop` | 0 to the `size` of the square |
| Checkbox and choices `thickness` and `markThickness` | greater than 0, at most 10 points |
| Placed `x` and `y` | -14,400 to 14,400 points |
| Font `size` | 0.1 to 2,000 points |
| `lineHeight` as `{ em }` | 0.1 to 100 |
| `spaceAfter` as `{ em }` | 0 to 100 |
| Column `fr` | greater than 0, at most 1,000 |
| `keepLastRows` | a whole number from 0 to 1,000 |
| `quietZone` | a whole number from 0 to 100 |
| `columns` of a table or grid | at least one |
| `items` of a choices block | 1 to 100 |
| `lang`, everywhere | a language tag: a first part of 2 or 3 letters, then parts of 1 to 8 letters or digits, joined by hyphens (`de`, `de-AT`, `sr-Latn-RS`), at most 64 characters; no underscore and no spaces. This is a strict subset of BCP 47: tags that start with `x-` or `i-` are refused. |
| `meta.title`, `meta.author`, `meta.templateVersion`, every `alt` | at most 32,767 bytes as written into the PDF: a text of only ASCII characters takes one byte per character (32,767 characters); any other character makes the whole text UTF-16, two bytes per UTF-16 code unit plus two (16,382 code units) |
| `meta.creationDate` | a real date from the year 1000 to 9999 |
| `meta.custom` | at most 32 keys; a key of 1 to 64 ASCII letters and digits, a letter first, not a standard entry of the document information; a value of 1 to 4,096 UTF-16 code units, no control character, lone surrogate or noncharacter; keys and values together at most 16,384 bytes in UTF-8 (see [Values of your own](#values-of-your-own)) |
| A paragraph, heading or cell text with [right-to-left text](#right-to-left-text) | at most 65,536 UTF-16 code units; isolates and embeddings nested at most 16 deep (both `LIMIT_EXCEEDED`, see there) |

All numbers must be finite. Two more bounds are found while the document is laid out: a QR code needs modules of at least 0.1 point (see qr), and the number of items and tags is bounded by `limits.maxItems` (see [limits.md](limits.md#limits)).

## Document

| Field | Required | Description |
| --- | --- | --- |
| `meta` | yes | Title, author, language and date of the document, and values of your own. |
| `page` | yes | Page size, margins, headers and footers. |
| `style` | yes, with at least `font` | The default style of all text. |
| `content` | yes | The blocks, in reading order. |

```ts
const doc: DocumentNode = {
  meta: { title: 'Annual report', author: 'Example Ltd', lang: 'en-GB', creationDate: '2026-12-01' },
  page: { ...A4, margins: { top: mm(25), right: mm(20), bottom: mm(25), left: mm(20) } },
  style: { font: 'Inter', size: 10 },
  content: [heading(1, ['Annual report']), paragraph(['The year in short.'])],
};
```

## meta

| Field | Type | Description |
| --- | --- | --- |
| `title` | string, at most 32,767 bytes as written (see [Bounds](#bounds)) | Written as the document title. |
| `author` | string, at most 32,767 bytes as written | Written as the author. |
| `lang` | language tag | The language of the document, a language tag such as `de-AT` or `en` (see [Bounds](#bounds)); `de_AT` is refused, with a hint to use a hyphen. It is written on the document and is the default language of all text. |
| `creationDate` | string | A real calendar date from the year 1000 to 9999, `YYYY-MM-DD`. Written as creation and modification date, at midnight UTC. The renderer never reads the clock. |
| `templateVersion` | string, optional, at most 32,767 bytes as written | Not written into the PDF; `render` returns it as `templateVersion` in its result, so you can store it next to the file. To have it in the file, also give it in `custom`. |
| `custom` | object of strings, optional | Named text values of your own, written into the PDF's metadata; see [Values of your own](#values-of-your-own). |

### Values of your own

`meta.custom` holds named text values that you want inside the file, such as the revision of the form a document was made from:

```ts
meta: { title: 'Registration', author: 'Example Ltd', lang: 'en', creationDate: '2026-12-01', custom: { FormRevision: '3' } },
```

Each value is written twice, with the same text: as an entry of the document information dictionary (`/FormRevision (3)`), which `pdfinfo -custom` and the document properties of most PDF viewers show, and as a property in the XMP metadata, in the namespace `http://ns.adobe.com/pdfx/1.3/` with the prefix `pdfx` (`<pdfx:FormRevision>3</pdfx:FormRevision>`), with the extension schema description PDF/A requires for it. The file stays PDF/A-2a.

The accepted form is fixed; anything outside it is `DOCUMENT_INVALID`, with the path `meta.custom` or `meta.custom.<key>`:

- `custom` is a plain object of at most 32 keys.
- A key is 1 to 64 ASCII letters and digits, a letter first (`FormRevision`, `Batch2`). The standard entries of the document information dictionary are refused in any case (`Title`, `Author`, `Subject`, `Keywords`, `Creator`, `Producer`, `CreationDate`, `ModDate`, `Trapped`): the title and author have fields of their own, and the renderer writes the others itself.
- A value is a string of 1 to 4,096 UTF-16 code units (a character outside the Basic Multilingual Plane counts two). Control characters (U+0000 to U+001F and U+007F to U+009F, tabs and line ends too), lone surrogates and noncharacters (U+FDD0 to U+FDEF, and U+FFFE and U+FFFF in every plane) are refused, so that what is accepted is written exactly in both places. Every other character is written as given, bidirectional controls included; a value is never interpreted, so a JSON text is stored as text.
- Keys and values together take at most 16,384 bytes in UTF-8.

The values are written sorted by key, so the same values give the same bytes in any order. Without `custom`, or with `custom: {}`, the file is byte for byte what it is without the field. A document with values has another file identifier, which the writer derives from the document information.

## page

| Field | Type | Description |
| --- | --- | --- |
| `width`, `height` | number, 3 to 14,400 | The page size in points. |
| `margins` | `{ top, right, bottom, left }` | All four required, in points, 0 to 14,400 each. The page body is the page less the margins, and must be wider and higher than 0. |
| `header`, `footer` | `Band`, optional | Drawn on every page. |
| `firstHeader`, `firstFooter` | `Band`, optional | Drawn on the first page instead of `header` and `footer`. |

### Headers and footers

A band is laid out in the width of the page body, inside the top or bottom margin.

| Field | Type | Description |
| --- | --- | --- |
| `content` | blocks | Paragraphs, headings, groups, spacers, grids, boxes, lines, checkboxes, choices, images and QR codes. Tables, sections, page breaks and placed blocks are refused. |
| `offset` | number, 0 to 14,400, optional | For a header, the distance from the top edge of the page to the top of the band; for a footer, from the bottom edge to the bottom of the band. Default: 0.4 times that margin. |

A band that reaches into the page body is `LAYOUT_IMPOSSIBLE` with the path of the band (`page.header`). Bands are marked as page furniture (pagination artifacts): screen readers skip them, and images and QR codes in them get no alt text in the tag tree. A band may use `pageNumber()` and `pageCount()`.

```ts
const footer: Band = {
  content: [paragraph(['Page ', pageNumber(), ' of ', pageCount()], { size: 8, align: 'right' })],
  offset: mm(10),
};
const setup: PageSetup = { ...A4, margins: { top: mm(25), right: mm(20), bottom: mm(25), left: mm(20) }, footer };
```

## Style

`style` on the document sets the default for all text; `font` is required. Paragraphs and headings take the same fields to change their own style, and text runs take the text fields: all but `lineHeight`, `align`, `spaceAfter` and `hyphenate`, which belong to the whole block and are refused on a text run. One more field, `leading`, is allowed on the document's `style` only (see [Line-distance model](#line-distance-model)).

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `font` | string | (required) | A font family registered in `options.fonts`. |
| `size` | number, 0.1 to 2,000 | `10` | Font size in points. |
| `weight` | `400`, `600` or `700` | `400` | A face with this weight must be registered. |
| `italic` | boolean | `false` | A face with this style must be registered. |
| `color` | `#rrggbb` | `#000000` | Text colour. |
| `lineHeight` | `Size`: 0.1 to 14,400 points, or `{ em }` from 0.1 to 100 | `{ em: 1.4 }` | Height of each line; `{ em }` is relative to the largest font size on the line (with `leading: 'between'`, to the size of the paragraph or heading). Not allowed on a text run. |
| `features` | string[] | `[]` | Extra OpenType features, for example `['tnum']` for tabular figures. Kerning and standard ligatures are always on. |
| `lang` | language tag | `meta.lang` | Language of the text, used for hyphenation. It also gives the script (Greek for `el`, Cyrillic for `ru`, `uk`, `be`, `bg` and `mk`, else Latin) in which a piece of text without letters, such as a date or an amount, is shaped when no Latin, Greek or Cyrillic letter stands before or after it in the paragraph. On a paragraph or heading it is also written into the tag tree when it differs from the language around it. |
| `align` | `left`, `right` or `center` | `left` | Alignment of the lines. |
| `spaceAfter` | `Size`: 0 to 14,400 points, or `{ em }` from 0 to 100 | `{ em: 1 }` | Space below the block; `{ em }` is relative to the block's font size. Dropped at the bottom of a page. |
| `hyphenate` | boolean | `false` | Hyphenates words that do not fit, for the languages listed below. |

A style is resolved in this order, each step overriding the one before:

1. the defaults in the table;
2. the document's `style`;
3. the `lang` of an enclosing `section`, and the `align` of a table or grid column for the text in its cells;
4. for headings, the heading size (1.4 times the size for level 1, 1.15 times for level 2) and weight (700 for level 1, 600 for level 2);
5. the fields set on the paragraph or heading;
6. the text fields set on a text run.

Blocks that are not text (tables, grids, boxes, lines, checkboxes, choices, images and QR codes) are followed by the document's `spaceAfter`.

### Line-distance model

`leading` on the document's `style` says where the extra line distance (the line height less the height of the letters) lies. It holds for all text of the document, headers, footers, table cells and placed blocks included, and is refused on a paragraph, a heading or a text run and as any other value.

| `leading` | A line's box | A block runs from | A line fits a page when |
| --- | --- | --- | --- |
| `'around'` (default) | its full line height, with half of the extra distance above the letters and half below | the top of its first line box to the bottom of its last | its whole line box fits, the lower half of the extra distance included |
| `'between'` | from the cap height of its tallest run, in the font its style names, to its baseline; the extra distance lies only between one line's baseline and the next line's cap top | its first cap top to its last baseline | its baseline fits |

The figures for Inter at 10 pt with `lineHeight: 13.775` (cap height 7.28 pt, so 6.50 pt between lines with `'between'`) and `spaceAfter: 11`:

| | `'around'` | `'between'` |
| --- | --- | --- |
| A paragraph of 1, 2 and 5 lines | 13.78, 27.55, 68.88 pt | 7.28, 21.05, 62.38 pt |
| First baseline below the top of the body, a cell (after its inset), a box, a header or a placed block | 10.53 pt | 7.28 pt |
| Baseline to baseline of two one-line paragraphs | 24.78 pt | 18.28 pt |
| A table row of one line with `inset: 3` | 19.78 pt | 13.28 pt |
| A line at the bottom of a body 180 pt high stays on the page when its baseline is at | 176.75 pt at most | 180 pt at most |

With `'between'`:

- The cap height of a font is its OS/2 cap height; a font without one (or with 0) uses the top of its `H`, and one without an `H` its ascent.
- The space between two lines of a paragraph is its `lineHeight` (`{ em }` taken against the paragraph's own size) less the cap height of the paragraph's face at its size, and never less than 0. It is the same on every line; a line is as tall as the largest cap height on it, each run's in the face its style names and at its size, so a line with a larger run is taller, and a line that holds only a smaller run is shorter. A character drawn from a [fallback font](render.md#fallback-fonts) counts with the face its text's style names and does not change the height of its line. An empty line has the cap height of the paragraph.
- Between blocks, the upper block's `spaceAfter` takes the place of the space between lines (`{ em }` against the upper block's size); a spacer adds its height. At the top of a page the space before the first line is dropped, so its cap top is at the top of the body.
- A table row is its top inset, the lines of its tallest cell and its bottom inset; a box ends at its last baseline plus its inset. A row with `splitRows` is cut after a line whose baseline, plus the inset, fits. Rows, boxes and other blocks that are not cut still fit when their bottom fits.
- The bottom edge of the square of a checkbox or of a choice stays on the first baseline of its label, or `drop` points below it when `drop` is given; as the first baseline is nearer to the top of its line, the label sits lower against the square than with `'around'`.
- A header's text is higher and a footer's text lower than with `'around'`, by the half of the extra distance above the letters (3.25 pt in the example): a footer's last baseline is at its `offset` above the page edge.
- Accents and letters taller than the capitals (such as `Ä`, `h` and `l` in most fonts) reach above the top of the body, of a cell or of a box stroke by the difference between their height and the cap height. A `lineHeight` below the cap height leaves no space between lines: the lines touch.
- Widow and orphan control, keeps, tags and everything else are as with `'around'`.

Choose `'between'` when the positions and page breaks of a document must match a layout made with that model, for example one where a table cell's text must sit at a given distance from the cell's edges whatever its size. Otherwise leave the default: documents that do not set `leading`, or set `'around'`, are laid out exactly as before the option existed.

Hyphenation patterns exist for German (`de`), English (`en`, with US patterns), Turkish (`tr`) and Bosnian (`bs`, with the Croatian patterns). The language is matched by its first part, so `de-AT` uses `de`. Other languages are not hyphenated. A word longer than 100 characters is not hyphenated: it is cut where it reaches the edge of the line.

## Inlines

The `content` of a paragraph or heading, the `label` of a checkbox and the `label` of each item of a choices block is a list of inlines:

| Inline | Helper | Description |
| --- | --- | --- |
| a string | | Text in the style of the block. |
| `{ text, ...style }` | `text(value, style)` | Text with its own style fields. |
| `{ pageNumber: true }` | `pageNumber()` | The number of the page it is drawn on. |
| `{ pageCount: true }` | `pageCount()` | The number of pages of the document. |

A line end in a text starts a new line: a newline (`\n`), a carriage return (`\r`), the two together as one, a vertical tab (U+000B), a form feed (U+000C), U+0085, the line separator U+2028 and the paragraph separator U+2029. They are all treated as `\n`, and `\n` in this page stands for each of them. `\r\n` is one line end, also where the `\r` ends one inline and the `\n` starts the next; any other pair is two (`\r\r\n` and `\n\r` are two, and so is a carriage return, a zero-width space and a newline), and a text with something visible that ends in one of them gets an empty last line, as one that ends in `\n` does. A paragraph separator starts a line like the others and adds no space between paragraphs. A form feed starts a line and does not start a page. A tab becomes a space, and the other control characters below U+0020 are removed. DEL (U+007F) and the C1 control characters U+0080 to U+009F other than U+0085 are not removed; fonts usually have no glyph for them, so they give `MISSING_GLYPH`. A soft hyphen (U+00AD) is a place where a word may break, with a hyphen drawn when it does (a soft hyphen at the very end of the text draws nothing; inside a Hebrew or Arabic word it is no place to break, see [Right-to-left text](#right-to-left-text)); a no-break space (U+00A0) joins two words. The zero-width characters U+200B, U+200C, U+200D and U+2060 are never drawn: they take no room, no glyph is looked for, and they are not in the text read back from the PDF (in a paragraph with Hebrew or Arabic they are; see [Right-to-left text](#right-to-left-text)). The variation selectors U+FE0E and U+FE0F (text and emoji presentation, which pasted text often has after a symbol, as in ☑️ or ⚠️) are removed from a text before it is laid out, so a text with them is laid out, drawn and read back exactly as the same text without them (only `maxInputBytes`, which counts the input as given, counts them). Only these two variation selectors: the others are characters like any other. A symbol that only a colour emoji font has (U+1F600, for example) still fails with `MISSING_GLYPH`, with or without a selector after it. The title, the author and alt texts are not text of the content: a selector in them is kept as it is. A private-use character (U+E000 to U+F8FF, U+F0000 to U+FFFFD and U+100000 to U+10FFFD, as text pasted from an icon font often has) is refused with `MISSING_GLYPH` and `reason: 'private use'`, also where the font maps it to a glyph: it has no meaning but what a font gives it, and a PDF/A file that draws one fails validation (see [characters refused by rule](render.md#characters-refused-by-rule)). The title, the author and alt texts may hold them. Every character must be in the font used for it, or the render fails with `MISSING_GLYPH`; [fallback fonts](render.md#fallback-fonts) can supply symbols, punctuation and Latin, Greek and Cyrillic characters that the font lacks, and Hebrew and Arabic in a paragraph that holds them, under the rules given there. Hebrew and Arabic, and the direction characters, are described under [Right-to-left text](#right-to-left-text).

A line breaks where Unicode's line breaking rules (UAX #14) allow it. Where the text holds a space (or a tab, which becomes a space first) directly before a middle dot (U+00B7), that space is also a place to break, the dot starting the next line, so a line of parts joined by ` · ` (`12 Market Street · 4020 Springfield · Phone 555 0100`) wraps before a dot as it does before a bullet or a dash. A paragraph without such a pair is laid out as the rules give. In a paragraph with one, the text is split at the pair for hyphenation, so a long word before or after the dot may be hyphenated where it would otherwise be cut or left whole (a piece longer than 100 characters is not hyphenated, as before). To allow a break before another character that the rules do not break before, put a zero-width space (U+200B) before it; to keep two words on one line, join them with a no-break space (U+00A0). To keep the dot with the word before it, write a no-break space before the dot instead of a space: the line then never breaks before the dot, unless the word, the no-break space and the dot together are wider than a line, and the no-break space keeps its width where a line starts.

Page numbers and counts are drawn with the real numbers once the page count is known. They work in the page body as well as in headers and footers.

In a header or footer (`header`, `footer`, `firstHeader`, `firstFooter`), a page count is laid out as wide as the final page count, and a page number as wide as the widest page number the document prints (1 to the page count), measured in the token's own font, size and features. An `auto` column, a grid or a line around it therefore gets the width of the numbers actually printed, the same on every page, and no number in a header or footer is drawn outside the column or cell of its table or grid, or outside the band. In a fixed-width column, or any line whose width does not depend on the token, the output is unchanged when the line fits on one line both with three digits and with the real numbers; a line that wrapped only because of the three-digit reserve may now fit on one line, and with numbers wider than three digits a line may now wrap. With `tnum`, every page number with as many digits as the page count has the same width. Inside a box, a number may reach into the box's inset, as other text can. In the page body and in placed blocks a token still reserves the width of three digits (`000` in its font), and a wider number is drawn past its line there. A header or footer that fitted with three digits but not with the real numbers is `LAYOUT_IMPOSSIBLE`: a fixed column too narrow for the real count fails with "the content of a cell is wider than its column" at the path of that cell in the band, and a band that becomes too tall fails with the band message above. A line with a page number or count in a header or footer is held to its column on both edges, whatever its alignment or direction, so a right-aligned or right-to-left column too narrow for the real number fails the same way; a token line outside a cell that is wider than the band fails with "the footer is wider than the page body" (or `header`, `firstHeader`, `firstFooter`) at `page.footer` (or the band's own path). A band that does not fit with three digits still fails, even where the real numbers would fit.

```ts
const signedOff = paragraph(['Approved by ', text('Jane Doe', { weight: 700 }), ' on page ', pageNumber(), '.']);
```

## Right-to-left text

Hebrew and Arabic may appear inside paragraphs, headings and table cells: names, words and remarks in otherwise left-to-right text. Every paragraph keeps the left-to-right direction (it starts on the left, and `align` works as for any paragraph); only the order of the right-to-left parts of each line changes. There is no option for it: the text decides.

- **Order.** A paragraph that holds a Hebrew or Arabic character, or one of the direction characters below, is ordered by the [Unicode Bidirectional Algorithm](https://www.unicode.org/reports/tr9/) (UAX #9) for a left-to-right paragraph. Lines are broken first, then each line is put in the order it is shown. A newline (`\n`) separates paragraphs for the algorithm, so each line typed is ordered on its own. A paragraph without such characters is laid out exactly as before.
- **Words.** A Hebrew or Arabic word is drawn in one style and shaped whole. A word here is a longest run of letters of those scripts (the tatweel U+0640 included), combining marks and format characters (the zero-width non-joiner and joiner, the direction marks, the soft hyphen and the like, but not the isolates and embeddings) that holds such a letter; a space, a digit, punctuation, a letter of another script or an isolate ends it. A change of style (font, weight, italic, size, colour, features or language) inside such a word is refused with `DOCUMENT_INVALID`, `details` `{ path }`, the path of the inline that begins after the change (`content[0].content[2]`, in a checkbox label `content[0].label[1]`); the message names the character there. Inlines next to each other in the same style are one text, so a word typed in two of them is shaped as one. A change of style at a word's edge is drawn as always. Paragraphs without right-to-left text are not checked.
- **Shapes.** Arabic letters take the forms of their place in the word, and marks sit on their letters. A zero-width non-joiner (U+200C) or joiner (U+200D) typed in Arabic text steers the joining as it does in Persian or Urdu spelling, also at a word's edge (`U+0628 U+200D` draws the beh in its initial form); elsewhere both stay never drawn. The letters on the two sides of an isolate do not join. A soft hyphen, zero-width space, word joiner or direction mark inside a word draws nothing. Brackets and other mirrored characters are drawn mirrored where they belong to right-to-left text. A Hebrew or Arabic word is never hyphenated, and a soft hyphen typed inside one is no place to break the line, unless a combining mark, a zero-width non-joiner or a direction mark (LRM, RLM, ALM) follows it: the line may then break after those, and the two parts are drawn as two words, without a hyphen. A word wider than its line is cut at the edge, as any word too long for its line, and its letters there take the forms of a word's end and start.
- **Fonts.** A stretch is a longest run of characters in one style and at one level of the order whose script is Hebrew, or is Arabic; a character of no script of its own (a space, a digit, punctuation, a combining mark) takes the script of the character before it at that level, else of the one after it. The letters and marks of a stretch are drawn from one font: the font of the text when it has them all, else the first [fallback font](render.md#fallback-fonts) that has them all, so no word is cut between fonts; a digit, punctuation mark or symbol in it that this font lacks may come from another one. When no font has them all, the render fails with `MISSING_GLYPH` and `details` `{ char, font }`, without `reason`. `char` is the first character of the paragraph that no font it may come from has, or, when each character has some font, the first letter or mark of the stretch that the font of the text lacks. `font` is always the font of the text (for example `Inter-400-normal`), never a fallback font that was tried.
- **Direction characters.** Accepted and not drawn: the marks LRM (U+200E), RLM (U+200F) and ALM (U+061C), the isolates LRI, RLI, FSI and PDI (U+2066 to U+2069) and the embeddings LRE, RLE and PDF (U+202A to U+202C). Isolates and embeddings are nested at most 16 deep, counted together as the algorithm counts them; deeper is `LIMIT_EXCEEDED` with `details` `{ limit: 'maxBidiNesting', value: 16 }`. One paragraph, heading or cell text opens at most 1,024 of them in all; more is `LIMIT_EXCEEDED` with `{ limit: 'maxBidiInitiators', value: 1024 }`, before its order is computed. A closing PDF or PDI with nothing to close is ignored, as the algorithm says.
- **Refused characters.** In a paragraph that holds right-to-left text, a character this library does not lay out there is refused with `MISSING_GLYPH`, as a character no font has, with `details` `{ path, char, reason }`: the path of the block, the character as `U+XXXX`, and one of these reasons (type `CharacterRefusal`, listed under [characters refused by rule](render.md#characters-refused-by-rule)): `'direction override'` for the overrides LRO and RLO (U+202D, U+202E), which make a line show other text than it holds; `'presentation form'` for the presentation forms of Hebrew and Arabic (U+FB1D to U+FDFF, U+FE70 to U+FEFC), letters already shaped, which would be shaped again; `'script not accepted'` for the other right-to-left scripts (Syriac, Thaana, N'Ko and the rest of the right-to-left blocks); `'not in Unicode 13'` for Hebrew and Arabic characters assigned after Unicode 13, whose data the algorithm here uses; `'joining not supported'` for a letter of Unicode 13 that the shaper does not join as Unicode 13 says it joins (its joining type differs from the one in Unicode 13's `ArabicShaping.txt`), which today are the ten letters U+08BE to U+08C7 of Arabic Extended-A, which the shaper's data predates. A character no font has keeps its details as before, `{ char, font }`. Overrides are refused wherever text is reordered; a paragraph without Hebrew, Arabic or an accepted direction character is not reordered, and an override in it is a character like any other, as before.
- **Length.** A paragraph with right-to-left text has at most 65,536 UTF-16 code units; a longer one is `LIMIT_EXCEEDED` with `details` `{ limit: 'maxBidiParagraphLength', value: 65536 }`, before any other work on it.
- **Numbers next to right-to-left text.** The algorithm attaches digits, signs and spaces to the text around them, which is not always what a reader of left-to-right text expects. In a left-to-right paragraph, `المبلغ 1.234,56 €` shows the amount left of the Arabic word and the euro sign at the far right, and in `هاتف: +43 1 234 56 78` the groups of the phone number come out in reverse order. Where you insert a value into such text, wrap the value in an isolate, FSI (U+2068) before it and PDI (U+2069) after it: `'المبلغ \u20681.234,56 €\u2069'` (as a JavaScript string) shows the Arabic word, then `1.234,56 €`. Where you insert a right-to-left name before digits that belong to the left-to-right text (`Zimmer 3B, קומה 2`, where the `2` would otherwise be shown left of the Hebrew word), wrap the name instead.
- **Reading back.** In the tag tree each line of such a paragraph is a `Span` with the line as it was typed in `/ActualText`, so a screen reader or a tool that reads by structure gets the typed text. A line that stops at a line end (see [Inlines](#inlines)), with more visible text after it, has a space at the end of its `/ActualText`, where the font of the last run of the line, the one drawn furthest right, has a space (see [Tags](#tags)). Tools that read the glyphs on the page in the order they are drawn get the right-to-left parts in the order they are shown; `pdftotext` applies its own reordering and does not give the typed text for lines that mix both directions. A soft hyphen, zero-width space or word joiner at the end of a line or paragraph is not in the text read back, in any paragraph. In a paragraph with right-to-left text every other character that draws nothing is read back, also at the end of a line or paragraph; in other paragraphs a zero-width joiner or non-joiner there is not.
- **Text read from the file.** With some fonts (Noto Sans Arabic, for one), Arabic letters that the font draws from one shared shape can be read back from the file as another letter of that shape, for example noon as beh, when you copy, search or extract the text, although the page itself is drawn correctly; some readers also show stray characters where the font draws dots as separate shapes.

### Where shaping differs from HarfBuzz

Hebrew and Arabic are shaped by fontkit. Every accepted letter (every Hebrew and Arabic letter of Unicode 13 but U+08BE to U+08C7, which are refused) takes the joining form HarfBuzz gives it, and no letter or mark is lost, except where a word is drawn as two: split by a digit, an LRM or an embedding, cut at the edge of a line it is wider than, or broken after a soft hyphen and a mark or direction mark or at a zero-width space (see below); and a zero-width joiner at the start of an Arabic word that follows a Hebrew word does not join. In the other cases below the joining forms are HarfBuzz's, and the glyphs, or where they are placed, still differ from what HarfBuzz draws with the same font (the examples are code points, drawn in Noto Sans Arabic or Noto Sans Hebrew):

- A mark typed right after a zero-width non-joiner, a joiner or an empty isolate pair is not attached by the font's anchors to the letter before it: in `U+0628 U+200C U+064E` the fatha is drawn where the pen stands, not above the beh.
- Kerning across a zero-width non-joiner, a joiner or an empty isolate pair is not applied: in `U+0631 U+200C U+063A U+06C1` the reh is not moved toward the ghain.
- A ligature of two marks, or a form a letter takes from its neighbours, is not made across a character that draws nothing or an empty isolate pair: `U+0628 U+0651 U+200F U+0650 U+0628` draws the shadda and the kasra one by one, not as their ligature, and in `U+062F U+2067 U+2069 U+0647` the heh keeps its standalone shape where the font would draw its shape after a letter.
- Stacked Quranic marks follow fontkit's placement of a mark on a mark: in `U+0644 U+06E2 U+064C U+06EC` the U+06EC sits lower than HarfBuzz puts it.
- Marks typed after an empty isolate pair at the end of a word, before a space or at the end of the paragraph, are drawn apart from their letter: in `U+0628 U+2067 U+2069 U+064E` the fatha is drawn to the right of the beh.
- A digit, an LRM or an embedding inside a word splits it into runs of the order, and the letters on either side take the forms of a word's end and start: `U+0628 U+200E U+0628` draws two separate behs where HarfBuzz joins them.
- On one Hebrew letter, a cantillation mark and a point may be drawn in another order: in `U+05D3 U+05B0 U+05C7 U+0591` the etnahta (U+0591) is drawn before the sheva, where HarfBuzz draws it after.
- A soft hyphen followed by a combining mark, a zero-width non-joiner or a direction mark inside a word is still a place where the line may break, after those characters, and the two parts are drawn as two words: in a column too narrow for `U+0628 U+0628 U+0628 U+00AD U+064E U+0628 U+0628 U+0628`, the line breaks after the fatha and each line draws three behs in their initial, medial and final forms.
- A zero-width joiner at the start of an Arabic word that follows a Hebrew word does not join: in `U+05D1 U+05D1 U+0020 U+200D U+0644` the lam keeps its standalone form, where HarfBuzz draws its final form.
- A line broken at a zero-width space inside a word gives its parts the forms of a word's end and start: `U+0628 U+0628 U+0628 U+200B U+0628 U+0628 U+0628` is drawn as one joined word where it fits on its line, and broken at the zero-width space as two words of three behs.

## Blocks

### heading

`heading(level, content, style?)`. `level` is `1` or `2`; `content` is a list of inlines; the paragraph style fields are allowed. A heading is drawn larger and bolder (see Style), is tagged `H1` or `H2`, and is kept on the same page as the first block after it that is not a spacer.

```ts
const title = heading(1, ['Statement of account']);
const subtitle = heading(2, ['Details'], { color: '#1d6a86' });
```

### paragraph

`paragraph(content, style?)`. A list of inlines and the paragraph style fields. Tagged `P`. A paragraph with no visible text takes the height of one empty line and gets no tag.

Lines are broken first-fit: each line takes as many words as fit. A line fits when it is no wider than its width plus a millionth of a point, so text given exactly its own width (by an `auto` column, for one) stays on one line however the lengths around it round. Text is left, right or centre aligned; there is no justified text. A word, or a group of words joined by no-break spaces, that is wider than a line of its own is cut between characters at the line width, without a hyphen; each line takes at least one character, even one wider than the line, and a page number or page count is never cut. A single line is cut after 2,048 UTF-16 code units even if more would fit; this only matters at font sizes below about half a point.

A paragraph can break across pages between any two lines, with widow and orphan control: a single first line is not left at the bottom of a page, and a single last line is not carried to the top of the next. This is given up only where there is no other place to break.

```ts
const note = paragraph(['Payment is due within 14 days.'], { size: 9, align: 'right', spaceAfter: 4 });
```

### table

`table({ columns, header?, rows, rules?, inset?, gutter?, keepLastRows?, splitRows?, autoShrink? })`.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `columns` | `Column[]` | (required) | One entry per column, at least one, see below. |
| `header` | rows of blocks | none | Header rows, tagged with `TH` cells. Each row has exactly one block per column. |
| `rows` | rows of blocks | (required) | Body rows, tagged with `TD` cells. Each row has exactly one block per column. |
| `rules` | boolean or `{ width, color, vertical?, frame? }` | `false` | The lines of the table, see below. `true` is a 0.3 pt black line under every row (and under the last header row). |
| `inset` | number or `{ x, y }`, each 0 to 14,400 | `2` | Padding inside each cell: a number on all four sides, or `x` left and right and `y` above and below, see below. |
| `gutter` | number, 0 to 14,400 | `0` | Space between columns. |
| `keepLastRows` | whole number, 0 to 1,000 | `0` | The last *n* rows go on one page together. |
| `splitRows` | boolean | `false` | A row that does not fit the space left on a page continues on the next one, see below. |
| `autoShrink` | `'proportional'` or `'fair'` | `'proportional'` | How `auto` columns that do not fit are narrowed, see "Column widths". |

A column is one of `{ width: points }` (fixed, 0 to 14,400), `{ auto: true }` (as wide as its widest content), `{ auto: true, maxWidth: points }` (as wide as its widest content, but at most `maxWidth`, 0 to 14,400) or `{ fr: n }` (a share of the width that is left, `n` greater than 0 and at most 1,000), with an optional `align` (`left`, `right`, `center`) that becomes the default alignment of the text in its cells. `maxWidth` on a `width` or `fr` column is `DOCUMENT_INVALID` at `columns[i].maxWidth`; `{ maxWidth }` alone is refused at `columns[i]` (it needs exactly one of `width`, `fr` or `auto`), and `{ auto: false, maxWidth }` at `columns[i].auto`.

Like `width`, `maxWidth` is the whole width of the column, the x inset on both sides included. A column with `maxWidth` wants the natural width of its widest cell plus the x inset on both sides, or `maxWidth` when that is less (compared exactly), and is otherwise an `auto` column like any other (see the steps below). So a maximum at or above the natural width of the column changes nothing: the document has the same bytes as without it. A maximum below it makes the column that wide where the auto columns fit beside the others; there the column is laid out exactly as the fixed column `{ width: maxWidth }` (its text wraps inside it, a word wider than a line is cut), with the same bytes. Where they do not fit, it shrinks with the other auto columns. A column with `maxWidth` is never wider than `maxWidth`.

Where the space available to a table or grid does not depend on its content, three more statements hold: for a table or grid in the page body, and for a grid in a cell of a fixed or `fr` column of such a table or grid. There, to within a millionth of a point, a column with `maxWidth` is never wider than it is without its maximum; no other column of its table or grid is narrower for that maximum (where several columns have one, each leaves more room to the others); and the maximum does not make the fixed columns and gutters of its table or grid too wide. A maximum changes the widths of the columns of its table or grid, the bounded column narrower and others possibly wider, so their content is laid out anew, as with any change of column widths: text wraps onto more or fewer lines, an image in a column that became wider is drawn larger, and the document may need more room than before. The cells are measured as for any `auto` column, so a line of more than 20,000 UTF-16 code units is refused there too.

Each cell holds exactly one block; put several blocks into a `group`. A cell may not hold a table, a section, a page break or a placed block. A table may not appear inside a header or footer.

Without `splitRows`, rows never split across pages. The header rows stay with the first body row and are drawn again above the rows on every page the table continues on (tagged once, as they appear first). A row taller than the page body is `LAYOUT_IMPOSSIBLE`.

With `splitRows: true`, a body row that does not fit the space left on the page is cut and continues on the next page, below the header rows, as often as it has to. Use it for tables whose cells hold running text, such as remarks or descriptions of any length. What applies:

- The body cells of such a table hold text only: a paragraph, a heading, or a group of these, groups in groups included. A group there may not set `keepTogether` or `keepWithNext`. Any other block in a body cell is `DOCUMENT_INVALID`, naming the block. Header cells may hold what every table cell may.
- A cut falls between two lines. Widow and orphan control works inside each cell as it does on a page: a cut does not leave a single first line of a paragraph behind or carry a single last line over.
- A heading in a cell stays with the line after it.
- An empty line (an empty paragraph, or an empty line of a paragraph) stays with the line before it, and at the start of a cell with the line after it, so a piece of a cell does not start with empty lines and no piece holds empty lines alone. Like widow and orphan control, this gives way where the empty lines and the line they stay with do not fit where the row has to start, at the top of a page (below the header rows drawn again there, or below header rows or a heading the table is kept with that start the page): there they are cut like text, and a cell may show only empty lines in that piece.
- Every cell of a row starts on the same page. When some cell cannot start in the space left (not even two lines fit, say), the whole row starts on the next page and is cut there if it has to be.
- A piece of a row is as high as its tallest cell there, and is not stretched to the bottom of the page. Space after a paragraph is dropped where the cut falls.
- Header rows are never cut. A row kept with the header rows, a heading or a group kept with the next block is cut where it stands, below them, whenever anything stands before them on the page and the cut leaves what every row must keep (the rules above: every cell starts on the page, widow and orphan control, a heading with the line after it, empty lines with their neighbours). So the header rows or the heading stand with the first piece of the row, and the rest of the page is not left empty. Where no such cut fits there, the row moves with them to the next page and is cut below them there. Where they start the page, ordinary spacers among them are dropped first (see `spacer`), so the row may fit whole there; otherwise it is cut below them. A row whose text starts with one or two lines followed by empty lines leaves no such cut (the empty lines stay with the line before them, and the first two lines of a paragraph stay together), so it moves with them; with more lines of text first, it is cut between them.
- The last rows that `keepLastRows` keeps together are laid out as before: such a row moves with what it is kept with (the row before it, or the header rows, a heading or a group when it is the table's first row) to the next page whenever anything stands before them on the page, even when the row is taller than a page and moving cannot help; it is cut below what it is kept with only where nothing can move, that is where they start the page. Where a kept row can be cut nowhere below the row before it, `keepLastRows` is given up for it and it starts the next page. `keepLastRows: 1`, and a table of one row, keep no rows together, so their rows are cut as any other.
- Nothing after the table is kept with it. A group with `keepWithNext` that ends with such a table, and a group with `keepTogether` that holds one, are `DOCUMENT_INVALID`. Where only blocks that produce nothing follow the table in the group (an empty group, say), the group's `keepWithNext` has no effect. A heading before the table stays with its first row.
- The row stays one `TR` in the tag tree, and each cell one `TD`.
- `LAYOUT_IMPOSSIBLE` is left for a line, or a heading with the line after it, that fits on no page below the header rows; the error names the block (`content[0].rows[2][1]`, or a block inside the cell's group).

A table whose rows all fit where they stand is laid out exactly as without the option.

`rules` as an object sets the lines: `width` in points (greater than 0, at most 10) and `color` (`#rrggbb`), both required. It draws a line under every row, header rows included. `vertical: true` adds a line between each two columns, in the middle of the gutter when there is one, and `frame: true` adds a line at the top and at both sides, so that with both every cell is closed on all four sides. A table that continues on another page is closed on each page: the line under its last row there, and with `frame` a top line above the repeated header rows, or above the first row when the table has no header. Where `splitRows` cuts a row, the lines between columns and the side lines run along every piece; the line under the row is drawn under its last piece, and with `frame` a line also closes the piece at the cut, so the table is closed at the bottom of the page. `rules: true` draws its line under the last piece only.

The lines are drawn inside the table, over the padding of the cells: they never change the width of a column, the height of a row or where a page breaks. The line under a row and the top line of the frame lie in the padding above and below (the y inset); the lines between columns and the side lines of the frame lie in the padding left and right (the x inset, and half the gutter between columns). A line wider than that padding reaches into the content of the cells, so keep the y inset at least as large as the width for lines under rows, and the x inset for lines between columns and frames: with `inset: { x: 0, y: 4 }`, a frame lies over the text, and so does a line between columns when there is no gutter to hold it (with a gutter wider than the line, the line sits in the gutter). A row lower than the width of the lines (an empty row without y inset, for example) cannot hold them: its lines are drawn where the row is and reach beyond it. Lines are artifacts and add nothing to the tag tree. Each line of each row counts against `maxItems` (see [limits.md](limits.md#limits)).

```ts
const rooms = table({
  columns: [{ width: mm(32) }, { width: mm(30) }, { fr: 1 }],
  header: [[paragraph(['Room'], { weight: 600 }), paragraph(['Condition'], { weight: 600 }), paragraph(['Note'], { weight: 600 })]],
  rows: [[paragraph(['Kitchen']), paragraph(['good']), paragraph([''])]],
  rules: { width: 0.4, color: '#aaaaaa', vertical: true, frame: true },
  inset: 4,
});
```

`inset` as `{ x, y }` sets the padding per axis; both keys are required. The x inset counts wherever the width of a column does (an `auto` column's natural width, the width a cell's content is laid out in and where it starts; `width` and `maxWidth` include it on both sides), the y inset wherever the height of a row does (the height of each row, where its content starts, and with `splitRows` the padding above and below each piece of a cut row). `{ x: n, y: n }` lays a table out exactly as `inset: n`, with the same bytes. A table of labels and values with no padding at the sides and a little above and below:

```ts
const details = table({
  columns: [{ auto: true }, { fr: 1 }],
  rows: [
    [paragraph(['Reader number']), paragraph(['0042-1187'])],
    [paragraph(['Due date']), paragraph(['2026-12-31'])],
  ],
  inset: { x: 0, y: 3 },
  gutter: mm(4),
});
```

A number is checked as before ("must be a finite number", "must be from 0 to 14400"); any other value that is not an object is refused with "must be a finite number or { x, y }". In the object form an unknown key is refused at its path (`content[0].inset.top: unknown key`), a missing key as `content[0].inset.y: is required`, and each value as a number.

Column widths are worked out in this order:

1. Fixed columns take their width. If they and the gutters are wider than the space available, the table is `LAYOUT_IMPOSSIBLE`.
2. `auto` columns take the natural width of their widest cell (the longest line of its text, unbroken) plus the x inset on both sides, or their `maxWidth` when that is less. If the fixed and auto columns together need more than the space available, the table's `autoShrink` decides. `'proportional'` (the default): all auto columns shrink by the same factor, those with `maxWidth` included: each gets the width above times the space left by the fixed columns and gutters, divided by the sum of these widths. `'fair'`: a share is the space left by the fixed columns and gutters divided by the number of auto columns still to be placed; a column whose width above is at most the share keeps it and is placed, and its width comes off the space left; this repeats until no column is placed in a round, and the other columns each get the last share, all the same width. A column with `maxWidth` is never wider than it. With `'fair'`, a short value that cannot be broken (a date, an account number) keeps its width next to a long label, which wraps in the rest. Both rules leave the columns as they are when the auto columns fit; there is no `fr` width left when they do not. A column whose width is at most the x inset on both sides, with content, is `LAYOUT_IMPOSSIBLE` as before: many `auto` columns in little space can leave a share that small.
3. `fr` columns share what is left in proportion to their `fr`. Without an `fr` column the table is only as wide as its columns.

The natural width of a grid (in a cell of an `auto` column) counts a column with `maxWidth` at the smaller of its widest cell and `maxWidth`.

The trap: an `auto` column that holds a long paragraph wants the whole paragraph on one line, so it takes all the space there is and an `fr` column beside it is left with nothing; the table then fails with "column *n* has no room for its content". Give a column that holds running text a fixed or `fr` width, or an `auto` column with `maxWidth`, and keep plain `auto` for short values such as dates and amounts. The same trap holds for a grid in a cell of an `auto` column: it takes its width from its content, so shorter content, or a column with `maxWidth` in it, makes the outer column give it less room when the outer auto columns shrink; it can then have narrower columns, or fail when its own fixed columns no longer fit. Give the outer column a fixed or `fr` width there. A line of a cell in an auto column with more than 20,000 UTF-16 code units is refused before it is measured.

A word wider than its column is cut between characters, as on any line (see paragraph), so a line always holds at least one character and a page number or page count is never cut. A cell is `LAYOUT_IMPOSSIBLE` with the path of the cell ("the content of a cell is wider than its column") when something in it still reaches past the right edge of the column's content box, its width less the x inset on both sides: a single character, or a page number or count, wider than that box, even in a cell that holds only text; or content that cannot be cut (a checkbox square, an image, a line wider than the column). In a right-aligned column such a character is not refused: it is drawn from the right edge and reaches past the left edge of the cell (except for a line with a page number or count in a header or footer, which is held to its column on both edges). A column no wider than the x inset on both sides, with content, is refused before its cells are laid out ("column *n* has no room for its content"). Outside a header or footer, a page number or count is measured as three digits, so one of four or more digits may be wider than measured.

```ts
const prices = table({
  columns: [{ fr: 1 }, { auto: true, align: 'right' }],
  header: [[paragraph(['Item'], { weight: 600 }), paragraph(['Price'], { weight: 600 })]],
  rows: [
    [paragraph(['Inspection of the heating']), paragraph(['45.00'], { features: ['tnum'] })],
    [paragraph(['Cleaning of the staircase']), paragraph(['38.00'], { features: ['tnum'] })],
  ],
  rules: true,
  keepLastRows: 2,
});
```

### grid

`grid({ columns, cells, gutter?, rowGap?, autoShrink? })`. Lays blocks out side by side, like a table without rules, padding, header or tags: the content of each cell is tagged as if it stood on its own. Columns work as for tables, and a grid needs at least one; `gutter` (default `0`, at most 14,400) is the space between columns. `autoShrink` (`'proportional'` or `'fair'`, default `'proportional'`) is the table's option of the same name, see "Column widths"; a grid in a cell sets its own. A row of `cells` may have fewer blocks than there are columns. Cells are aligned at the top. `rowGap` (default `0`, at most 14,400) is the space between adjacent rows: none before the first row or after the last, and also between rows of height 0, as with `rowGap` on choices. The gaps count in the grid's height (a grid in a table cell makes its row taller by them, and a group kept together counts them) but not in its width. A grid never splits across pages, so a gap never meets a page break; a grid taller than the page body, gaps included, is `LAYOUT_IMPOSSIBLE`. A table has no `rowGap`: its rules run the height of each row, so space between rows would break them; its `inset` gives the rows room instead. Cells may not hold tables, sections, page breaks or placed blocks.

```ts
const signatures = grid({
  columns: [{ fr: 1 }, { fr: 1 }],
  gutter: mm(15),
  cells: [[group([spacer(mm(12)), line(), paragraph(['Place, date'], { size: 8 })]), group([spacer(mm(12)), line(), paragraph(['Signature'], { size: 8 })])]],
});
```

Several rows of fields with space between them, in one grid:

```ts
const field = (label: string) => group([spacer(mm(10)), line(), paragraph([label], { size: 8 })]);
const witnesses = grid({
  columns: [{ fr: 1 }, { fr: 1 }],
  gutter: mm(15),
  rowGap: mm(6),
  cells: [
    [field('Witness 1, name'), field('Witness 1, signature')],
    [field('Witness 2, name'), field('Witness 2, signature')],
  ],
});
```

A title beside an address block: the block is as wide as its longest line and stands at the right margin, and a long name wraps inside 70 mm instead of pushing the title into a narrow column. A short address gives the same bytes as `{ auto: true, align: 'right' }`, a long one those of `{ width: mm(70), align: 'right' }`.

```ts
const head = grid({
  columns: [{ fr: 1 }, { auto: true, maxWidth: mm(70), align: 'right' }],
  gutter: mm(5),
  cells: [[
    heading(1, ['Reader card renewal']),
    group([paragraph(['City Library'], { weight: 600 }), paragraph(['Main Street 12']), paragraph(['Westbridge'])]),
  ]],
});
```

### box

`box(content, { stroke?, radius?, inset? })`. A frame around blocks. `stroke` is `{ width, color }` (no frame without it), `radius` rounds the corners, `inset` (default `0`) is the space between the frame and the content: a number on all four sides, or `{ x, y }` with `x` left and right and `y` above and below, as for a table. The x inset counts in the width of the box's content and in its natural width (in a cell of an `auto` column), the y inset in its height. All these lengths are 0 to 14,400 points. A box never splits across pages; one taller than the page body is `LAYOUT_IMPOSSIBLE`. It adds no tag of its own, and may not contain a placed block.

```ts
const notice = box([paragraph(['For office use only'], { weight: 600 })], { stroke: { width: 0.75, color: '#555555' }, radius: 4, inset: mm(4) });
```

### line

`line({ width?, thickness?, color? })`. A horizontal line from the left edge. `width` defaults to the full width available (wider is `LAYOUT_IMPOSSIBLE`), `thickness` to `0.5`, `color` to `#000000`; `width` and `thickness` are 0 to 14,400 points. It is decoration and gets no tag.

```ts
const rule = line({ thickness: 0.75, color: '#777777' });
```

### checkbox

`checkbox({ size?, checked?, label?, gap?, drop?, thickness?, markThickness? })`. A square to tick by hand, drawn with a cross when `checked` is `true`. `size` defaults to `mm(4)` and is 0 to 14,400 points. The optional `label` (a list of inlines) stands to the right of the square, `gap` points away (default: half the square's size; 0 to 14,400), with its first baseline on the bottom edge of the square, or `drop` points above it when `drop` is given; it is tagged `P`. The square itself is decoration. In an `auto` column a checkbox is the square, the gap and its label on one line wide.

`drop` is how far the bottom edge of the square sits below the first baseline of the label, in points: 0 to the square's `size`, `0` by default, which puts the square on the baseline. `thickness` is the stroke width of the square, above 0 and at most 10 points, `0.5` by default. `markThickness` is the stroke width of the cross of a checked square, above 0 and at most 10 points; the cross follows `thickness` unless `markThickness` is given. The block is as tall as the square and the label need together, so it grows when a dropped square reaches below the label. The height of the block is measured from its top, which is the higher of the square's top and the label's first line's top, down to the lower of the square's bottom edge and the label's last line. A `drop` can therefore make the block taller. The end points of the cross of a checked square stay inside the square, but a `markThickness` that is large against `size` draws ink past the edge of the square (about 1 pt at the default `size`, with `thickness` 0.5 and `markThickness` 10), so keep it near `thickness`. When the square is taller than the room above the label's first baseline, a dropped square lets the label move up, and the block can then be shorter than without the drop. In that case, a `drop` moves the label up by the smaller of the `drop` and the difference between the square's `size` and the label's first baseline (measured from the top of the label's first line), and the square stays where it is; a `drop` beyond that difference leaves the label at the top and moves the square down by the rest. Without these keys, or with them at their defaults, the output is unchanged.

```ts
const consent = checkbox({ label: ['I agree to be contacted by email.'] });
```

### choices

`choices({ items, size?, gap?, spacing?, rowGap?, drop?, thickness?, markThickness? })`. Squares with their labels that flow in a line and wrap onto the next one like words: the answers of one question on a form.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `{ label, checked? }[]` | (required) | 1 to 100 items. `label` is a list of inlines, as for a checkbox; `checked: true` draws a cross in the square. An item has no other keys. |
| `size` | number, 0 to 14,400 | `mm(4)` | The side of each square. |
| `gap` | number, 0 to 14,400 | half the size | From a square to its label. |
| `spacing` | number, 0 to 14,400 | the size | Between the items of a line. |
| `rowGap` | number, 0 to 14,400 | `0` | Between lines. |
| `drop` | number, 0 to the size | `0` | How far the bottom edge of each square sits below the first baseline of its label. |
| `thickness` | number, above 0 to 10 | `0.5` | The stroke width of each square. |
| `markThickness` | number, above 0 to 10 | `thickness` | The stroke width of the cross of a checked square: it follows `thickness` unless `markThickness` is given. |

Each item is the square, the gap and its label on one line wide (a label that draws nothing leaves the square alone). Items are placed from left to right, `spacing` apart. An item goes on the current line when it fits the width that is left; otherwise it starts a new line, `rowGap` below. An item wider than the whole width has a line of its own, and its label wraps in the width to the right of its square, as a checkbox label does; when there is no room there at all, the block is `LAYOUT_IMPOSSIBLE`. When the block is laid out, a label of more than 2,048 UTF-16 code units is not measured: it counts as wider than any line, so its item stands alone and its label wraps. (The natural width of a block in an `auto` column measures every label like the text of any cell, and refuses a line of more than 20,000 code units, see table.)

In a line, the first lines of all labels share one baseline, and every square sits on it with its bottom edge, `drop` below it when given, as in a checkbox; a line is as tall as what it holds, so it grows when a dropped square reaches below its labels. The height rule for a `drop`, given under checkbox, holds for a line of choices. In an `auto` column a choices block is all its items on one line wide.

A choices block is one piece for pagination, like a grid or a box: it never splits across pages, and one taller than the page body is `LAYOUT_IMPOSSIBLE`. Each label is tagged `P`, in the order of the items; the squares and crosses are decoration. Allowed wherever a checkbox is: in table and grid cells, boxes, placed blocks, headers and footers, but not in a body cell of a table with `splitRows`.

```ts
const reason = choices({
  items: [{ label: ['Lost'] }, { label: ['Found'], checked: true }, { label: ['Pet'] }, { label: ['Other'] }],
  spacing: mm(6),
});
```

### image

`image({ asset, maxWidth, maxHeight, align?, valign?, alt?, decorative? })`. Draws a PNG or SVG asset passed in `options.assets` under the name `asset`. The image is scaled, keeping its aspect ratio, to the largest size that fits `maxWidth` by `maxHeight` and the width available; a small image is enlarged. `align` (default `left`) places it in the width available. Without `valign` the block is as high as the image; with `valign` (`top`, `middle` or `bottom`) the block is `maxHeight` high and the image sits at its top, middle or bottom, so that images of different shapes line up on one edge and the blocks after them start at the same place. The whole `maxHeight` then takes room on the page, in a header or footer and in a placed block, also where the image drawn is lower. The width an `auto` column gives the image does not change with `valign`. `maxWidth` and `maxHeight` are 0 to 14,400 points. An image is tagged `Figure` with `alt` as its alternative text; `alt` is required and may not be empty unless `decorative` is `true`, which marks the image as decoration without a tag, and is at most 32,767 bytes as written. An image never splits across pages.

Which PNG and SVG files are accepted is listed in [limits.md](limits.md#png).

```ts
const stamp = image({ asset: 'stamp', maxWidth: mm(30), maxHeight: mm(30), align: 'right', alt: 'Stamp of the office' });
const logo = image({ asset: 'logo', maxWidth: mm(14), maxHeight: mm(14), decorative: true });
// A logo of any shape whose bottom edge is 8 mm below the top of its box.
const letterhead = image({ asset: 'logo', maxWidth: mm(40), maxHeight: mm(8), valign: 'bottom', alt: 'Logo of the office' });
```

### qr

`qr({ payload, size, ecc?, quietZone?, alt })`. A QR code for the text `payload` (not empty), drawn as vector squares, `size` points wide and high (at most 14,400). `ecc` is the error correction level, `L`, `M`, `Q` or `H` (default `M`). `quietZone` is the white margin in modules, a whole number from 0 to 100 (default `4`); it lies inside `size`. `alt` is required, not empty and at most 32,767 bytes as written; the code is tagged `Figure`. A QR code wider than the space available is `LAYOUT_IMPOSSIBLE`; a payload that does not fit into a QR code at that level is `DOCUMENT_INVALID`.

Each module (a square of the code) must be at least 0.1 point wide, or the code can be neither printed nor scanned: a `size` smaller than the number of modules (quiet zone included) divided by 10 is `DOCUMENT_INVALID` with the path of `size`, and the message names the smallest size that works. The smallest code, 21 modules with the default quiet zone of 4 on each side, needs 2.9 points. Every dark run of modules is one item counted against `limits.maxItems`.

```ts
const link = qr({ payload: 'https://example.org/statement/2026', size: mm(28), alt: 'QR code: view the statement online' });
```

### placed

`placed({ x, y, width, height, pages?, content })`. Blocks at a fixed position, measured from the top left corner of the page: for example the address field for a window envelope. `x` and `y` are -14,400 to 14,400 points, `width` and `height` 0 to 14,400. The content is laid out in `width`; content taller than `height` is `LAYOUT_IMPOSSIBLE`. `pages` is `first` (default: on the first page, wherever the block stands in the content) or `all` (on every page). A placed block takes no space in the flow and never changes the page count: the text of the page flows under it as if it were not there. Leave room for it with the margins, or, on the first page only, with a kept spacer of the same height: `spacer(height, { keep: true })`. An ordinary spacer does not work there, because a spacer at the top of a page is dropped. A placed block is tagged where it stands in the content, on the first page; on the other pages it is drawn as decoration.

A placed block may not appear inside a table or grid cell, a box, another placed block, a header or a footer.

```ts
// With a top margin of 25 mm: the address field for a window envelope, and the space it needs in the flow.
const address = placed({
  x: mm(25),
  y: mm(47),
  width: mm(80),
  height: mm(40),
  content: [paragraph(['Ms Jane Doe\n12 Example Street\n9999 Sampletown'])],
});
const belowAddress = spacer(mm(65), { keep: true });
```

### group

`group(content, { keepTogether?, keepWithNext? })`. Several blocks as one, for a table or grid cell or to keep them together. `keepTogether: true` puts all of the content on one page; `keepWithNext: true` keeps the end of the group on the same page as what follows. A group adds no tag. Content kept together that is taller than the page body is `LAYOUT_IMPOSSIBLE`, except that ordinary spacers in it (not kept ones) are dropped first.

`keepTogether: 'ifFits'` keeps the content on one page when it fits on one, and lets it break across pages when it does not. `keepTogether` accepts exactly `true`, `false` and `'ifFits'`; anything else is `DOCUMENT_INVALID`. The rules:

- **Fits.** The group fits when its content fits in the page body (the page height less the top and bottom margins, the same on every page; headers and footers stand in the margins and do not change it), stacked as on an empty page: with the gaps between the blocks, without ordinary spacers, and each part between page breaks (or sections) on its own. A group exactly as high as the page body fits. The decision is the one pagination reaches when it places the content from the top of an empty page, with the same sums in the same order, down to their last rounding.
- **When it fits**, it is kept exactly as with `true`: it moves to the next page as a whole when it does not fit where it stands, and the document has the same pages and bytes as with `true`.
- **When it does not fit**, it is laid out as if it had no `keepTogether`: it starts where it stands and breaks across pages, with what holds inside it: headings, `keepWithNext`, widow and orphan control and any `keepTogether: true` in it. It is never `LAYOUT_IMPOSSIBLE` because of its height.
- **Kept with what is around it.** A group that fits alone but not together with what it is kept with (a heading or a block with `keepWithNext` before it, or its own `keepWithNext` with what follows) first moves to the next page with it, as with `true`; there its keep is given up, so it starts at the top of that page, after the heading, and from there it is laid out as unkept content, ordinary spacers before it and in it included, breaking where that page ends. Its last piece still stays with what follows when it has `keepWithNext`. Where it already stands at the top of a page with what it is kept with, it is laid out as unkept content from where it stands. The same happens where a part of the group ends with an ordinary spacer after a block with space after it (a part ends before a page break, before a section, or at the end of the group, with only blocks that take no room after the spacer) and the group fits only when that space is not counted: `true` refuses it, and `'ifFits'` moves it to the next page before its keep is given up.
- **Other keeps.** A `keepTogether: true` inside it, or around it, is never given up: content kept that way that does not fit is `LAYOUT_IMPOSSIBLE` as before. A group with `'ifFits'` inside another one is decided on its own content; when kept content fits on no page, the outermost `'ifFits'` is given up first, one level at a time. A row of a table with `splitRows` kept with the group is cut below it where it stands when the cut leaves what every row must keep, as below a heading; otherwise it moves with the group to the next page, as any kept content does, and is cut below it there, and only where no piece of the row fits there is the group's keep given up.
- **Where nothing breaks.** In a table or grid cell, a box, a placed block, a header or a footer, nothing is split over pages, so `'ifFits'` changes nothing there, like `true`. Like `true`, it may not hold a table with `splitRows` or stand in a body cell of one (`DOCUMENT_INVALID`).

A field of a form, its label kept with the first lines of the answer when a long answer has to break:

```ts
const answer = group([group([paragraph(['Notes'], { weight: 700 })], { keepWithNext: true }), paragraph(['Books may be returned at any branch of the library.'])], { keepTogether: 'ifFits' });
```

A group with `keepWithNext` around a table keeps the table's last row with what follows, for example the totals below an invoice table; with `keepLastRows` on the table, those rows come along.

```ts
const closing = group([paragraph(['Kind regards'], { spaceAfter: mm(8) }), paragraph(['Jane Doe'])], { keepTogether: true });
const items = group([table({ columns: [{ fr: 1 }, { auto: true }], rows: [[paragraph(['Inspection']), paragraph(['45.00'])]], keepLastRows: 3 })], { keepWithNext: true });
const total = paragraph(['Total: 45.00'], { weight: 700 });
```

### section

`section(content, { lang? })`. A part of the document that starts on a new page, tagged `Sect`. `lang`, a language tag, sets the language of its content, written into the tag tree when it differs from the document's. A section may not appear inside a table or grid cell, a box, a placed block, a header or a footer, or in the content of a `beside` block.

```ts
const summary = section([heading(2, ['Zusammenfassung']), paragraph(['Die wichtigsten Punkte in Kürze.'])], { lang: 'de' });
```

### beside

`beside({ side, width, gap?, content })`. Content that flows beside one fixed block. `side` is a block laid out whole in a column `width` points wide at the right edge of the page body (0 to 14,400, greater than 0); `gap` (default `0`, 0 to 14,400 points) is the space between the content and the side; `content` is an array of blocks, laid out in the width that is left (the body width less `width` and `gap`) and paginated like the body: its paragraphs, headings, groups, spacers and tables break across pages as they do anywhere else, with the same keeps, widow and orphan control and repeated table headers, only at the narrower width. The content is the part that runs over pages; the side stands once.

The side stands at the top of the block, on the page where the content starts, and **its column stays reserved for the whole flow**: on every page after the first, the content is still laid out in the narrow width, so its lines do not change width and nothing else is placed in the side's column; it is empty there. What follows the block starts below the taller of the side and the content. The space after the block is the document's `spaceAfter`; the `spaceAfter` of the content's last block is not used.

- **Where the block starts.** The side is never split, and it stands at the top of the content's first block that is not a spacer. When it does not fit in what is left of the current page, the whole block (the side and that first piece of the content) starts on the next page, and nothing of it stays behind but spacers before it: a row of a table with `splitRows` is never cut so that a piece of it stands on a page without the side. When the side fits, the block starts there, and a first row that does not fit entirely is cut at the first place its rules allow below the side's top, up to the bottom of the page, also when the row is kept with what stands before it in the content (header rows, a heading, or a group kept with the next block), as in the body (see the rule for tables above); where its rules allow no cut there, the row moves to the next page with what it is kept with, and the side with them when they start the content. When the side fits but the first row's rules allow no cut in the room beside it, the whole block starts on the next page. Spacers before the content's first block, ordinary or kept, stand before the block, as they would in the body: a spacer at the start of the content moves the whole block down, the side with it, and an ordinary one is dropped at the top of a page.
- **Short content.** When the content is no taller than the side, the two are one piece, as tall as the side, and stay together. The content's height here is the height it has laid out on one page from its first block, with every spacer after that block at its full height. A heading, or a block with `keepWithNext`, at the end of such content is not kept with what follows the block: the block can end a page and what follows it start the next. Content that is taller only because of a spacer is not one piece: it flows like any taller content, and where the flow drops such a spacer, what follows still starts below the side.
- **A side taller than the body** of a page is `LAYOUT_IMPOSSIBLE`. So is a width and gap that leave no room for the content.
- **The side** may be any block a table or grid cell may hold, except a table (so a box with an image and text, a group, a paragraph, an image). The content may hold any block the body holds except a page break, a section, a placed block or another `beside` block.
- **Where it may stand.** In the main flow only: in `content`, in a group, in a section. It is refused with `DOCUMENT_INVALID`, naming the path, inside a table or grid cell, a box, a placed block, a header or a footer. A group with `keepWithNext` that ends with a `beside` block whose content ends with a table with `splitRows` is refused with `DOCUMENT_INVALID`, naming the group's path, as a group with `keepWithNext` ending with such a table is.
- **Tags.** The content's tags are those it has laid out alone; the side's follow them, in reading order.

A list of labelled values beside a framed block. The value is a paragraph and the note below it a smaller one, in a group in the value cell; the value's `spaceAfter` sets the distance from the value to the note. A spacer is refused in a cell that is cut across pages, and the note has no space before it, so use `spaceAfter` there. A row can be cut between the value and the note, or inside the note where its widow and orphan rule allows. `lineHeight` is the height of a whole line (here in points, with the default `leading`), not the gap between two lines: a `lineHeight` of 6.5 on 10 pt text would draw the note over the value.

```ts
const details = beside({
  width: mm(55),
  gap: mm(8),
  side: box(
    [
      image({ asset: 'badge', maxWidth: mm(30), maxHeight: mm(20), align: 'center', alt: 'Badge' }),
      paragraph(['Membership'], { weight: 700, align: 'center' }),
      spacer(mm(1)),
      paragraph(['Valid until 2027-12-31'], { align: 'center' }),
    ],
    { stroke: { width: 0.6, color: '#333333' }, radius: 4, inset: mm(3) },
  ),
  content: [
    table({
      columns: [{ width: mm(30) }, { fr: 1 }],
      splitRows: true,
      gutter: mm(4),
      inset: { x: 0, y: 2 },
      rows: values.map(({ label, value, note }) => [
        paragraph([label], { weight: 600 }),
        group([
          paragraph([value], { lineHeight: 14, spaceAfter: 2 }),
          paragraph([{ text: note, color: '#666666' }], { size: 9, lineHeight: 12 }),
        ]),
      ]),
    }),
  ],
});
```

Limits of the width:

- **A part wider than its column is refused.** A part whose advance is wider than its column is `LAYOUT_IMPOSSIBLE` whatever its alignment (unlike a right-aligned table column, which lets a character reach past its left edge) ('the content beside a block is wider than its column', 'the side of a beside block is wider than its column'), with the path of the part, instead of being drawn over the other column or past the body. A PNG image laid out at a width or height of 0 is drawn at its own size and can leave its column, here as in table cells and the body; an SVG image is then drawn at size 0.
- **Strokes and ink.** The stroke of a frame lies half its width outside the column (stroke width / 2), so a frame that fills its column reaches that far past it. A glyph's advance never leaves its column, whatever its alignment; its ink may reach past the column in proportion to its size: about a tenth of the size for italic letters, more for some accented letters, combining marks and symbols, as in table cells and the body. No figure beyond stroke width / 2 is promised.

### pageBreak

`pageBreak()`. The content after it starts on a new page. A page break never makes an empty page: at the top of a page it does nothing. Not allowed inside a table or grid cell, a box, a placed block, a header or a footer, or in the content of a `beside` block: none of these is ever split over pages.

```ts
const next = pageBreak();
```

### spacer

`spacer(height, { keep? })`. Empty space, `height` points high (0 to 14,400).

An ordinary spacer gives way: in the flow of the page, a spacer that would be the first thing on a page is dropped, it is dropped from a run kept together that would not fit on a page with it, and it never causes an error because of its height.

With `keep: true` (default `false`) the spacer is never dropped. It behaves like an empty block of that height: at the top of a page it stays, so it can hold the text of the first page below a placed block; and one taller than the page body is `LAYOUT_IMPOSSIBLE`, like any other block.

Two consequences of `keep`: a kept spacer as the last block of the document can add a page that holds nothing else, when it does not fit on the page before; and a kept spacer inside content that must stay together (a group with `keepTogether: true`, or between a heading and the block it is kept with) counts towards the height of that content, so content that fits only without it is `LAYOUT_IMPOSSIBLE`.

A heading passes over spacers, kept or not: it stays on the page of the first block after it that is not a spacer. A kept spacer between them moves with them. When only kept spacers follow a heading at the end of the document, the heading does not move for them. An ordinary spacer that follows a heading at the end of the document and does not fit takes the heading with it to the next page, where the spacer is then dropped.

Inside a cell, a box, a placed block or a band every spacer keeps its height, and counts towards the height of what holds it.

```ts
const gap = spacer(mm(10));
const reserved = spacer(mm(60), { keep: true });
```

## Pagination

Blocks are placed from top to bottom. When the next piece does not fit, the page breaks before it, or before an earlier piece on the same page when a keep asks for that. The pieces are the lines of paragraphs and headings, the rows of tables (with `splitRows`, the pieces a row is cut into), and every other block whole (grids, boxes, images, QR codes, lines, checkboxes, choices blocks).

- **Keeps.** A heading is kept with the first block after it that is not a spacer, so it is never the last visible thing on a page when more follows. `group.keepTogether` and `group.keepWithNext` keep content together (`keepTogether: 'ifFits'` only when the content fits on a page); `table.keepLastRows` keeps the last rows of a table together; the header rows of a table stay with its first row.
- **Widows and orphans.** Always on, for every paragraph (see paragraph).
- **Fit.** A piece fits when its bottom is inside the body. With `leading: 'between'` a line ends at its baseline, so a line fits when its baseline does (see [Line-distance model](#line-distance-model)).
- **Space.** `spaceAfter` is dropped when the next piece starts a page. A spacer at the top of a page is dropped, unless it has `keep: true`.
- **Errors.** A piece taller than the page body, or content kept together that is taller than the page body, is `LAYOUT_IMPOSSIBLE` with the path of the block. With more than one problem in a document, the one layout reaches first is reported.
- **Pages.** A document always has at least one page. More pages than `limits.maxPages` (default 200) is `LIMIT_EXCEEDED`.
- **Items.** Every text run, rectangle, line, image and SVG shape on every page, and every element of the tag tree, counts against `limits.maxItems` (default 30,000). Header and footer content, repeated table header rows and blocks placed on every page count once per page.

## Tags

The PDF is tagged for accessibility. The tag tree follows the content: `Document` at the root, then `H1`, `H2`, `P`, `Table` (with `TR`, `TH`, `TD`), `Figure` (with alt text) and `Sect`, and `Span` inside a paragraph or heading for a run that ends with a hyphen added at a line break, and for each line of a paragraph with [right-to-left text](#right-to-left-text). Grids, boxes, groups, lines, spacers and the squares of checkboxes and choices add no elements; headers, footers, decorative images, rules and frames are marked as artifacts. A language is written on an element only where it differs from the language around it.

Text read through the tag tree (by a screen reader, or a tool that extracts text by structure) is the text of the paragraph or heading, whatever the line breaks:

- A line that was broken at a space, or that stops at a line end (see [Inlines](#inlines)) with more visible text after it, ends with a space. *Visible text* means any character other than white space (the space, the no-break space, the other Unicode space characters and the zero width no-break space U+FEFF), line ends, the characters that are never drawn (the soft hyphen U+00AD and the zero-width characters U+200B, U+200C, U+200D and U+2060; see [Inlines](#inlines)) and the direction characters (see [Right-to-left text](#right-to-left-text)). A character that a font draws as a glyph without ink, such as the combining grapheme joiner U+034F, is visible text. It is drawn by itself to the right of the last run of the line, in the font of that run, and takes no room: line widths and alignment do not count it, and nothing on the page moves. Where a line was broken at a space, that font must have a space, or the render fails with `MISSING_GLYPH`. Where the line stops at a line end and the font of the last run has no space, the line gets no space and the render does not fail. A reader may attach a line-end space to the piece that follows it when other text follows on the same line, for example text placed beside it.
- A hyphen added at a line break (by hyphenation, or at a soft hyphen) is read as a soft hyphen (U+00AD), so the word is read whole. The run that ends with it is a `Span` element under the paragraph or heading, with the text as it is read in `/ActualText`. Tools that show the glyphs of a `Span` and not its `/ActualText` (poppler's `pdfinfo -struct-text`, for one) still print the hyphen.
- A hyphen of the text itself stays, and a word cut at the line width is read whole.
- A line end (`\n` or any other, see [Inlines](#inlines)) followed by more visible text is read as a space, where the font of the last run of the line has a space (see the first bullet): `Line one\nLine two` is read as `Line one Line two`.

Headers, footers and other artifacts get the space but no `Span`. Text extracted by its position on the page is not affected.

## Nesting

Blocks may be nested at most 64 levels deep, and a block may not contain itself. Where a block may not appear:

| Block | Not allowed in |
| --- | --- |
| `table` | table or grid cells, headers and footers |
| `section` | table or grid cells, boxes, placed blocks, headers and footers; the content of a `beside` block |
| `pageBreak` | table or grid cells, boxes, placed blocks, headers and footers; the content of a `beside` block |
| `placed` | table or grid cells, boxes, placed blocks, headers and footers; the content of a `beside` block |
| `beside` | table or grid cells, boxes, placed blocks, headers and footers; the content of another `beside` block |
