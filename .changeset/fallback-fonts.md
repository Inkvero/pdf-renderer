---
'@inkvero/pdf-renderer': minor
---

New render option `fallbackFonts`: an ordered list of registered font families. A character the font of its text has no glyph for is drawn from the first fallback family whose face has one: the family's face of the same weight and style or, when the family has no such face, its face of weight 400 and style normal. A character no font has still fails with `MISSING_GLYPH`. Without the option nothing changes, and with it a document in which no character falls back has the same bytes as before. At most 8 families, each with a face of weight 400 and style normal and a space character in every face. No hyphen is added at a line break after a character from a fallback font that has no hyphen. Fallback fonts do not add right-to-left or other unsupported scripts: a right-to-left character is never taken from a fallback font. See `docs/render.md`.
