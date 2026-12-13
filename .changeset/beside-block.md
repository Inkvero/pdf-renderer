---
'@inkvero/pdf-renderer': minor
---

New block `beside({ side, width, gap?, content })`: a flow of blocks beside one fixed block at the right. The content (paragraphs, headings, groups, spacers, tables with `splitRows` and their repeated headers) is laid out in the width left of the side and paginated like the body; the side is laid out whole at the top of the first page of the content, and its column stays reserved, and empty, for the whole flow. What follows starts below the taller of the two. When the side does not fit in what is left of a page, the block starts on the next page; a side taller than the page body is `LAYOUT_IMPOSSIBLE`. Allowed in the main flow only: refused with `DOCUMENT_INVALID` in a table or grid cell, a box, a placed block, a header or a footer, and a page break, a section, a placed block or another `beside` block is refused in its content. A document without the block gives the same bytes as before. See `docs/document-tree.md`.
