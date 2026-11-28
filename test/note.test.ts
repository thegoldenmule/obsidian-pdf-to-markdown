import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFrontmatter, buildNoteContent, formatDate, yamlQuote } from "../src/core/note.ts";

test("yamlQuote escapes backslashes, quotes and newlines", () => {
  assert.equal(yamlQuote('a "b" \\c'), '"a \\"b\\" \\\\c"');
  assert.equal(yamlQuote("x\ny"), '"x\\ny"');
});

test("formatDate uses local date parts", () => {
  assert.equal(formatDate(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(formatDate(new Date(2026, 10, 28)), "2026-11-28");
});

test("buildFrontmatter with pages and tags", () => {
  assert.equal(
    buildFrontmatter({ pdfPath: "Resources/Doc.pdf", pages: 16, date: "2026-11-28", tags: ["pdf", "#reading", " "] }),
    '---\nsource: "[[Resources/Doc.pdf]]"\npages: 16\nconverted: 2026-11-28\ntags:\n  - pdf\n  - reading\n---\n',
  );
});

test("buildFrontmatter omits unknown pages and empty tags", () => {
  assert.equal(
    buildFrontmatter({ pdfPath: 'Res/My "x".pdf', pages: null, date: "2026-11-28", tags: [] }),
    '---\nsource: "[[Res/My \\"x\\".pdf]]"\nconverted: 2026-11-28\n---\n',
  );
  assert.equal(
    buildFrontmatter({ pdfPath: "a.pdf", date: "2026-11-28", tags: ["needs: quote"] }),
    '---\nsource: "[[a.pdf]]"\nconverted: 2026-11-28\ntags:\n  - "needs: quote"\n---\n',
  );
});

test("buildNoteContent", () => {
  const frontmatter = '---\nsource: "[[Resources/Doc.pdf]]"\nconverted: 2026-11-28\n---\n';
  assert.equal(
    buildNoteContent({ frontmatter, bodyLink: "[[Doc.pdf]]", body: "\n\n# Heading\n\nText.\n\n\n" }),
    '---\nsource: "[[Resources/Doc.pdf]]"\nconverted: 2026-11-28\n---\n\nSource: [[Doc.pdf]]\n\n# Heading\n\nText.\n',
  );
  assert.equal(
    buildNoteContent({ frontmatter, bodyLink: "[[Doc.pdf]]", body: "  \n" }),
    '---\nsource: "[[Resources/Doc.pdf]]"\nconverted: 2026-11-28\n---\n\nSource: [[Doc.pdf]]\n',
  );
});
