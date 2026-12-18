---
"@inkvero/pdf-renderer": patch
---

Text is laid out faster. Most of the time of an ordinary document went to the font library looking every glyph up in every rule of the font's features (ligatures, contextual forms, kerning) one by one. The renderer now looks a glyph up only in the rules that can apply to it, remembers which rules a set of features uses, and keeps the character map and the glyph classes of each font file as tables. The output is the same, byte for byte. A process that renders document after document in the same fonts gains the most: the tables are kept with the fonts it keeps (`rememberFonts`). They are bounded: at most 1 MB a font file and 8 MB in all, and a font past a bound is laid out as before. This needs the font library this package depends on exactly as it is published; a copy rewritten by a bundler or a minifier is used as it is. See `docs/limits.md` and `docs/render.md`.
