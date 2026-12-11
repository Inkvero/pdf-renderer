---
'@inkvero/pdf-renderer': minor
---

Fonts are parsed once per process and kept for later renders, found again by the SHA-256 and length of their bytes, so a one-page form renders in about a third of the time when its fonts were used before. Results never change: every document gives the same bytes as before, and only the time and memory of a render do. At most 64 font files and 16,000,000 bytes of them are kept, with the tables parsed from them, the least recently used forgotten first. The new render option `rememberFonts: false` turns this off for a render.
