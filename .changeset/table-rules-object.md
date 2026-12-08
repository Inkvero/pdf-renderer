---
'@inkvero/pdf-renderer': minor
---

Tables can be ruled in a chosen width and colour, with lines between columns and a frame: `rules` now also takes `{ width, color, vertical?, frame? }` (type `TableRules`). The object form draws a line under every row, header rows included; `vertical` adds the lines between columns and `frame` the top and side lines, and a table that continues on another page is closed on each page. The lines are artifacts drawn over the cell padding, so they change no column width, row height or page break; each counts against `maxItems`. `rules: true` and tables without rules give the same bytes as before.
