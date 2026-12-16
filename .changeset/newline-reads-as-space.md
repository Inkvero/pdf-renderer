---
"@inkvero/pdf-renderer": minor
---

A newline (`\n`) followed by more visible text (any character other than white space, newlines, the characters that are never drawn and the direction characters, as defined under Tags in `docs/document-tree.md`) in a paragraph or heading is now read as a space through the tag tree. Before, `Door 3.\nPlease ring` was read by a screen reader, or by a tool that extracts text by structure, as `Door 3.Please ring`, the two words joined; it is now read as `Door 3. Please ring`. The space is drawn by itself at the end of the line, in the font of the last run, and takes no room, as for a line broken at a space.

This changes the bytes of existing documents: every document with a newline followed by more visible text is written differently after the update (one extra positioned space for each such line, a few bytes each). Its visible page, its layout and the text taken by position on the page (for example by `pdftotext`) do not change, and a document without such a newline is written byte for byte as before.

Where the font of the last run on a line has no space, a line that a newline ends gets no space, as before, and the render does not fail with `MISSING_GLYPH` for that. A line broken at a space still needs a space in that font. A reader may attach a line-end space to the piece that follows it when other text follows on the same line. See `docs/document-tree.md`.
