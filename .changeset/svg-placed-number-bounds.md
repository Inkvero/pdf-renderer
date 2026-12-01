---
'@inkvero/pdf-renderer': patch
---

An SVG whose transforms would put numbers into the PDF that PDF/A does not allow, once it is scaled to its image block, is now refused with `ASSET_INVALID` instead of producing a file that fails validation.
