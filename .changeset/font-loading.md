---
"@inkvero/pdf-renderer": patch
---

Font files are checked more strictly and read within bounds that follow from their size, and `timeoutMs` holds while a font is read or a text is laid out. WOFF2 files, which were not drawn correctly, are refused with `DOCUMENT_INVALID`. Colour fonts (with `COLR` and `CPAL` tables), whose colour glyphs were not drawn, are refused with `DOCUMENT_INVALID` and a reason that says colour fonts are not supported. The output for sound fonts does not change. See [Font files](docs/limits.md#font-files).

WOFF files are now kept across renders like TrueType and OpenType files, so later renders with the same WOFF file no longer parse it again.
