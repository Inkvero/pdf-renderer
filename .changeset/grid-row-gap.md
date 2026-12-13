---
'@inkvero/pdf-renderer': minor
---

New grid option `rowGap`: the space between adjacent rows of a grid, from 0 to 14,400 points, `0` by default. There is no gap before the first row or after the last, and there is one between rows of height 0 too, as with `rowGap` on choices. The gaps count in the grid's height (a grid in a table cell makes its row taller by them, a group kept together counts them, and a grid taller than the page body with them is `LAYOUT_IMPOSSIBLE`, as any grid taller than it) but not in its natural width. Rows of fields, such as signatures, now need one grid instead of one grid per row with a spacer. `rowGap` is validated as `gutter` is (`DOCUMENT_INVALID` with its path); on a table it is an unknown key, as before, since a table's rules run the height of each row. Documents without the option, and with `rowGap: 0`, render to the same bytes as before. See `docs/document-tree.md`.
