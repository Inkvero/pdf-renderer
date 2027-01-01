// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Reads the document's own values back from a written PDF through readers independent of the writer: the
// document information dictionary through pdf-lib and Poppler's `pdfinfo -custom`, and the XMP packet through
// `pdfinfo -meta`, parsed by Python's expat (`xml.dom.minidom`).

import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString } from 'pdf-lib';
import { run, withPdfFile, withTool } from './checks.ts';

export const PDFX = 'http://ns.adobe.com/pdfx/1.3/';

/** What the XMP packet holds of the document's own values. */
export interface XmpCustom {
  /** Every property in the `pdfx` namespace, by local name, with its text. */
  values: Record<string, string>;
  /** The extension schemas that name the `pdfx` namespace: their prefix and the names of their properties. */
  schemas: { prefix: string; names: string[] }[];
}

/**
 * Parses the XMP packets in the JSON file named by its argument with expat and prints what each holds of the `pdfx`
 * namespace. One Python process for all of them; fails when a packet is not well-formed XML.
 */
const PARSE = String.raw`
import json, sys
from xml.dom import minidom
PDFX = "http://ns.adobe.com/pdfx/1.3/"
SCHEMA = "http://www.aiim.org/pdfa/ns/schema#"
PROPERTY = "http://www.aiim.org/pdfa/ns/property#"
def text(node):
    return "".join(c.data for c in node.childNodes if c.nodeType in (c.TEXT_NODE, c.CDATA_SECTION_NODE))
out = []
for packet in json.load(open(sys.argv[1], encoding="utf-8")):
    dom = minidom.parseString(packet.encode("utf-8"))
    values = {}
    for el in dom.getElementsByTagNameNS(PDFX, "*"):
        if el.localName in values:
            raise SystemExit("property written twice: " + el.localName)
        values[el.localName] = text(el)
    schemas = []
    for uri in dom.getElementsByTagNameNS(SCHEMA, "namespaceURI"):
        if text(uri) != PDFX:
            continue
        schema = uri.parentNode
        prefix = [text(p) for p in schema.getElementsByTagNameNS(SCHEMA, "prefix")]
        names = [text(n) for n in schema.getElementsByTagNameNS(PROPERTY, "name")]
        schemas.append({"prefix": prefix[0] if len(prefix) == 1 else None, "names": names})
    out.append({"values": values, "schemas": schemas})
sys.stdout.write(json.dumps(out))
`;

/** Parses XMP packets with Python's expat, or `null` when Python is missing outside CI. */
export async function parseXmp(packets: readonly string[]): Promise<XmpCustom[] | null> {
  let parsed: XmpCustom[] | null = null;
  await withPdfFile(new TextEncoder().encode(JSON.stringify(packets)), (_dir, file) =>
    withTool('python3', async () => {
      const { stdout } = await run('python3', ['-I', '-c', PARSE, file]);
      parsed = JSON.parse(stdout) as XmpCustom[];
    }),
  );
  return parsed;
}

/** The text of a string object as pdf-lib decodes it (UTF-16 with a byte order mark, else PDFDocEncoding). */
const decoded = (value: unknown): string | undefined =>
  value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined;

/** Every entry of the document information dictionary, as pdf-lib reads it: keys and decoded text. */
export async function infoEntries(pdf: Uint8Array): Promise<Record<string, string | undefined>> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
  const entries: Record<string, string | undefined> = {};
  for (const [key, value] of info.entries()) entries[key.decodeText()] = decoded(doc.context.lookup(value));
  return entries;
}

/** The XMP packet of the catalog's metadata stream, as pdf-lib reads it (the writer does not compress it). */
export async function xmpPacket(pdf: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const stream = doc.context.lookup(doc.catalog.get(PDFName.of('Metadata')));
  if (!(stream instanceof PDFRawStream)) throw new Error('the catalog has no uncompressed metadata stream');
  return new TextDecoder('utf-8', { fatal: true }).decode(stream.getContents());
}

/**
 * `pdfinfo -custom` (the document information dictionary as Poppler reads it) and `pdfinfo -meta` (the XMP packet),
 * both as UTF-8, or `null` when Poppler is missing outside CI. The keys of `-custom` are those of the dictionary;
 * Poppler pads `Key:` with spaces to 17 characters, so a value starting with spaces keeps them.
 */
export async function popplerRead(pdf: Uint8Array): Promise<{ info: Record<string, string>; xmp: string } | null> {
  let result: { info: Record<string, string>; xmp: string } | null = null;
  await withPdfFile(pdf, (_dir, file) =>
    withTool('pdfinfo', async () => {
      const custom = (await run('pdfinfo', ['-enc', 'UTF-8', '-custom', file])).stdout;
      const info: Record<string, string> = {};
      for (const line of custom.split('\n')) {
        const m = /^([A-Za-z][A-Za-z0-9]*):/.exec(line);
        if (!m) continue;
        const key = m[1]!;
        info[key] = line.slice(Math.max(17, key.length + 1));
      }
      const xmp = (await run('pdfinfo', ['-meta', file])).stdout;
      result = { info, xmp };
    }),
  );
  return result;
}
