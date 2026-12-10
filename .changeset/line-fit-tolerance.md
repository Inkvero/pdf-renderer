---
'@inkvero/pdf-renderer': patch
---

Text is no longer broken by rounding where it fits its width exactly: a checkbox label or a boxed text in an `auto` column of a grid or table, a text beside a checkbox in a nested grid, or a block given exactly the width of its text. A line now fits when it is no wider than the room plus a millionth of a point, the slack the layout already used elsewhere.
