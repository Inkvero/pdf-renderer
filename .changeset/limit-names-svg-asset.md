---
'@inkvero/pdf-renderer': minor
---

When `render` rejects with `LIMIT_EXCEEDED` for `maxItems`, `maxPathSegments`, `maxGradients` or `maxGradientStops` while the drawing of an SVG asset is being counted, `details` now also hold `asset`, the key of that asset in `options.assets`: for example `{ limit: 'maxItems', value: 30000, asset: 'logo' }`. This covers a drawing where an image block places it, in headers, footers, repeated table header rows and blocks placed on every page, and as it is written into the PDF. It names the drawing that was being counted when the limit was passed, not the asset that used the most, so a caller that wants to know whether the document fits without it renders it again without that asset. When anything else passes the limit (text, tables, lines, QR codes, PNG images, tag elements), `details` stay `{ limit, value }`, with no `asset` key. Which error is thrown, when, and its message do not change. See [Limits](docs/limits.md#limits).
