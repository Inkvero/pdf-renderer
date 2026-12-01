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

## Other exports

- `validateDocument(tree)` checks a document tree the way `render` does before layout, and returns it or throws `RenderError('DOCUMENT_INVALID', ...)` with the `path` of the first problem.
- `version` is the version of the package, for example `'0.1.0'`.
- `A4` and `mm(n)` are the A4 page size in points and a conversion from millimetres to points.
- The builders (`heading`, `paragraph`, `table`, ...) and the types of the document tree are described in [document-tree.md](document-tree.md).

The exported types are `RenderOptions`, `RenderResult`, `Limits`, `FontInput`, `RenderErrorCode` and, for the document tree, `DocumentNode`, `Block`, `Inline`, `PageSetup`, `Band`, `ParagraphStyle`, `TextStyle`, `Column` and `Size`.
