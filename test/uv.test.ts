import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkSetup, detectUv, resolveUv, uvCandidates } from "../src/uv.ts";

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

test("detectUv returns the first existing candidate", async () => {
  const present = new Set(["/Users/me/.cargo/bin/uv", "/Users/me/.local/bin/uv"]);
  const found = await detectUv({ home: "/Users/me", platform: "darwin", exists: async (p) => present.has(p) });
  assert.equal(found, "/Users/me/.local/bin/uv");
});

test("detectUv falls back to the login shell", async () => {
  const deps = {
    home: "/Users/me",
    platform: "darwin",
    exists: async (p: string) => p === "/nix/store/x/bin/uv",
    execShell: async () => "some motd\n/nix/store/x/bin/uv\n",
  };
  assert.equal(await detectUv(deps), "/nix/store/x/bin/uv");
  assert.equal(await detectUv({ ...deps, execShell: async () => "uv: not found" }), null);
  assert.equal(await detectUv({ ...deps, execShell: async () => Promise.reject(new Error("timeout")) }), null);
});

test("resolveUv prefers the setting, then detection", async () => {
  assert.equal(await resolveUv(" /custom/uv ", async () => "/detected/uv"), "/custom/uv");
  assert.equal(await resolveUv("", async () => "/detected/uv"), "/detected/uv");
  await assert.rejects(resolveUv("", async () => null), /uv not found/);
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
