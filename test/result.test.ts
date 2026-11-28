import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { EXIT, interpretExit, lastPdf2mdError, missingDependency } from "../src/core/result.ts";

const run = (code: number | null, stderr = "", extra: Partial<Parameters<typeof interpretExit>[0]> = {}) =>
  interpretExit({ code, signal: null, timedOut: false, stderr, timeoutSeconds: 600, ...extra });

test("lastPdf2mdError picks the last error line", () => {
  assert.equal(lastPdf2mdError("pdf2md: converting\npdf2md: error: first\nnoise\npdf2md: error: second  \n"), "second");
  assert.equal(lastPdf2mdError("pdf2md: warning: x\n"), null);
  assert.equal(lastPdf2mdError(""), null);
});

test("exit 0 is success", () => {
  assert.equal(run(EXIT.OK, "pdf2md: warning: pages with no text layer: 3"), null);
});

test("script exit codes map to kinds", () => {
  const cases: [number, string, RegExp][] = [
    [1, "internal", /converter crashed: boom/],
    [2, "usage", /internal: bad arguments \(boom\)/],
    [3, "unreadable", /could not read PDF: boom/],
    [4, "encrypted", /password-protected/],
    [5, "no_text", /enable OCR in settings/],
    [9, "internal", /exit 9/],
  ];
  for (const [code, kind, message] of cases) {
    const r = run(code, "Traceback...\npdf2md: error: boom\n");
    assert.equal(r?.kind, kind, `code ${code}`);
    assert.equal(r?.code, code);
    assert.match(r.userMessage, message);
  }
});

test("no_text with OCR enabled does not suggest enabling OCR", () => {
  const r = run(5, "pdf2md: error: no text", { ocrEnabled: true });
  assert.equal(r?.kind, "no_text");
  assert.doesNotMatch(r.userMessage, /enable OCR/);
});

test("non-zero exit without an error line is a uv failure", () => {
  const r = run(2, "error: Failed to resolve script requirement\n  Caused by: network down\n");
  assert.equal(r?.kind, "uv");
  assert.equal(r?.userMessage, "uv failed to run the converter: Caused by: network down");
  assert.equal(run(1, "")?.userMessage, "uv failed to run the converter: exit code 1");
});

test("timeout, signals and abort", () => {
  assert.deepEqual(run(null, "", { timedOut: true, signal: "SIGTERM", timeoutSeconds: 600 }), {
    kind: "timeout",
    code: null,
    userMessage: "timed out after 600 s",
  });
  assert.equal(run(null, "", { signal: "SIGKILL" })?.userMessage, "converter was killed (SIGKILL)");
  assert.equal(run(null, "", { aborted: true, signal: "SIGTERM" })?.kind, "aborted");
});

// Real stderr from uv 0.12.9 (0.11.18 prints the same), captured by running the plugin's offline argv (buildUvArgs, and
// buildConverterEnv(…, true)) against throwaway UV_CACHE_DIRs:
//   empty-cache: fresh install, Check setup never run.
//   ocr-not-cached / extra-not-cached: set up without OCR, then Enable OCR on / `requests>=2` in Extra packages.
//   no-python: no Python 3.11+ uv may use (UV_PYTHON_PREFERENCE=only-managed, empty UV_PYTHON_INSTALL_DIR).
//   no-python-offline-flag-only: the same with `--offline` alone, which already blocks Python downloads.
const captured = (name: string) => readFileSync(new URL(`./fixtures/uv-offline/${name}.stderr`, import.meta.url), "utf8");

test("missingDependency recognises uv's offline failures", () => {
  assert.equal(missingDependency(captured("empty-cache")), "script");
  assert.equal(missingDependency(captured("ocr-not-cached")), "with");
  assert.equal(missingDependency(captured("extra-not-cached")), "with");
  assert.equal(missingDependency(captured("no-python")), "python");
  assert.equal(missingDependency(captured("no-python-offline-flag-only")), "python");
  // Also captured from uv 0.11.18: a cache with registry metadata but no wheels.
  assert.equal(
    missingDependency(
      "  × No solution found when resolving script dependencies:\n" +
        "  ╰─▶ Because only pymupdf<=2.2 is available and pymupdf==2.2 needs to be\n" +
        "      downloaded from a registry, we can conclude that pymupdf>=2.2 cannot\n      be used.\n" +
        "      And because you require pymupdf>=2.2, we can conclude that your\n      requirements are unsatisfiable.\n\n" +
        "hint: Packages were unavailable because the network was disabled. When the network is disabled, registry packages may only be read from the cache.",
    ),
    "script",
  );
  assert.equal(missingDependency("error: Failed to resolve script requirement\n  Caused by: network down\n"), null);
  assert.equal(missingDependency(""), null);
});

test("offline failures map to not_set_up with a pointer to Check setup", () => {
  const cases: [string, number, boolean, string][] = [
    ["empty-cache", 1, false, "Dependencies aren't installed yet. Open Settings → PDF to Markdown → Check setup."],
    ["ocr-not-cached", 1, true, "OCR packages aren't installed yet. Open Settings → PDF to Markdown → Check setup."],
    ["extra-not-cached", 1, false, "Extra packages aren't installed yet. Open Settings → PDF to Markdown → Check setup."],
    ["extra-not-cached", 1, true, "OCR or extra packages aren't installed yet. Open Settings → PDF to Markdown → Check setup."],
    ["no-python", 2, false, "uv has no Python 3.11 or later to run the converter yet. Open Settings → PDF to Markdown → Check setup."],
  ];
  for (const [name, code, ocrEnabled, message] of cases) {
    const r = run(code, captured(name), { ocrEnabled });
    assert.equal(r?.kind, "not_set_up", name);
    assert.equal(r?.code, code);
    assert.equal(r?.userMessage, message, name);
  }
});

test("a pdf2md error line wins over offline-looking text", () => {
  assert.equal(run(3, `${captured("empty-cache")}\npdf2md: error: not a PDF\n`)?.kind, "unreadable");
});
