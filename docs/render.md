# render and its options

```ts
render(document: DocumentNode, options: RenderOptions): Promise<RenderResult>
```

`document` is the document tree described in [document-tree.md](document-tree.md). `render` checks it at run time whatever its type says, exactly as `validateDocument` does, so JavaScript callers are checked too. In TypeScript, a tree parsed from JSON has no type yet: pass it through `validateDocument` first, which checks it and returns it as a `DocumentNode`:

```ts
const document = validateDocument(JSON.parse(await readFile('statement.json', 'utf8')));
const result = await render(document, { fonts });
```

`options` is a plain object with the fields below (type `RenderOptions`); any other key, symbol and non-enumerable keys included, is refused with `DOCUMENT_INVALID` and the path `options.<key>` (a symbol is named as `Symbol(description)`), so a misspelt option cannot be ignored silently. Every problem in the options is reported with a path that starts with `options.`, for example `options.fonts[0].data`, `options.assets.logo.data`, `options.limits.maxPages`, `options.timeoutMs` or `options.signal`.

## Options

| Field | Type | Description |
| --- | --- | --- |
| `fonts` | `FontInput[]`, required | The font faces the text uses, each `{ family, weight, style, data }`: `family` a name of your choice, used as `font` in styles; `weight` `400`, `600` or `700`; `style` `'normal'` or `'italic'`; `data` the bytes of a static TrueType or OpenType file as a `Uint8Array` (a Node `Buffer` works). At most 64. Variable fonts and font collections are refused, and so is the same family, weight and style twice. |
| `assets` | object, optional | The images that `image` blocks name, each `name: { type, data }`: `type` `'png'` or `'svg'`, `data` the file's bytes as a `Uint8Array`. At most 256. Every asset passed is checked, used or not. Which files are accepted: [limits.md](limits.md#png). |
| `limits` | `Partial<Limits>`, optional | Changes to the default limits, for example `{ maxPages: 20 }`. See [limits.md](limits.md#limits). |
| `timeoutMs` | number, optional | A time limit in milliseconds, a finite number greater than 0. Past it, the render rejects with `TIMEOUT`. It measures wall time: renders running at the same time share one thread, so each one's time limit also counts the turns the others take (see [limits.md](limits.md#time-limit-and-abort)). |
| `signal` | `AbortSignal`, optional | Aborting it stops the render with `ABORTED`; an already aborted signal stops it before any work. |

The options, the fonts and the assets are read once, at the start of a render, and the bytes are copied; changing them afterwards has no effect on the render.

Loading a PNG and an SVG and using them in `image` blocks:

```ts
const assets = { stamp: { type: 'png' as const, data: await readFile('stamp.png') }, logo: { type: 'svg' as const, data: await readFile('logo.svg') } };
const content = [image({ asset: 'logo', maxWidth: mm(30), maxHeight: mm(15), decorative: true }), image({ asset: 'stamp', maxWidth: mm(25), maxHeight: mm(25), alt: 'Stamp of the office' })];
const result = await render({ ...document, content }, { fonts, assets });
```

## Result

The type of the result is `RenderResult`.

| Field | Type | Description |
| --- | --- | --- |
| `pdf` | `Uint8Array` | The PDF file. |
| `sha256` | string | The SHA-256 of `pdf`, lower-case hex. |
| `pageCount` | number | The number of pages. |
| `renderer` | string | The name, version and conformance level of the renderer, for example `inkvero-pdf-renderer 0.1.0 a-2a`; also written into the file as its producer. |
| `templateVersion` | string, optional | `meta.templateVersion` of the document, when it has one. |

When something is wrong, `render` rejects with a `RenderError` instead, and never with another kind of error: anything else thrown inside a render is a defect and is reported as `RenderError` with the code `INTERNAL`. The codes and their `details` are listed in [limits.md](limits.md#errors).

## checkAsset

```ts
checkAsset(data: Uint8Array, options?: { maxImagePixels?: number; timeoutMs?: number; signal?: AbortSignal }): Promise<{ kind: 'png' | 'svg'; width: number; height: number }>
```

Checks one PNG or SVG file the way `render` checks an asset, without a document: for example when a logo is uploaded, to tell at once whether it can be printed. A file that starts with the PNG signature is read as PNG, anything else as SVG. It runs the same reader as `render`, with the same bounds and checkpoints.

It resolves with the kind and the size: in pixels for a PNG, in the drawing's own units for an SVG (its view box, or else its `width` and `height`), which give the aspect ratio of the image block.

It rejects only with a `RenderError`, the one `render` gives for the same bytes and options:

| Code | When | `details` |
| --- | --- | --- |
| `ASSET_INVALID` | The file is outside the accepted PNG or SVG subset, or over `maxImagePixels`. | `asset` (always `'asset'`), `reason`, and `feature` for an SVG refused for a filter, live text or a blend mode. The reasons are listed in [limits.md](limits.md#png). |
| `TIMEOUT`, `ABORTED` | Past `timeoutMs`, or the signal was aborted; the messages say `the check took longer than ... ms` and `the check was aborted`. | as for `render` |
| `DOCUMENT_INVALID` | `options` is not a plain object, has another key, or a value outside its range; `data` is not a `Uint8Array`. | `path`: `options`, `options.<key>` or `data` |
| `LIMIT_EXCEEDED` | The file alone is past a limit `render` applies to the whole input with its defaults: more than 8,000,000 bytes (`maxInputBytes`), or, with `maxImagePixels` raised, a PNG over `maxDocumentImagePixels`. | `limit` and `value` |
| `INTERNAL` | A defect, as for `render`. | `cause` |

| Option | Type | Description |
| --- | --- | --- |
| `maxImagePixels` | number, optional | As the limit of the same name of `render`: a whole number of at least 0, 4,194,304 by default. |
| `timeoutMs` | number, optional | As for `render`. |
| `signal` | `AbortSignal`, optional | As for `render`. |

What it does not find, because it depends on the document: a drawing too large or too small for the image block that places it, and the limits of the whole document, such as `maxPathSegments`, `maxGradients`, `maxItems` and `maxPages`. [limits.md](limits.md#checking-an-asset-before-a-render) lists them. A file `checkAsset` accepts may still be refused by every render at the default limits when it alone has more than 250,000 path segments or needs more than `maxItems`.

```ts
try {
  const { kind, width, height } = await checkAsset(upload, { timeoutMs: 2_000 });
} catch (error) {
  if (error instanceof RenderError && error.code === 'ASSET_INVALID') {
    // error.details.reason says why; error.details.feature is 'filter', 'text' or 'blend-mode' for those three causes.
  }
}
```

## Other exports

- `checkAsset(data, options)` checks a PNG or SVG file as `render` checks an asset (see above).
- `validateDocument(tree)` checks a document tree the way `render` does before layout, and returns it or throws `RenderError('DOCUMENT_INVALID', ...)` with the `path` of the first problem.
- `version` is the version of the package, for example `'0.1.0'`.
- `A4` and `mm(n)` are the A4 page size in points and a conversion from millimetres to points.
- The builders (`heading`, `paragraph`, `table`, ...) and the types of the document tree are described in [document-tree.md](document-tree.md).

The exported types are `RenderOptions`, `RenderResult`, `Limits`, `FontInput`, `RenderErrorCode`, `RefusedFeature` (the values of `details.feature`) and, for the document tree, `DocumentNode`, `Block`, `Inline`, `PageSetup`, `Band`, `ParagraphStyle`, `TextStyle`, `Column` and `Size`.
