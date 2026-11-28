import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConverterEnv, buildUvArgs, buildVersionArgs } from "../src/core/args.ts";

const base = {
  scriptPath: "/plugin/pdf2md.py",
  pdfAbsPath: "/vault/My File [x].pdf",
  outPath: "/tmp/t/out.md",
  metaPath: "/tmp/t/meta.json",
};

test("buildUvArgs minimal (always offline)", () => {
  assert.deepEqual(buildUvArgs({ ...base, ocr: false, extraWith: [] }), [
    "run", "--quiet", "--no-progress", "--offline", "--no-python-downloads", "--script", "/plugin/pdf2md.py",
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
      "run", "--quiet", "--no-progress", "--offline", "--no-python-downloads",
      "--with", "rapidocr_onnxruntime", "--with", "foo", "--with", "bar>=1",
      "--script", "/plugin/pdf2md.py",
      "/vault/My File [x].pdf", "-o", "/tmp/t/out.md", "--meta-out", "/tmp/t/meta.json", "--no-frontmatter",
      "--images-dir", "/vault/Resources/Doc-images", "--image-link-prefix", "Resources/Doc-images",
      "--image-link-style", "wikilink",
    ],
  );
});

test("buildVersionArgs (Check setup) is online and uses the same --with packages as a conversion", () => {
  const o = { scriptPath: "/p/pdf2md.py", ocr: true, extraWith: ["foo"] };
  const setup = buildVersionArgs(o);
  assert.deepEqual(setup, [
    "run", "--quiet", "--no-progress", "--with", "rapidocr_onnxruntime", "--with", "foo", "--script", "/p/pdf2md.py", "--version",
  ]);
  assert.ok(!setup.includes("--offline") && !setup.includes("--no-python-downloads"));
  const convert = buildUvArgs({ ...base, ...o });
  const withs = (a: string[]) => a.flatMap((x, i) => (a[i - 1] === "--with" ? [x] : []));
  assert.deepEqual(withs(setup), withs(convert));
});

test("buildConverterEnv", () => {
  const env = buildConverterEnv({ PATH: "/usr/bin:/bin", HOME: "/Users/me" }, "/Users/me/.local/bin", ":", true);
  assert.equal(env.PATH, "/Users/me/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
  assert.equal(env.HOME, "/Users/me");
  assert.equal(env.PYMUPDF_MESSAGE, "fd:2");
  assert.equal(env.PYTHONUTF8, "1");
  assert.equal(env.PYTHONIOENCODING, "utf-8");
  assert.equal(env.NO_COLOR, "1");
  assert.equal(env.UV_OFFLINE, "1");
  assert.equal(env.UV_PYTHON_DOWNLOADS, "never");
  assert.equal(buildConverterEnv({}, "/x", ":", true).PATH, "/x:/opt/homebrew/bin:/usr/local/bin");
});

test("buildConverterEnv for Check setup leaves network access alone", () => {
  const env = buildConverterEnv({ PATH: "/bin" }, "/x", ":", false);
  assert.equal(env.UV_OFFLINE, undefined);
  assert.equal(env.UV_PYTHON_DOWNLOADS, undefined);
  assert.equal(env.PYMUPDF_MESSAGE, "fd:2");
});
