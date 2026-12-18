---
"@inkvero/pdf-renderer": patch
---

A render that is given the same font files as an earlier one no longer copies and hashes them again: it compares the bytes with the copies earlier renders made, while they are still held, and takes an equal one. A process that renders document after document in the same fonts saves that work in every render. The output, the limits and the errors are unchanged, also when an array is changed after a render, during one or between renders that run side by side: a render always uses the bytes the array held when it read its options. Up to 64 copies are held for the comparison, weakly, so a copy the font memory forgets can still be freed. See `docs/render.md`.
