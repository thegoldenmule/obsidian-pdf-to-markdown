#!/usr/bin/env node
// Stands in for `uv run … --script pdf2md.py …` in converter tests.
// FAKE_UV_MODE: ok (default) | nometa | nooutput | exit3 | exit4 | exit5 | crash | uvfail | notsetup | sleep | version
// FAKE_UV_RECORD: if set, argv/cwd/selected env are written there as JSON.
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const mode = process.env.FAKE_UV_MODE ?? "ok";
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

if (process.env.FAKE_UV_RECORD) {
  const { PATH, PYMUPDF_MESSAGE, PYTHONUTF8, PYTHONIOENCODING, NO_COLOR, UV_OFFLINE, UV_PYTHON_DOWNLOADS } = process.env;
  writeFileSync(
    process.env.FAKE_UV_RECORD,
    JSON.stringify({
      args,
      cwd: process.cwd(),
      env: { PATH, PYMUPDF_MESSAGE, PYTHONUTF8, PYTHONIOENCODING, NO_COLOR, UV_OFFLINE, UV_PYTHON_DOWNLOADS },
    }),
  );
}

const fail = (code, message) => {
  process.stderr.write(`pdf2md: converting\npdf2md: error: ${message}\n`);
  process.exit(code);
};

switch (mode) {
  case "exit3":
    fail(3, "not a PDF");
    break;
  case "exit4":
    fail(4, "password required");
    break;
  case "exit5":
    fail(5, "no extractable text; try --with rapidocr_onnxruntime");
    break;
  case "crash":
    process.stderr.write("Traceback (most recent call last):\nValueError\n");
    fail(1, "unexpected error: ValueError");
    break;
  case "uvfail":
    process.stderr.write("error: Failed to download `pymupdf`\n  Caused by: network unreachable\n");
    process.exit(2);
    break;
  case "notsetup":
    // What real uv prints for `uv run --offline` with an empty cache (test/fixtures/uv-offline/empty-cache.stderr).
    process.stderr.write(readFileSync(new URL("./uv-offline/empty-cache.stderr", import.meta.url), "utf8"));
    process.exit(1);
    break;
  case "sleep":
    setTimeout(() => process.exit(0), 30_000);
    break;
  default: {
    if (args.includes("--version")) {
      process.stdout.write("pdf2md 0.1.0 (pymupdf 2.2.0)\n");
      process.exit(0);
    }
    const out = opt("-o");
    const meta = opt("--meta-out");
    process.stderr.write("pdf2md: warning: pages with no text layer: 2\n");
    if (mode !== "nooutput") writeFileSync(out, "# Fake\n\nConverted text.\n");
    if (mode !== "nometa" && mode !== "nooutput") {
      writeFileSync(meta, JSON.stringify({ schema: 1, ok: true, page_count: 3, warnings: ["pages with no text layer: 2"] }));
    }
    process.exit(0);
  }
}
