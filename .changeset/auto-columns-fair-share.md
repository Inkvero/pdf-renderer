---
'@inkvero/pdf-renderer': minor
---

Add `autoShrink` to `table` and `grid`: `'proportional'` (the default, as before) or `'fair'`. When the `auto` columns do not fit, `'fair'` lets the columns that are no wider than an equal share of the room keep their width, and divides what is left equally between the others, so a short value that cannot be broken, such as a date or an account number, is not cut while a long label wraps. Documents that do not set the option are laid out as before. The type `AutoShrink` is exported.
