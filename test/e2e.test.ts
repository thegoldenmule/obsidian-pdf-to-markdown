// Runs the real pdf2md.py through the real uv. Opt in with PDF2MD_E2E=1. Conversions run offline, so uv's cache
// must already hold the dependencies (`npm run test:py` or the plugin's Check setup puts them there).
import assert from "node:assert/strict";
import { access, constants, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversionError, runConverter } from "../src/converter.ts";
import { detectUvOnThisMachine } from "../src/uv.ts";
import { NodeTempFiles } from "./helpers/node-temp.ts";

const SCRIPT = fileURLToPath(new URL("../pdf2md.py", import.meta.url));

/**
 * The uv to test with: where the plugin looks, else the first uv on PATH. The plugin itself doesn't search PATH
 * (users set uv path instead), but CI's setup-uv installs uv into a tool cache folder that is only on PATH.
 */
async function findUv(): Promise<string | null> {
  const detected = await detectUvOnThisMachine();
  if (detected) return detected;
  const name = process.platform === "win32" ? "uv.exe" : "uv";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter((d) => d !== "")) {
    const candidate = path.join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not in this folder
    }
  }
  return null;
}

/** A minimal one-page PDF with the given lines of Helvetica text (ASCII only). */
function makePdf(lines: string[]): string {
  const stream = lines.map((line, i) => `BT /F1 14 Tf 72 ${720 - i * 24} Td (${line}) Tj ET`).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

test("real uv + pdf2md.py", { skip: process.env.PDF2MD_E2E !== "1", timeout: 900_000 }, async () => {
  const uvPath = await findUv();
  assert.ok(uvPath, "uv not found");
  const dir = await mkdtemp(path.join(tmpdir(), "pdf2md-e2e-"));
  try {
    const pdf = path.join(dir, "My File [x] #1.pdf");
    await writeFile(pdf, makePdf(["Distributed systems overview", "Dynamo is a highly available key-value store."]), "latin1");
    const r = await runConverter({ uvPath, scriptPath: SCRIPT, pdfAbsPath: pdf, ocr: false, extraWith: [], timeoutMs: 900_000, temp: new NodeTempFiles(dir) });
    assert.match(r.markdown, /highly available key-value store/);
    assert.equal(r.meta?.page_count, 1);

    const notPdf = path.join(dir, "not-a-pdf.pdf");
    await writeFile(notPdf, "hello");
    await assert.rejects(
      runConverter({ uvPath, scriptPath: SCRIPT, pdfAbsPath: notPdf, ocr: false, extraWith: [], timeoutMs: 900_000, temp: new NodeTempFiles(dir) }),
      (e: unknown) => e instanceof ConversionError && e.kind === "unreadable",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("real uv with an empty cache: not_set_up, nothing downloaded", { skip: process.env.PDF2MD_E2E !== "1", timeout: 120_000 }, async () => {
  const uvPath = await findUv();
  assert.ok(uvPath, "uv not found");
  const dir = await mkdtemp(path.join(tmpdir(), "pdf2md-e2e-empty-"));
  const saved = process.env.UV_CACHE_DIR;
  process.env.UV_CACHE_DIR = path.join(dir, "cache");
  try {
    const pdf = path.join(dir, "doc.pdf");
    await writeFile(pdf, makePdf(["Hello"]), "latin1");
    await assert.rejects(
      runConverter({ uvPath, scriptPath: SCRIPT, pdfAbsPath: pdf, ocr: false, extraWith: [], timeoutMs: 60_000, temp: new NodeTempFiles(dir) }),
      (e: unknown) => e instanceof ConversionError && e.kind === "not_set_up" && /Check setup/.test(e.userMessage),
    );
    // Offline uv may create the cache directory, but must not have downloaded any wheels into it.
    const entries = await readdir(process.env.UV_CACHE_DIR).catch(() => []);
    assert.ok(!entries.some((name) => name.startsWith("archive") || name.startsWith("wheels")), entries.join(", "));
  } finally {
    if (saved === undefined) delete process.env.UV_CACHE_DIR;
    else process.env.UV_CACHE_DIR = saved;
    await rm(dir, { recursive: true, force: true });
  }
});
