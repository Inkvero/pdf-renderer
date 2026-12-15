---
'@inkvero/pdf-renderer': minor
---

A line may now break at a space directly before a middle dot (U+00B7), so text joined with ` · ` wraps before the dot, as it did under Unicode 17 and as other common engines do; lines without such a pair, and lines that do not wrap there, are laid out exactly as before.
