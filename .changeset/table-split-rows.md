---
'@inkvero/pdf-renderer': minor
---

Table rows can continue on the next page: with `splitRows: true` on a table, a body row that does not fit the space left on the page is cut between two lines of its text and continues below the repeated header rows, so a cell may hold more text than fits on one page. The body cells of such a table hold text only (paragraphs, headings and groups of them); other blocks there are `DOCUMENT_INVALID`, and so is such a table as the end of a group with `keepWithNext` or inside a group with `keepTogether`. Every cell of a row starts on the same page, widow and orphan control applies inside the cells, and the row stays one `TR` in the tag tree. A framed table is closed where a row is cut. Only a line, or a heading with the line after it, that fits on no page is still `LAYOUT_IMPOSSIBLE`. Without the option the output is the same bytes as before, and so it is with the option for a table whose rows all fit where they stand.
