// Runs the real pdf2md.py through the real uv. Opt in with PDF2MD_E2E=1 (first run downloads ~90 MB).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversionError, runConverter } from "../src/converter.ts";
import { detectUvOnThisMachine } from "../src/uv.ts";

const SCRIPT = fileURLToPath(new URL("../pdf2md.py", import.meta.url));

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
  const uvPath = await detectUvOnThisMachine();
  assert.ok(uvPath, "uv not found");
  const dir = await mkdtemp(path.join(tmpdir(), "pdf2md-e2e-"));
  try {
    const pdf = path.join(dir, "My File [x] #1.pdf");
    await writeFile(pdf, makePdf(["Distributed systems overview", "Dynamo is a highly available key-value store."]), "latin1");
    const r = await runConverter({ uvPath, scriptPath: SCRIPT, pdfAbsPath: pdf, ocr: false, extraWith: [], timeoutMs: 900_000 });
    assert.match(r.markdown, /highly available key-value store/);
    assert.equal(r.meta?.page_count, 1);

    const notPdf = path.join(dir, "not-a-pdf.pdf");
    await writeFile(notPdf, "hello");
    await assert.rejects(
      runConverter({ uvPath, scriptPath: SCRIPT, pdfAbsPath: notPdf, ocr: false, extraWith: [], timeoutMs: 900_000 }),
      (e: unknown) => e instanceof ConversionError && e.kind === "unreadable",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
