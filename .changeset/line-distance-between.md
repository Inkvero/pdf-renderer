---
'@inkvero/pdf-renderer': minor
---

Add `leading` to the document's `style`: `'around'` (the default, as before) or `'between'`. With `'between'` the extra line distance lies only between lines: a line runs from the cap height of its tallest run to its baseline, a paragraph from its first cap top to its last baseline, and a line fits a page when its baseline fits. A table row is its inset, its cell lines and its inset; a box ends at its last baseline plus its inset; the first line of a page, a cell, a box, a header or a placed block has its cap top at the top. `{ em }` line heights are taken against the paragraph's own size in this model. The option holds for the whole document and is refused on a block. Documents that do not set it, or set `'around'`, are laid out exactly as before.
