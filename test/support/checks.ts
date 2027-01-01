// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream } from 'pdf-lib';

/** PDF names that must never occur in a written PDF. */
const REFUSED = new Set(['JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'SubmitForm', 'ImportData', 'RichMedia', 'XFA']);

/**
 * The veraPDF image, pinned by digest. The CI workflows pull the same reference from this file, so it is
 * set in one place.
 */
const VERAPDF_IMAGE = readFileSync(new URL('./verapdf-image.txt', import.meta.url), 'utf8').trim();

/**
 * Every name in the objects of the file, keys and values, as a PDF reader parses them: dictionaries,
 * arrays and the dictionaries of streams. The bodies of streams are not looked at: compressed data is
 * binary and holds any byte sequence by chance, the bytes of a refused name too, without being a name.
 */
const namesOf = (pdf: PDFDocument): Set<string> => {
  const names = new Set<string>();
  const visit = (value: unknown): void => {
    if (value instanceof PDFName) names.add(value.decodeText());
    else if (value instanceof PDFArray) for (const item of value.asArray()) visit(item);
    else if (value instanceof PDFDict) {
      for (const [key, item] of value.entries()) {
        names.add(key.decodeText());
        visit(item);
      }
    } else if (value instanceof PDFStream) visit(value.dict);
  };
  for (const [, object] of pdf.context.enumerateIndirectObjects()) visit(object);
  return names;
};

/** The refused names among the parsed objects of a PDF, in the order of `REFUSED`. */
export const refusedNames = async (pdf: Uint8Array): Promise<string[]> => {
  const names = namesOf(await PDFDocument.load(pdf));
  return [...REFUSED].filter((name) => names.has(name));
};

interface Output {
  stdout: string;
  stderr: string;
}

class ToolMissing extends Error {}

/** True when a Docker daemon answers: the server version is asked for, which needs the daemon. */
const dockerDaemonAnswers = (): Promise<boolean> =>
  new Promise((resolve) => {
    execFile('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', timeout: 15_000 }, (error, stdout) => {
      resolve(!error && stdout.trim() !== '');
    });
  });

/**
 * Runs a tool with an argument array. A tool that is not installed, or docker when no daemon answers, is
 * `ToolMissing`; a non-zero exit is an error unless `anyExit` is set. Whether a daemon answers is decided by
 * asking it after a failed docker call, not by the wording of the error, which differs between Docker versions
 * and is never looked at when `anyExit` lets a numeric exit code through.
 */
export const run = (file: string, args: string[], anyExit = false): Promise<Output> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      void (async () => {
        if (!error) {
          resolve({ stdout, stderr });
          return;
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new ToolMissing(`${file} is not available`));
          return;
        }
        if (file === 'docker' && !(await dockerDaemonAnswers())) {
          reject(new ToolMissing('docker is not available (no Docker daemon answers)'));
          return;
        }
        if (anyExit && typeof error.code === 'number') resolve({ stdout, stderr });
        else reject(new Error(`${file} ${args.join(' ')} failed: ${error.message}\n${stdout}\n${stderr}`));
      })();
    });
  });

/** Runs a check that needs an external tool: skipped with a note locally when the tool is missing, a failure in CI. */
export const withTool = async (name: string, check: () => Promise<void>): Promise<void> => {
  try {
    await check();
  } catch (error) {
    if (!(error instanceof ToolMissing)) throw error;
    if (process.env.CI) throw new Error(`${name} is required in CI: ${error.message}`);
    console.warn(`checkPdf: skipping the ${name} check (${error.message})`);
  }
};

/**
 * Writes the PDF to a fresh temporary directory, runs `fn` on it and removes the directory again.
 * The directory and file are readable by every user: the veraPDF container runs as its own unprivileged
 * user, and on Linux it could not read a directory that `mkdtemp` creates with mode 0700.
 */
export const withPdfFile = async <T>(pdf: Uint8Array, fn: (dir: string, file: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'inkvero-pdf-'));
  try {
    await chmod(dir, 0o755);
    const file = join(dir, 'document.pdf');
    await writeFile(file, pdf, { mode: 0o644 });
    await chmod(file, 0o644);
    return await fn(dir, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** Throws with both output streams of the tool, so a failure explains itself. */
const fail = (what: string, { stdout, stderr }: Output = { stdout: '', stderr: '' }): never => {
  throw new Error(`checkPdf: ${what}\n--- stdout\n${stdout}\n--- stderr\n${stderr}`);
};

/**
 * Checks a written PDF with independent tools and throws with the tool output when a check fails:
 * veraPDF validates PDF/A-2a, no refused name occurs among the parsed objects, poppler reports it tagged
 * with every font embedded, subset and with a Unicode map (and at least one font when there is text), and
 * pdf-lib loads it and copies its pages. Returns the `pdftotext -layout` text, or `null` when pdftotext is
 * missing outside CI, and the page count.
 */
export async function checkPdf(pdf: Uint8Array): Promise<{ text: string | null; pageCount: number }> {
  for (const name of await refusedNames(pdf)) fail(`the refused name /${name} occurs in the file`);
  const copy = await PDFDocument.create();
  const loaded = await PDFDocument.load(pdf);
  const pages = await copy.copyPages(loaded, loaded.getPageIndices());
  for (const page of pages) copy.addPage(page);
  await copy.save();
  let pageCount = loaded.getPageCount();
  let text: string | null = null;

  await withPdfFile(pdf, async (dir, file) => {
    await withTool('veraPDF', async () => {
      const output = await run('docker', [
        'run', '--rm', '--platform', 'linux/amd64', '-v', `${dir}:/data:ro`,
        VERAPDF_IMAGE, '--flavour', '2a', '--format', 'text', '/data/document.pdf',
      ], true);
      if (!output.stdout.split('\n').some((line) => line.startsWith('PASS'))) fail('veraPDF does not report PASS', output);
    });

    await withTool('pdfinfo', async () => {
      const output = await run('pdfinfo', [file]);
      const { stdout } = output;
      if (!/^Tagged:\s+yes$/m.test(stdout)) fail('pdfinfo does not report Tagged: yes', output);
      const pagesLine = /^Pages:\s+(\d+)$/m.exec(stdout);
      if (!pagesLine) fail('pdfinfo reports no page count', output);
      pageCount = Number(pagesLine![1]);
    });

    await withTool('pdftotext', async () => {
      text = (await run('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'])).stdout;
    });

    await withTool('pdffonts', async () => {
      const output = await run('pdffonts', [file]);
      const { stdout } = output;
      const rows = stdout.split('\n').slice(2).filter((line) => line.trim() !== '');
      if (rows.length === 0 && (text ?? '').trim() !== '') fail('pdffonts lists no fonts for a page with text', output);
      for (const row of rows) {
        // name type encoding emb sub uni object ID; the type may contain spaces, so read from the right.
        const cols = row.trim().split(/\s+/);
        const [emb, sub, uni] = cols.slice(-5, -2);
        if (emb !== 'yes' || sub !== 'yes' || uni !== 'yes' || !/^[A-Z]{6}\+/.test(cols[0]!)) {
          fail('a font is not embedded, subset and with a Unicode map', output);
        }
      }
    });
  });

  return { text, pageCount };
}

/** The files `checkPdfA` has seen veraPDF pass in this test file, so a test can state that the check ran. */
let veraPdfPassed = 0;
export const veraPdfPassCount = (): number => veraPdfPassed;

/**
 * Validates several PDFs against PDF/A-2a in one veraPDF call, with the pinned image as `checkPdf` calls it, and
 * throws with the tool output unless each file is reported PASS. Skipped with a note locally when Docker is missing,
 * a failure in CI. Returns whether veraPDF ran.
 */
export async function checkPdfA(pdfs: readonly Uint8Array[]): Promise<boolean> {
  let ran = false;
  const dir = await mkdtemp(join(tmpdir(), 'inkvero-pdfa-'));
  try {
    await chmod(dir, 0o755);
    const names = pdfs.map((_, i) => `file-${String(i).padStart(4, '0')}.pdf`);
    for (const [i, pdf] of pdfs.entries()) {
      await writeFile(join(dir, names[i]!), pdf, { mode: 0o644 });
      await chmod(join(dir, names[i]!), 0o644);
    }
    await withTool('veraPDF', async () => {
      const output = await run('docker', [
        'run', '--rm', '--platform', 'linux/amd64', '-v', `${dir}:/data:ro`,
        VERAPDF_IMAGE, '--flavour', '2a', '--format', 'text', ...names.map((name) => `/data/${name}`),
      ], true);
      const passed = new Set(output.stdout.split('\n').filter((line) => line.startsWith('PASS ')).map((line) => line.split(' ')[1]));
      const missing = names.filter((name) => !passed.has(`/data/${name}`));
      if (missing.length > 0) fail(`veraPDF does not report PASS for ${missing.join(', ')}`, output);
      veraPdfPassed += names.length;
      ran = true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return ran;
}

/**
 * The output of a tool that may be missing. In CI a missing tool has already failed the test; elsewhere the
 * rest of the test is skipped, by name, so that its assertions never pass without having run.
 */
export function need<T>(value: T | null, skip: (note: string) => never, tool: string): T {
  if (value === null) skip(`${tool} is not installed`);
  return value;
}

export interface WordBox {
  text: string;
  page: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

/** Word boxes from `pdftotext -bbox`, origin top left, or `null` when poppler is missing outside CI. */
export async function wordBoxes(pdf: Uint8Array): Promise<WordBox[] | null> {
  let boxes: WordBox[] | null = null;
  await withPdfFile(pdf, (_dir, file) =>
    withTool('pdftotext -bbox', async () => {
      const { stdout } = await run('pdftotext', ['-bbox', '-enc', 'UTF-8', file, '-']);
      boxes = [];
      let page = 0;
      for (const line of stdout.split('\n')) {
        if (line.includes('<page ')) page += 1;
        const m = /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*)<\/word>/.exec(line);
        if (m) {
          boxes.push({ page, xMin: +m[1]!, yMin: +m[2]!, xMax: +m[3]!, yMax: +m[4]!, text: unescape(m[5]!) });
        }
      }
    }),
  );
  return boxes;
}

/** One page (the first by default) rasterised by `pdftoppm` at `dpi` as PNG bytes, or `null` when poppler is missing outside CI. */
export async function rasterize(pdf: Uint8Array, dpi: number, page = 1): Promise<Uint8Array | null> {
  let png: Uint8Array | null = null;
  await withPdfFile(pdf, (dir, file) =>
    withTool('pdftoppm', async () => {
      await run('pdftoppm', ['-r', String(dpi), '-png', '-singlefile', '-f', String(page), '-l', String(page), file, join(dir, 'page')]);
      png = new Uint8Array(await readFile(join(dir, 'page.png')));
    }),
  );
  return png;
}

const unescape = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
