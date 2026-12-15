---
'@inkvero/pdf-renderer': minor
---

A line may now break at a space directly before a middle dot (U+00B7), so text joined with ` · ` wraps before the dot, as it does in other common engines. A paragraph without a space directly before a middle dot is laid out exactly as before. In a paragraph with one, lines may break before the dot, and the text on each side of the pair is hyphenated as a piece of its own, so a long word before or after the dot may now be hyphenated where it was cut or left whole before.
