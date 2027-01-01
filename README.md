# @inkvero/pdf-renderer

A Node library that lays out a plain document description and writes deterministic, tagged PDF/A-2a. You describe a document as a tree of blocks (headings, paragraphs, tables, images, QR codes and a few more), pass the fonts as bytes, and get the PDF back as bytes. It runs in Node only, with no binary to install and no DOM.

## Install

```sh
npm install @inkvero/pdf-renderer
```

Node 22 or newer. The package is an ES module.

## Example

```js
import { readFile, writeFile } from 'node:fs/promises';
import { A4, heading, mm, paragraph, render } from '@inkvero/pdf-renderer';

const fonts = [
  { family: 'Inter', weight: 400, style: 'normal', data: await readFile('fonts/Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: await readFile('fonts/Inter-Bold.ttf') },
];

const document = {
  meta: { title: 'Hello', author: 'Example Ltd', lang: 'en', creationDate: '2026-12-01' },
  page: { ...A4, margins: { top: mm(25), right: mm(20), bottom: mm(25), left: mm(20) } },
  style: { font: 'Inter', size: 11 },
  content: [
    heading(1, ['Hello']),
    paragraph(['This paragraph is laid out, tagged and written as PDF/A-2a.']),
  ],
};

const { pdf, pageCount, sha256 } = await render(document, { fonts });
await writeFile('hello.pdf', pdf);
console.log(pageCount, sha256);
```

In TypeScript, `render` takes a `DocumentNode`. A tree you parsed from JSON goes through `validateDocument` first, which checks it and returns it typed: `render(validateDocument(JSON.parse(text)), { fonts })`. `render` checks the tree again either way.

`render(document, options)` returns `{ pdf, sha256, pageCount, renderer, templateVersion }`: the file as a `Uint8Array`, its SHA-256, the number of pages, the name and version of the renderer (`inkvero-pdf-renderer 0.1.0 a-2a`, also written into the file) and the `templateVersion` from the document's metadata, if it has one. The template version is not written into the file; named text values of your own are, with `meta.custom` (`custom: { FormRevision: '3' }`), in the document information and the XMP metadata, where standard PDF readers show them ([docs/document-tree.md](docs/document-tree.md#values-of-your-own)).

## Options

| Option | Description |
| --- | --- |
| `fonts` | Required. The font faces, each `{ family, weight, style, data }` with `weight` 400, 600 or 700, `style` `'normal'` or `'italic'` and `data` the bytes of a static TrueType or OpenType file. At most 64. |
| `assets` | The images that `image` blocks name, as `{ name: { type: 'png' \| 'svg', data } }` with `data` the file's bytes. At most 256. |
| `limits` | Changes to the default limits (type `Limits`), for example `{ maxPages: 20 }`. |
| `timeoutMs` | A time limit in milliseconds; past it the render rejects with `TIMEOUT`. It measures wall time, so renders running at the same time count against each other's limits. |
| `signal` | An `AbortSignal`; aborting it stops the render with `ABORTED`. |

Any other key is refused, symbol and non-enumerable keys included, so a misspelt option cannot be ignored silently. A problem in the options is reported with a path that starts with `options.`, for example `options.fonts[0].data`. [docs/render.md](docs/render.md) describes the options and the result in full, with an example of passing images, and the other exports (`checkAsset`, `clearMemory`, `fontLookups`, `validateDocument`, `version`, `A4`, `mm`).

`checkAsset(data, options)` checks one PNG or SVG file the way `render` checks an asset, without a document, and resolves with `{ kind, width, height }` or rejects with the same `RenderError` as `render`: for example to check an uploaded logo at once. What depends on the document, such as the size of the image block and the limits of the whole document, is found by `render` only.

`createTextChecker(options)` makes a checker for the text of a paragraph or heading: `checker.check(paragraph, { style, lang })` throws the same `RenderError` that `render` throws for that text (a character no font has, a private-use character, a direction override next to right-to-left text, a face that is not among the fonts), without a document, for example to check a typed answer at once. What depends on the geometry and on the whole document is found by `render` only.

## What it does

- **Blocks:** headings (two levels), paragraphs, tables, grids, boxes, lines, checkboxes, choices (check boxes with labels that flow in a line), PNG and SVG images, QR codes, placed blocks at a fixed position, groups, sections, page breaks and spacers.
- **Text:** font, size, weight, italic, colour, line height, two line-distance models (the extra distance around each line, or only between lines), OpenType features (tabular figures, for example), language; left, right or centred lines; hyphenation for German, English, Turkish and Bosnian; page numbers and the page count anywhere in the text; fallback fonts for characters the font of the text lacks.
- **Pages:** any page size and margins, headers and footers (a different one on the first page if you like), widow and orphan control, keeps, table header rows repeated on every page, the last rows of a table kept together, and table rows that continue on the next page.
- **Accessibility:** a tag tree that follows the content, alt text for images and QR codes, the language of the document and of sections in other languages.

Every node of the document tree is described in [docs/document-tree.md](docs/document-tree.md).

## What it does not do

- No justified text, lists, cell spans, footnotes or multi-column text.
- No markup or template file format: documents are built in code, as a plain tree.
- No PDF/A-3 with embedded files, no PDF/UA claim, no watermarks, links or bookmarks.
- It does not work on existing PDFs (merging, stamping) and does not turn pages into images.
- Scripts: left-to-right scripts that need no reordering or complex shaping, such as Latin, Greek and Cyrillic, and [Hebrew and Arabic inside left-to-right paragraphs](docs/document-tree.md#right-to-left-text) (names and remarks in German or English text, say). A right-to-left paragraph or document direction, the other right-to-left scripts, CJK line breaking and Indic scripts are not supported.
- Fonts: static TrueType or OpenType files, or WOFF files holding one. Variable fonts and WOFF2 files are refused. A weight or style with no registered face is an error; it is never synthesised. A character the font of its text lacks is an error too, unless a [fallback font](docs/render.md#fallback-fonts) has it and may supply it (symbols, punctuation, Latin, Greek and Cyrillic, and Hebrew and Arabic in a paragraph that holds them; no other scripts).
- Hyphenation is off by default, and only for the four languages above.

## Line distance

By default half of the extra line distance lies above the letters of each line and half below, and a line fits a page when its whole line height does. Set `style: { font, leading: 'between' }` on the document to put the extra distance only between lines instead: a line then runs from the cap height of its tallest run (in the font its style names) to its baseline, a block from its first cap top to its last baseline, and a line fits a page when its baseline does. For Inter at 10 pt with a line height of 13.775 pt:

| | default (`'around'`) | `'between'` |
| --- | --- | --- |
| A paragraph of 1 and of 5 lines | 13.78 and 68.88 pt | 7.28 and 62.38 pt |
| First baseline below the top of the body | 10.53 pt | 7.28 pt |
| A table row of one line with `inset: 3` | 19.78 pt | 13.28 pt |

Choose `'between'` when a document must match the positions and page breaks of a layout made with that model; otherwise keep the default, which lays out every document exactly as before. [docs/document-tree.md](docs/document-tree.md#line-distance-model) gives the rules for every kind of block.

## Known limits

- **SVG from design tools** may carry metadata, editor elements, CDATA sections or style sheets beyond the fixed form the reader accepts (simple selectors only), which are refused by design. Run such a file through an SVG optimiser that removes metadata and inlines styles before you pass it. Masks are drawn; filters, live text and blend modes are refused, with `details.feature` set to `'filter'`, `'text'` or `'blend-mode'` so you can tell these apart.
- **Long words** of more than 100 characters are cut at the line width, never hyphenated.
- **Bounds on the tree:** lengths are at most 14,400 pt (the largest page side PDF/A allows), font sizes from 0.1 to 2,000 pt, the title, author, alt texts and template version at most 32,767 bytes as written into the PDF, and `meta.custom` at most 32 values of at most 4,096 code units, 16,384 bytes in all. [docs/document-tree.md](docs/document-tree.md#bounds) lists every bound.

## Output

- **PDF/A-2a.** Tagged, with every font embedded and subset and an sRGB output intent. The test suite validates the files it writes with [veraPDF](https://verapdf.org/).
- **Deterministic.** The same input, the same library version and the same resolved dependencies give the same bytes on every Node.js build: the library compresses with its own pinned deflate ([pako](https://github.com/nodeca/pako) 3.0.3), never with the zlib of the runtime, so the official builds and the Alpine and Fedora packages (which link the system's zlib or zlib-ng) write the same file, and a Node.js upgrade that changes its zlib does not change it. Tested on Node 22 and 26 and on the Alpine and Fedora packages on Linux in CI, and observed identical on macOS (arm64) and Linux (x86-64 and arm64). Commit a lockfile so that the dependencies of the library stay the same; the library pins its own direct dependencies exactly. The bytes are not promised to stay the same across library versions. [docs/limits.md](docs/limits.md#determinism) explains why.
- **Self-contained.** No clock (dates come from `meta.creationDate`), no network. Fonts and images are passed as bytes. The one file read is pdfkit's own sRGB colour profile, which pdfkit loads from its package directory once per process; if you bundle your application, keep pdfkit external or ship `pdfkit/js/data/sRGB_IEC61966_2_1.icc` next to it.
- **No active content.** The library never writes the PDF names `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile`, `/SubmitForm`, `/ImportData`, `/RichMedia` or `/XFA` as PDF objects. Compressed streams are binary and can hold any byte sequence by chance, the bytes of those names included, so a scanner that searches the raw file for them instead of parsing the PDF will now and then flag a valid file (about 1 in 280 for a short name such as `/JS` in a 60 KB file); the same input gives the same bytes on every retry.

## Errors

`render` rejects only with a `RenderError`. It has a `code` (type `RenderErrorCode`), a `message` and `details`. The codes are `DOCUMENT_INVALID` (a malformed tree or options, an unknown option, an unusable font, a missing font face), `MISSING_GLYPH` (a character not in its font, or a private-use character, refused with `details.reason`), `ASSET_INVALID` (a PNG or SVG outside the accepted subset, or an SVG drawing too large or too small for the image block that places it, with `details.path` naming the block, as [docs/limits.md](docs/limits.md#bounds) explains; `details.feature` names a filter, live text or a blend mode), `LIMIT_EXCEEDED`, `TIMEOUT`, `ABORTED`, `LAYOUT_IMPOSSIBLE` (content that cannot be placed, such as a table row taller than a page) and `INTERNAL`. `INTERNAL` means a defect in the library or one of its dependencies, not a problem with the input: please [report it](https://github.com/Inkvero/pdf-renderer/issues), with `details.cause`, which holds the original error message. `details` names the place: `path` in the document (or in the options, starting with `options.`), `asset`, `limit`, `char` and `font`. See [docs/limits.md](docs/limits.md#errors).

## Limits

| Limit | Default |
| --- | --- |
| `maxPages` | 200 |
| `maxInputBytes` | 8,000,000 (document tree, fonts and assets) |
| `maxImagePixels` | 2048 × 2048 per PNG |
| `maxDocumentImagePixels` | 2 × 2048 × 2048 for all PNGs |
| `maxGradients` | 3,000 |
| `maxGradientStops` | 20,000 |
| `maxPathSegments` | 250,000 |
| `maxShapedCharacters` | 5,000,000 |
| `maxItems` | 30,000 (positioned items and tag elements) |

Pass `limits` to `render` to change them, and `timeoutMs` or `signal` to stop a render. [docs/limits.md](docs/limits.md) explains each limit, the fixed bounds, the PNG and SVG subsets, the determinism promise and the security stance.

## Examples

[`examples/`](examples) holds three made-up documents, built the way an application would build them:

- [`letter.ts`](examples/letter.ts): a two-page letter with an address field for a window envelope, a table of facts, a QR code, a footer with page numbers and a section in German on its own page;
- [`invoice.ts`](examples/invoice.ts): a three-page invoice whose table repeats its header row on every page, with totals and a payment box with a QR code;
- [`form.ts`](examples/form.ts): a one-page form with lines to write on, checkboxes, a framed area and two signature lines.

To render them into a directory:

```sh
npm run examples -- out
```

This builds the package and runs `examples/run.ts`, which writes `letter.pdf`, `invoice.pdf` and `form.pdf` and prints the page count and SHA-256 of each. Node runs the TypeScript files directly from version 22.18 on. The examples import the package by its name, `@inkvero/pdf-renderer`, as your code would; inside this repository that name resolves to the build in `dist`. They use the fonts in `test/fonts`. The tests render the same documents and validate them, and CI compares their bytes between Node versions.

## Timings

Measured with `scripts/measure-examples.mjs` on 15 December 2026, on an Apple M1 (8 cores), macOS 27.2, Node 26.13.1, with a load average of about 4 to 8 from other work. These are measurements on one development machine, not guarantees.

| Example | Pages | Median of 20 renders | Peak memory of one render in a new process |
| --- | --- | --- | --- |
| letter | 2 | 83 ms | 186 MB |
| invoice | 3 | 107 ms | 218 MB |
| form | 1 | 29 ms | 184 MB |

The times are for `render` alone, in a process that has rendered the document three times before; the memory is the maximum resident set size of the whole Node process.

Longer documents take longer. Measured during development with generated prose: about 0.5 s for a three-page letter of about 1,400 words with a table, about 2 s for 15 pages, and about 24 s and about 325 MB for about 200 pages. Long documents are slow; if you render input you do not control, set `timeoutMs`.

## Fonts

The package bundles no fonts. Pass each face you use as bytes: `{ family, weight, style, data }`, with `weight` 400, 600 or 700 and `style` `normal` or `italic`. Static TrueType or OpenType files work; variable fonts are refused, and a face the text uses but you did not pass is an error. The tests and examples use [Inter](https://rsms.me/inter/), whose static faces come with its releases ([github.com/rsms/inter](https://github.com/rsms/inter/releases)), and DejaVu Sans Mono. The licences of the fonts you embed are yours to check.

## Dependencies

- [pdfkit](https://github.com/foliojs/pdfkit) writes the PDF.
- [fontkit](https://github.com/foliojs/fontkit) reads the fonts and shapes the text.
- [linebreak](https://github.com/devongovett/linebreaker) finds the places where a line may break (a space before a middle dot is one more, see [the document tree](docs/document-tree.md#inlines)).
- [hyphen](https://github.com/ytiurin/hyphen) supplies the hyphenation patterns for German, English, Turkish and Croatian (used for Bosnian).
- [qrcode](https://github.com/soldair/node-qrcode) builds the QR code matrix.
- [pako](https://github.com/nodeca/pako) compresses the streams of the PDF, so that the bytes do not depend on the zlib of the Node.js build.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: see [SECURITY.md](SECURITY.md).

## Licence

[Apache License 2.0](LICENSE).
