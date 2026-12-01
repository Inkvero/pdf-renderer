# @inkvero/pdf-renderer

## 0.1.0

### Minor Changes

- First release. `render` lays out a plain document description (headings, paragraphs, tables, grids, boxes, lines, checkboxes, PNG and SVG images, QR codes, placed blocks, groups, sections, page breaks and spacers) and writes tagged PDF/A-2a, validated with veraPDF.
  
  - The same input and library version give the same bytes. Tested between Node 22 and 26 on Linux in the test suite, and observed identical on macOS (arm64) and on Linux (x86-64 and arm64). No clock, no network, no file access; fonts and images are passed as bytes.
  - Headers and footers with page numbers, widow and orphan control, keeps, table header rows repeated on every page, hyphenation for German, English, Turkish and Bosnian.
  - Limits on pages, input size, images, gradients, paths and text work, a time limit and an abort signal; every problem with the input is reported as a `RenderError` with a code and details.
