import assert from "node:assert/strict";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversionError, runConverter } from "../src/converter.ts";
import { NodeTempFiles } from "./helpers/node-temp.ts";

const FAKE_UV = fileURLToPath(new URL("./fixtures/fake-uv.mjs", import.meta.url));
let scratch: string;
let record: string;

before(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "pdf2md-test-"));
  record = path.join(scratch, "record.json");
});
after(async () => {
  await rm(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  delete process.env.FAKE_UV_MODE;
  process.env.FAKE_UV_RECORD = record;
});

/** What the fake uv writes to FAKE_UV_RECORD. */
interface Recorded {
  args: string[];
  cwd: string;
  env: { PATH: string } & Record<string, string | undefined>;
}

async function readRecord(): Promise<Recorded> {
  return JSON.parse(await readFile(record, "utf8")) as Recorded;
}

/** The temp dir the converter used, from the argv the fake uv recorded. */
async function recordedTempDir(): Promise<string> {
  const { args } = await readRecord();
  return path.dirname(args[args.indexOf("-o") + 1] ?? "");
}

async function assertGone(dir: string): Promise<void> {
  await assert.rejects(access(dir), { code: "ENOENT" });
}

const options = (extra: Partial<Parameters<typeof runConverter>[0]> = {}) => ({
  uvPath: FAKE_UV,
  scriptPath: "/plugin/pdf2md.py",
  pdfAbsPath: "/vault/My File [x] #1.pdf",
  ocr: false,
  extraWith: [],
  timeoutMs: 10_000,
  temp: new NodeTempFiles(scratch),
  ...extra,
});

test("success: reads markdown and meta, passes the contract argv and env, cleans up", async () => {
  const temp = new NodeTempFiles(scratch);
  const r = await runConverter(options({ temp,  ocr: true, imagesDirAbs: "/vault/Resources/X-images", imageLinkPrefix: "Resources/X-images" }));
  assert.equal(r.markdown, "# Fake\n\nConverted text.\n");
  assert.equal(r.meta?.page_count, 3);
  assert.match(r.stderr, /warning: pages with no text layer/);

  const rec = await readRecord();
  const tmp = await recordedTempDir();
  assert.deepEqual(rec.args, [
    "run", "--quiet", "--no-progress", "--offline", "--no-python-downloads", "--with", "rapidocr_onnxruntime", "--script", "/plugin/pdf2md.py",
    "/vault/My File [x] #1.pdf", "-o", path.join(tmp, "out.md"), "--meta-out", path.join(tmp, "meta.json"),
    "--no-frontmatter", "--images-dir", "/vault/Resources/X-images", "--image-link-prefix", "Resources/X-images",
    "--image-link-style", "wikilink",
  ]);
  assert.deepEqual(temp.created, [tmp]);
  // uv runs in the system temp folder, as Check setup does, not in the per-run folder.
  assert.equal(await realpath(rec.cwd), await realpath(tmpdir()));
  assert.equal(rec.env.PATH.split(path.delimiter)[0], path.dirname(FAKE_UV));
  assert.equal(rec.env.PYMUPDF_MESSAGE, "fd:2");
  assert.equal(rec.env.NO_COLOR, "1");
  assert.equal(rec.env.UV_OFFLINE, "1");
  assert.equal(rec.env.UV_PYTHON_DOWNLOADS, "never");
  await assertGone(tmp);
});

test("missing meta is tolerated", async () => {
  process.env.FAKE_UV_MODE = "nometa";
  const r = await runConverter(options());
  assert.equal(r.meta, null);
  assert.equal(r.markdown, "# Fake\n\nConverted text.\n");
});

for (const [mode, kind, code] of [
  ["exit3", "unreadable", 3],
  ["exit4", "encrypted", 4],
  ["exit5", "no_text", 5],
  ["crash", "internal", 1],
  ["uvfail", "uv", 2],
  ["notsetup", "not_set_up", 1],
  ["nooutput", "output", 0],
] as const) {
  test(`${mode} → ConversionError(${kind})`, async () => {
    process.env.FAKE_UV_MODE = mode;
    await assert.rejects(runConverter(options()), (e: unknown) => {
      assert.ok(e instanceof ConversionError);
      assert.equal(e.kind, kind);
      assert.equal(e.code, code);
      return true;
    });
    await assertGone(await recordedTempDir());
  });
}

test("timeout kills the process", async () => {
  process.env.FAKE_UV_MODE = "sleep";
  await assert.rejects(runConverter(options({ timeoutMs: 1000 })), (e: unknown) => {
    assert.ok(e instanceof ConversionError);
    assert.equal(e.kind, "timeout");
    assert.equal(e.userMessage, "timed out after 1 s");
    return true;
  });
});

test("abort signal cancels the conversion", async () => {
  process.env.FAKE_UV_MODE = "sleep";
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  await assert.rejects(runConverter(options({ signal: controller.signal })), (e: unknown) => {
    assert.ok(e instanceof ConversionError);
    assert.equal(e.kind, "aborted");
    return true;
  });
});

test("missing uv binary is a spawn error", async () => {
  await assert.rejects(runConverter(options({ uvPath: path.join(scratch, "no-such-uv") })), (e: unknown) => {
    assert.ok(e instanceof ConversionError);
    assert.equal(e.kind, "spawn");
    assert.match(e.userMessage, /ENOENT/);
    return true;
  });
});
