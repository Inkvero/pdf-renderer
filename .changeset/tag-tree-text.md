---
'@inkvero/pdf-renderer': minor
---

Text read through the tag tree is now the text of the paragraph or heading: a line that was broken at a space ends with that space, and a hyphen added at a line break is read as a soft hyphen, so a screen reader reads `Wohnungseigentümerinnen` whole where the page shows `Wohnungsei-` and `gentümerinnen`. The space is drawn by itself to the right of the last run of the line, in that run's font, and takes no room; the hyphenated run is a `Span` element with `/ActualText`. Nothing visible changes, and text extracted by position is the same. A document without such a line break has the same bytes as before; others differ in these additions only. The font of the last run of a line broken at a space must have a space character, or the render fails with `MISSING_GLYPH`. A newline in a text still adds nothing to the text read through the tag tree.
