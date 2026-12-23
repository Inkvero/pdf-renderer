---
'@inkvero/pdf-renderer': patch
---

Render faster with CFF fonts and with fonts laid out by Apple layout tables (`morx`). A render keeps the outline of each glyph it draws until it ends, so that an outline asked for again is not made again; the kept outlines count against the memory the fonts of the render may take, up to 16,777,216 bytes. A render whose outlines pass that, or that would otherwise be refused for memory, lets them go and makes each outline again when it is asked for, so no document is refused for the outlines it keeps. The PDF is the same bytes.
