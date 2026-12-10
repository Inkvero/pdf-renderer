---
'@inkvero/pdf-renderer': patch
---

The variation selectors U+FE0E and U+FE0F (text and emoji presentation, often found after a symbol in pasted text, as in `☑️` or `⚠️`) are no longer refused with `MISSING_GLYPH`: they are removed from a text before it is laid out, so a text with them is laid out, drawn and read back exactly as the same text without them, and a symbol followed by one is drawn from a fallback font where the font of the text lacks it. Only these two: other variation selectors are characters like any other, and a symbol that only a colour emoji font has still fails with `MISSING_GLYPH`. The title, the author and alt texts keep them as before. A document without them has the same bytes as before. See `docs/document-tree.md`.
