import assert from "node:assert/strict";
import { test } from "node:test";
import {
  expandHome,
  isExcluded,
  isInFolder,
  joinVaultPath,
  normalizeFolder,
  parentFolder,
  pathSet,
  resolveResourcesFolder,
  sanitizeFilename,
  splitList,
  splitName,
  uniquePath,
} from "../src/core/paths.ts";

test("normalizeFolder", () => {
  assert.equal(normalizeFolder("/"), "");
  assert.equal(normalizeFolder(""), "");
  assert.equal(normalizeFolder("./"), "");
  assert.equal(normalizeFolder("/Resources/"), "Resources");
  assert.equal(normalizeFolder("a//b\\c/ "), "a/b/c");
  assert.equal(normalizeFolder(" Docs / PDFs "), "Docs/PDFs");
  assert.equal(normalizeFolder("Lie\u0300ge"), "Li\u00e8ge");
});

test("resolveResourcesFolder", () => {
  assert.equal(resolveResourcesFolder(""), "Resources");
  assert.equal(resolveResourcesFolder("  "), "Resources");
  assert.equal(resolveResourcesFolder("/"), "");
  assert.equal(resolveResourcesFolder("Files/PDF/"), "Files/PDF");
});

test("joinVaultPath and parentFolder", () => {
  assert.equal(joinVaultPath("", "a.md"), "a.md");
  assert.equal(joinVaultPath("x/y", "a.md"), "x/y/a.md");
  assert.equal(parentFolder("a.md"), "");
  assert.equal(parentFolder("x/y/a.md"), "x/y");
});

test("splitName", () => {
  assert.deepEqual(splitName("a.b.PDF"), { base: "a.b", ext: "PDF" });
  assert.deepEqual(splitName("noext"), { base: "noext", ext: "" });
  assert.deepEqual(splitName(".hidden"), { base: ".hidden", ext: "" });
});

test("uniquePath returns the name itself when free", () => {
  assert.equal(uniquePath("Resources", "Doc", "pdf", () => false), "Resources/Doc.pdf");
  assert.equal(uniquePath("", "Doc", "md", () => false), "Doc.md");
  assert.equal(uniquePath(normalizeFolder("/"), "Doc", "md", () => false), "Doc.md");
});

test("uniquePath numbers collisions, case- and normalisation-insensitively", () => {
  const exists = pathSet(["Resources/beerbread.PDF", "Resources/BeerBread 1.pdf", "Resources/Lie\u0300ge.pdf"]);
  assert.equal(uniquePath("Resources", "BeerBread", "pdf", exists), "Resources/BeerBread 2.pdf");
  assert.equal(uniquePath("Resources", "Li\u00e8ge", "pdf", exists), "Resources/Li\u00e8ge 1.pdf");
  assert.equal(uniquePath("Resources", "BeerBread", "md", exists), "Resources/BeerBread.md");
});

test("uniquePath for folders (ext '')", () => {
  const exists = pathSet(["Resources/Doc-images"]);
  assert.equal(uniquePath("Resources", "Doc-images", "", exists), "Resources/Doc-images 1");
});

test("sanitizeFilename", () => {
  assert.equal(
    sanitizeFilename("Quarterly Report - Final [Draft v2]"),
    "Quarterly Report - Final (Draft v2)",
  );
  assert.equal(sanitizeFilename("a#b^c|d\\e:f"), "a-b-c-d-e-f");
  assert.equal(sanitizeFilename("  lots   of\tspace  "), "lots of space");
  assert.equal(sanitizeFilename("Authentic Belgian Liège Waffles"), "Authentic Belgian Liège Waffles");
  assert.equal(sanitizeFilename("   "), "Untitled");
  assert.equal(sanitizeFilename(""), "Untitled");
});

test("isInFolder respects segment boundaries and recursion", () => {
  assert.ok(isInFolder("Resources/a.pdf", "Resources"));
  assert.ok(isInFolder("Resources/sub/a.pdf", "Resources"));
  assert.ok(isInFolder("resources/a.pdf", "Resources"));
  assert.ok(!isInFolder("Resources2/a.pdf", "Resources"));
  assert.ok(!isInFolder("ResourcesX.pdf", "Resources"));
  assert.ok(!isInFolder("x/Resources/a.pdf", "Resources"));
  assert.ok(isInFolder("anything/a.pdf", ""));
  assert.ok(isInFolder("anything/a.pdf", "/"));
  assert.ok(isInFolder("A/B/c.pdf", "/A/B/"));
});

test("isExcluded", () => {
  const excluded = "Archive\n\n  Inbox/Scans/ \r\n/";
  assert.ok(isExcluded("Archive/x.pdf", excluded));
  assert.ok(isExcluded("Inbox/Scans/y.pdf", excluded));
  assert.ok(!isExcluded("Inbox/y.pdf", excluded));
  assert.ok(!isExcluded("ArchiveOld/x.pdf", excluded));
  assert.ok(!isExcluded("x.pdf", ""));
});

test("expandHome", () => {
  assert.equal(expandHome("~", "/Users/me"), "/Users/me");
  assert.equal(expandHome("~/.local/bin/uv", "/Users/me"), "/Users/me/.local/bin/uv");
  assert.equal(expandHome("/usr/bin/uv", "/Users/me"), "/usr/bin/uv");
  assert.equal(expandHome("~other/uv", "/Users/me"), "~other/uv");
});

test("splitList", () => {
  assert.deepEqual(splitList(" pdf, reading ,, "), ["pdf", "reading"]);
  assert.deepEqual(splitList(""), []);
});
