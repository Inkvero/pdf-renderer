---
"@inkvero/pdf-renderer": minor
---

New render option `rememberText`: with `rememberText: true`, a render keeps the texts it shapes, and a later render in the same process that sets the same text in the same font file with the same features uses them instead of shaping it again, which makes runs of similar documents (letters from one sender, say) faster. The result is the same bytes as without it. Like the faster font tables, it needs fontkit exactly as published: with another version or a bundled or minified copy, renders keep no texts. It is off by default, because it keeps the text of the documents in memory: at most 4,000,000 bytes, the least recently used forgotten first, and a render with more text than that keeps and looks up texts only until it has kept half of it without finding one.

New function `clearMemory()`: empties what renders keep across renders in the process, the parsed fonts included; `clearMemory({ fonts: false })` keeps the fonts and empties the rest, for example between the documents of two clients.

New function `fontLookups()`: tells whether `render` lays text out with the faster font tables, `{ fast: true }`, or why not: `{ fast: false, reason: 'version' }` when the installed fontkit's code is not that of the version this package depends on (another version, or a copy rewritten by a bundler or a minifier), `'shape'` when its code is that version's but its functions are not where that version has them. Renders say nothing of it, so an application that counts on the speed can assert `fontLookups().fast` in its own tests. It does not tell how a given font file is laid out: one past the bounds of the tables is laid out as before.
