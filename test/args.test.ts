import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConverterEnv, buildUvArgs, buildVersionArgs } from "../src/core/args.ts";

const base = {
  scriptPath: "/plugin/pdf2md.py",
  pdfAbsPath: "/vault/My File [x].pdf",
  outPath: "/tmp/t/out.md",
  metaPath: "/tmp/t/meta.json",
};

test("buildUvArgs minimal", () => {
  assert.deepEqual(buildUvArgs({ ...base, ocr: false, extraWith: [] }), [
    "run", "--quiet", "--no-progress", "--script", "/plugin/pdf2md.py",
    "/vault/My File [x].pdf", "-o", "/tmp/t/out.md", "--meta-out", "/tmp/t/meta.json", "--no-frontmatter",
  ]);
});

test("buildUvArgs with OCR, extras and images", () => {
  assert.deepEqual(
    buildUvArgs({
      ...base,
      ocr: true,
      extraWith: ["foo", "bar>=1"],
      imagesDirAbs: "/vault/Resources/Doc-images",
      imageLinkPrefix: "Resources/Doc-images",
    }),
    [
      "run", "--quiet", "--no-progress",
      "--with", "rapidocr_onnxruntime", "--with", "foo", "--with", "bar>=1",
      "--script", "/plugin/pdf2md.py",
      "/vault/My File [x].pdf", "-o", "/tmp/t/out.md", "--meta-out", "/tmp/t/meta.json", "--no-frontmatter",
      "--images-dir", "/vault/Resources/Doc-images", "--image-link-prefix", "Resources/Doc-images",
      "--image-link-style", "wikilink",
    ],
  );
});

test("buildVersionArgs", () => {
  assert.deepEqual(buildVersionArgs({ scriptPath: "/p/pdf2md.py", ocr: true, extraWith: [] }), [
    "run", "--quiet", "--no-progress", "--with", "rapidocr_onnxruntime", "--script", "/p/pdf2md.py", "--version",
  ]);
});

test("buildConverterEnv", () => {
  const env = buildConverterEnv({ PATH: "/usr/bin:/bin", HOME: "/Users/me" }, "/Users/me/.local/bin", ":");
  assert.equal(env.PATH, "/Users/me/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
  assert.equal(env.HOME, "/Users/me");
  assert.equal(env.PYMUPDF_MESSAGE, "fd:2");
  assert.equal(env.PYTHONUTF8, "1");
  assert.equal(env.PYTHONIOENCODING, "utf-8");
  assert.equal(env.NO_COLOR, "1");
  assert.equal(buildConverterEnv({}, "/x", ":").PATH, "/x:/opt/homebrew/bin:/usr/local/bin");
});
