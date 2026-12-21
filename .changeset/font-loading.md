---
"@inkvero/pdf-renderer": patch
---

Font files are checked more strictly and read within bounds that follow from their size, and `timeoutMs` holds while a font is read or a text is laid out. In a TrueType font, the glyph offsets must ascend: the outline of each glyph starts at or after that of the glyph before it. A font that does not meet this is refused with `DOCUMENT_INVALID`, naming the family and the reason. WOFF2 files, which were not drawn correctly, are refused with `DOCUMENT_INVALID`. Colour fonts (with `COLR` and `CPAL` tables), whose colour glyphs were not drawn, are refused with `DOCUMENT_INVALID` and a reason that says colour fonts are not supported. The output for sound fonts does not change. See [Font files](docs/limits.md#font-files).

WOFF files are now kept across renders like TrueType and OpenType files, so later renders with the same WOFF file use it as parsed the first time. A WOFF file counts against `maxInputBytes` by its size as passed; the WOFF files of one render or text checker may unpack to at most 4 times `maxInputBytes` together.

A text checker used for many checks stays within the memory its fonts may take (`maxFontTables`): once what its checks have made of the fonts passes half of that, the next check reads the fonts again within its own `timeoutMs` and `signal`, and lets go of what was made. A single check whose text alone needs more than that is refused with `LIMIT_EXCEEDED`, and the checks after it go on. The memory the fonts of one render may take is counted from each font's file, what the font library makes of its tables (by the size of each part, when it is first read), each glyph by its kind, the last text laid out in each font, and what drawing holds while it runs; the bound follows `maxInputBytes`, so a host that passes more or larger fonts in one render raises `maxInputBytes` for them.

Documents that use very many different characters of an OpenType font with CFF outlines, such as a font for Chinese, Japanese or Korean, need less memory: the outline of a glyph is kept only while it is written into the file. Such fonts are drawn as before, byte for byte.

The work of laying out a text in a font is counted and bounded, in a render and in a text checker alike. A font whose layout tables would make each glyph slow to set up is refused when it is read, in a render and when a text checker is made (see Font files in the limits). If the fonts are not under your control, set `timeoutMs` for renders and for checks: without it, a damaged font can make one take a very long time.

The errors that `render` and text checks reject with do not keep the fonts of that render or check alive, and neither does the document a render writes once its output has ended or the render has stopped.

Rendering within these bounds costs some speed: with some fonts a render takes up to about a quarter longer, with most fonts much less. We expect to improve this in a later release.
