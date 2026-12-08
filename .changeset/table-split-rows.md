---
'@inkvero/pdf-renderer': minor
---

Table rows can continue on the next page: with `splitRows: true` on a table, a body row that does not fit the space left on the page is cut between the lines of its paragraphs and continues below the repeated header rows, so a cell may hold more text than fits on one page. Every cell of a row starts on the same page, widow and orphan control applies inside the cells, boxes, images and kept groups move whole, and the row stays one `TR` in the tag tree. A framed table is closed where a row is cut. Only a line or an uncuttable block that fits on no page is still `LAYOUT_IMPOSSIBLE`. Without the option, and for tables whose rows all fit where they stand, the output is the same bytes as before.
