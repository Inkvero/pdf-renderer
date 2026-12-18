---
'@inkvero/pdf-renderer': minor
---

Keep PNG pictures across renders when `rememberPictures: true` is passed: a later render with the same PNG file takes what was read and compressed from it before instead of decoding and compressing its pixels again. The result is the same bytes, and every limit and error is as without it. At most 8 files and 32,000,000 bytes are kept, the one used longest ago forgotten first; `clearMemory()` empties it. Off by default.
