---
'@inkvero/pdf-renderer': minor
---

New image option `valign`: `top`, `middle` or `bottom`. With it the image block is `maxHeight` high and the image sits at the top, middle or bottom of that box, for PNG and SVG; `align` places it across as before. An image that already fills `maxHeight` is placed as without the option. Without `valign` nothing changes: the block is as high as the image and the bytes are the same as before. The width an `auto` column gives the image is the same with and without it. Any other value is `DOCUMENT_INVALID` with the path of the option. See `docs/document-tree.md`.
