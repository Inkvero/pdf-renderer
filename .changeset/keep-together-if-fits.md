---
'@inkvero/pdf-renderer': minor
---

A group takes `keepTogether: 'ifFits'`: its content is kept on one page when it fits on one, and breaks across pages when it is taller than the page body, instead of failing. A form field with a short answer moves to the next page whole, as with `keepTogether: true`; a long answer starts where it stands and continues on the next pages, with the keeps inside the group (headings, `keepWithNext`, widow and orphan control, `keepTogether: true`) still applied. Such a group is never `LAYOUT_IMPOSSIBLE` because of its own height.

Whether it fits is decided once, from the heights the layout has already measured, against the page body, which is the same on every page. Where `keepTogether: true` lays a document out, `'ifFits'` gives the same pages and the same bytes. A group that fits alone but not together with what it is kept with (a heading before it, or its own `keepWithNext`) moves to the next page first and breaks there. `docs/document-tree.md` states every rule.

`keepTogether` accepts exactly `true`, `false` and `'ifFits'`; any other value is `DOCUMENT_INVALID` with its path, now with the message `must be one of true, false, "ifFits"`. `keepTogether: true` behaves as before, and documents that do not use the new value give the same bytes as with 0.6.0.
