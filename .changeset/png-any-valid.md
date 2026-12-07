---
'@inkvero/pdf-renderer': minor
---

Every valid PNG within the size limits is now accepted. 16-bit, interlaced and colour-key images, palette transparency below 8 bits or listing only part of a 256-colour palette, and RGB images with a suggested palette, refused until now, are rewritten as plain 8-bit images with the same pixels before they are embedded (16-bit samples reduced by `round(v / 257)`). PNG files accepted before are embedded unchanged, byte for byte.
