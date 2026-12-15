---
"@inkvero/pdf-renderer": minor
---

A character drawn from a fallback font no longer moves its line. A line takes its ascent, descent and cap height from the face its text's style names, at the run's size, so a fallback glyph does not change the line or the lines after it; a glyph taller than that face may reach into the space above, and a line of only such characters is as tall as a line in that face even when the fallback font is smaller. Documents that hold such characters, Hebrew or Arabic taken from a fallback font included, change their layout; documents without them keep their bytes. A larger run in the text face, or a run whose style names another font, still counts for its line as before. A document mainly in Hebrew or Arabic should name a face for that script as its text face.
