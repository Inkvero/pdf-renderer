---
"@inkvero/pdf-renderer": patch
---

Font files are checked more strictly and read within bounds that follow from their size, and `timeoutMs` holds while a font is read or a text is laid out. WOFF2 files, which were not drawn correctly, are refused with `DOCUMENT_INVALID`. Colour fonts (with `COLR` and `CPAL` tables), whose colour glyphs were not drawn, are refused with `DOCUMENT_INVALID` and a reason that says colour fonts are not supported. The output for sound fonts does not change. See [Font files](docs/limits.md#font-files).

WOFF files are now kept across renders like TrueType and OpenType files, so later renders with the same WOFF file no longer parse it again.

A text checker used for many checks stays within the memory its fonts may take (`maxFontTables`): once what its checks have made of the fonts passes half of that, the next check reads the fonts again within its own `timeoutMs` and `signal`, and lets go of what was made. A single check whose text alone needs more than that is refused with `LIMIT_EXCEEDED`, and the checks after it go on.
