---
'@inkvero/pdf-renderer': minor
---

Add the render option `maxImageResolution`, in pixels per inch (a whole number from 72 to 1,200): each PNG picture is embedded with no more pixels than its widest drawing needs at that resolution, each pixel the exact area average of the pixels under it, so that a large photo or a signature from a tablet no longer makes the PDF large. One copy serves every drawing of a file, the drawn size does not change, SVG drawings are not affected, and a picture whose reduction would not be smaller is embedded as given. Without the option every PDF is the same bytes as before.
