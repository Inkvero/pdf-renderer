---
'@inkvero/pdf-renderer': minor
---

A space or a no-break space next to a character drawn in a fallback font is now drawn in the font of the text, with that font's width. Before, a space after such a character took the fallback font's own space, which can be much wider (an emoji font's space is as wide as an emoji), so a sentence with a symbol in it had a gap after the symbol. A row of symbols separated by spaces, such as a row of check boxes, now has the spacing of the body font too. Lines may break at other places and pages may change where such a space occurs; the text itself, its reading order and the text read back are unchanged. Text with right-to-left characters is laid out as before. Each such space is a piece of its own, so a very long row of symbols separated by spaces counts more pieces against the limit of a block.
