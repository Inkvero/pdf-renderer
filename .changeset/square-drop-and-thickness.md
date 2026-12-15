---
'@inkvero/pdf-renderer': minor
---

`checkbox` and `choices` take three new optional keys. `drop` sets how far the bottom edge of the square sits below the first baseline of its label (0 to the square's `size`, default 0: on the baseline); the block grows to hold a dropped square. `thickness` sets the stroke width of the square (above 0 and at most 10 points, default 0.5), and `markThickness` the stroke width of the cross of a checked square (same range; it follows `thickness` unless given). Output without these keys, or with them at their defaults, is unchanged. See `docs/document-tree.md`.
