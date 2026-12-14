---
'@inkvero/pdf-renderer': patch
---

Drawn text is no longer shaped a second time when the PDF is written: the writer now draws the glyphs the layout shaped when it measured the text. On text-heavy documents this removes about a third of the shaping work; a generated form of 112 pages hands about 216,000 fewer characters to the shaper. The output is the same bytes as before. The glyphs are kept for the time of the render only, at most 262,144 of them (about 20 MB); text past that bound, and the text of paragraphs with right-to-left text, is shaped when it is drawn, as before.
