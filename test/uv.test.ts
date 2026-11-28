import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkSetup, detectUv, resolveUv, runsAsUv, UV_NOT_FOUND, uvCandidates } from "../src/uv.ts";

const FAKE_UV = fileURLToPath(new URL("./fixtures/fake-uv.mjs", import.meta.url));

test("uvCandidates order on macOS/Linux", () => {
  assert.deepEqual(uvCandidates("/Users/me", "darwin"), [
    "/opt/homebrew/bin/uv",
    "/Users/me/.local/bin/uv",
    "/usr/local/bin/uv",
    "/Users/me/.cargo/bin/uv",
    "/usr/bin/uv",
  ]);
});

test("uvCandidates on Windows use USERPROFILE", () => {
  assert.deepEqual(uvCandidates("C:\\Users\\home", "win32", { USERPROFILE: "C:\\Users\\me" }), [
    "C:\\Users\\me\\.local\\bin\\uv.exe",
    "C:\\Users\\me\\.cargo\\bin\\uv.exe",
  ]);
});

test("detectUv returns the first candidate that runs, trying them in order", async () => {
  const working = new Set(["/Users/me/.cargo/bin/uv", "/Users/me/.local/bin/uv"]);
  const tried: string[] = [];
  const found = await detectUv({
    home: "/Users/me",
    platform: "darwin",
    works: async (p) => {
      tried.push(p);
      return working.has(p);
    },
  });
  assert.equal(found, "/Users/me/.local/bin/uv");
  assert.deepEqual(tried, ["/opt/homebrew/bin/uv", "/Users/me/.local/bin/uv"]);
});

test("detectUv returns null when no candidate runs (no shell or PATH fallback)", async () => {
  assert.equal(await detectUv({ home: "/Users/me", platform: "darwin", works: async () => false }), null);
});

test("runsAsUv: true when --version exits 0, false for a missing or failing binary", async () => {
  const saved = process.env.FAKE_UV_MODE;
  delete process.env.FAKE_UV_RECORD;
  try {
    delete process.env.FAKE_UV_MODE;
    assert.equal(await runsAsUv(FAKE_UV), true);
    process.env.FAKE_UV_MODE = "uvfail";
    assert.equal(await runsAsUv(FAKE_UV), false);
    assert.equal(await runsAsUv(path.join(tmpdir(), "no-such-dir", "uv")), false);
  } finally {
    if (saved === undefined) delete process.env.FAKE_UV_MODE;
    else process.env.FAKE_UV_MODE = saved;
  }
});

test("runsAsUv gives up on a candidate that hangs", async () => {
  process.env.FAKE_UV_MODE = "sleep";
  try {
    const started = Date.now();
    assert.equal(await runsAsUv(FAKE_UV), false);
    assert.ok(Date.now() - started < 10_000);
  } finally {
    delete process.env.FAKE_UV_MODE;
  }
});

test("resolveUv prefers the setting, then detection", async () => {
  assert.equal(await resolveUv(" /custom/uv ", async () => "/detected/uv"), "/custom/uv");
  assert.equal(await resolveUv("", async () => "/detected/uv"), "/detected/uv");
  await assert.rejects(resolveUv("", async () => null), { message: UV_NOT_FOUND });
  assert.match(UV_NOT_FOUND, /^uv not found.*Settings → PDF to Markdown → uv path/);
  assert.match(await resolveUv("~/bin/uv", async () => null), /^\/.+\/bin\/uv$/);
});

test("checkSetup runs uv online with the conversion's --with packages", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pdf2md-setup-test-"));
  const record = path.join(dir, "record.json");
  process.env.FAKE_UV_RECORD = record;
  delete process.env.FAKE_UV_MODE;
  try {
    const version = await checkSetup({ uvPath: FAKE_UV, scriptPath: "/p/pdf2md.py", ocr: true, extraWith: ["foo"], timeoutMs: 10_000 });
    assert.equal(version, "pdf2md 0.1.0 (pymupdf 2.2.0)");
    const rec = JSON.parse(await readFile(record, "utf8")) as { args: string[]; env: Record<string, string | undefined> };
    assert.deepEqual(rec.args, [
      "run", "--quiet", "--no-progress", "--with", "rapidocr_onnxruntime", "--with", "foo", "--script", "/p/pdf2md.py", "--version",
    ]);
    assert.equal(rec.env.UV_OFFLINE, undefined);
    assert.equal(rec.env.UV_PYTHON_DOWNLOADS, undefined);
  } finally {
    delete process.env.FAKE_UV_RECORD;
    await rm(dir, { recursive: true, force: true });
  }
});
