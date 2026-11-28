import assert from "node:assert/strict";
import { test } from "node:test";
import { EXIT, interpretExit, lastPdf2mdError } from "../src/core/result.ts";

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
    assert.match(r!.userMessage, message);
  }
});

test("no_text with OCR enabled does not suggest enabling OCR", () => {
  const r = run(5, "pdf2md: error: no text", { ocrEnabled: true });
  assert.equal(r?.kind, "no_text");
  assert.doesNotMatch(r!.userMessage, /enable OCR/);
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
