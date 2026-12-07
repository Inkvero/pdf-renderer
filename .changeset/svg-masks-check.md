---
'@inkvero/pdf-renderer': minor
---

The SVG reader draws masks: `mask="url(#id)"` on shapes, `g` and `use`, by luminance or by alpha (`mask-type`), with the mask region in bounding-box or user units and the content in the user space of the masked element, written as PDF soft masks and valid PDF/A-2a. New bounds: 64 mask elements and 256 mask uses per drawing; mask content counts against the element and segment budgets once per use, a masked element is one of the 256 transparency groups, and each placement of a masked element counts 16 against `maxItems` for the forms it makes in the PDF. A mask inside mask content, content in bounding-box units and a few settings that would move or fade a mask are refused with a reason. See docs/limits.md.

`ASSET_INVALID` details gain an optional `feature`: `'filter'`, `'text'` or `'blend-mode'` for an SVG refused for a filter, live text or a blend mode (type `RefusedFeature`). No other refusal has the key.

New export `checkAsset(data, options)`: checks one PNG or SVG file the way `render` checks an asset, and resolves with its kind and size or rejects with the same `RenderError`. Refusals that depend on where the image is placed and the limits of the whole document are found by `render` only.

Behaviour change: drawings with a `mask` element or a `mask` property other than `none`, refused before, are now drawn. Other drawings accepted before give the same bytes.

Also: `x` and `y` on a `use` now move its `clip-path` (and `mask`) with its content, as SVG 2 defines them; a drawing that clips a `use` with `x` or `y` is drawn differently, now matching browsers. `inherit` is refused for the applied properties that are not inherited (`opacity`, `stop-color`, `stop-opacity`, `overflow`, `clip-path`, `mask`, `mask-type`), which took their initial value instead of the parent's (a child with `opacity="inherit"` was drawn opaque). 0.1.1 accepted `inherit` on these too and drew the initial value, so a drawing that uses it is now refused instead of drawn wrong; `display: inherit`, which draws the same either way, and the inherited properties are unchanged, and elements may be nested at most 128 levels deep once `use` and masks are expanded.
