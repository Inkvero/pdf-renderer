# @inkvero/pdf-renderer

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
