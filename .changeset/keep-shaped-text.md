---
"@inkvero/pdf-renderer": minor
---

New render option `rememberText`: with `rememberText: true`, a render keeps the texts it shapes, and a later render in the same process that sets the same text in the same font file with the same features uses them instead of shaping it again, which makes runs of similar documents (letters from one sender, say) faster. The result is the same bytes as without it. It is off by default, because it keeps the text of the documents in memory: at most 4,000,000 bytes, the least recently used forgotten first.

New function `clearMemory()`: empties what renders keep across renders in the process, the parsed fonts included; `clearMemory({ fonts: false })` keeps the fonts and empties the rest, for example between the documents of two clients.
