---
'@inkvero/pdf-renderer': patch
---

The PDF is now compressed by a deflate the library pins (pako 3.0.3, a new dependency), never by the zlib of the Node.js build that runs the render, so the same input gives the same bytes on every Node.js build: the official builds, the Node.js packages of Alpine Linux and Fedora (which link the system's zlib or zlib-ng and wrote other bytes before), and a later Node.js release that changes its bundled zlib. No output changes: the pinned deflate gives exactly the bytes the zlib of the official builds gave, so every document has the bytes it had with 0.5.0 on an official build. The limit "bytes depend on the runtime's zlib" is gone from the README and `docs/limits.md`; the bytes now depend on the pinned deflate, whose version changes only on purpose.

A time limit or an abort now also stops the embedding of a large image: its pixels are compressed in pieces of 64 KB with a check after each, so a render past its time limit stops within a piece (measured 1 to 47 ms after the limit for a 2048 by 2048 RGBA image of two colours) instead of finishing up to a few seconds late. The bytes are those of compressing in one go.
