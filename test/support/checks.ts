// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

/** Name tokens that must never occur in a written PDF. */
const REFUSED = ['/JavaScript', '/JS', '/Launch', '/EmbeddedFile', '/SubmitForm', '/ImportData', '/RichMedia', '/XFA'];

interface Output {
  stdout: string;
  stderr: string;
}

class ToolMissing extends Error {}

/**
 * Runs a tool with an argument array. A tool that is not installed (or a docker without a daemon) is
 * `ToolMissing`; a non-zero exit is an error unless `anyExit` is set.
 */
const run = (file: string, args: string[], anyExit = false): Promise<Output> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !(anyExit && typeof error.code === 'number')) {
        const missing =
          (error as NodeJS.ErrnoException).code === 'ENOENT' ||
          (file === 'docker' && /Cannot connect to the Docker daemon/i.test(stderr));
        if (missing) reject(new ToolMissing(`${file} is not available`));
        else reject(new Error(`${file} ${args.join(' ')} failed: ${error.message}\n${stdout}\n${stderr}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });

/** Runs a check that needs an external tool: skipped with a note locally when the tool is missing, a failure in CI. */
const withTool = async (name: string, check: () => Promise<void>): Promise<void> => {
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
 * veraPDF validates PDF/A-2a, no refused name token occurs, poppler reports it tagged with every font
 * embedded, subset and with a Unicode map (and at least one font when there is text), and pdf-lib loads it and copies its pages.
 * Returns the `pdftotext -layout` text and the page count.
 */
export async function checkPdf(pdf: Uint8Array): Promise<{ text: string; pageCount: number }> {
  const bytes = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString('latin1');
  for (const token of REFUSED) {
    if (bytes.includes(token)) fail(`the refused name token ${token} occurs in the file`);
  }

  const copy = await PDFDocument.create();
  const loaded = await PDFDocument.load(pdf);
  const pages = await copy.copyPages(loaded, loaded.getPageIndices());
  for (const page of pages) copy.addPage(page);
  await copy.save();
  let pageCount = loaded.getPageCount();
  let text = '';

  await withPdfFile(pdf, async (dir, file) => {
    await withTool('veraPDF', async () => {
      const output = await run('docker', [
        'run', '--rm', '--platform', 'linux/amd64', '-v', `${dir}:/data:ro`,
        'verapdf/cli:latest', '--flavour', '2a', '--format', 'text', '/data/document.pdf',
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
      if (rows.length === 0 && text.trim() !== '') fail('pdffonts lists no fonts for a page with text', output);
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
