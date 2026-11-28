import assert from "node:assert/strict";
import { test } from "node:test";
import { type ResolveLink, chooseEmbedder, linkTargets, linksTo } from "../src/core/embedder.ts";

test("linkTargets: wikilinks and embeds", () => {
  assert.deepEqual(linkTargets("![[x.pdf]]"), ["x.pdf"]);
  assert.deepEqual(linkTargets("![[x.pdf|alias]]"), ["x.pdf"]);
  assert.deepEqual(linkTargets("see [[folder/x.pdf#page=2]] here"), ["folder/x.pdf"]);
  assert.deepEqual(linkTargets("[[Note#^block|text]]"), ["Note"]);
  assert.deepEqual(linkTargets("| [[x.pdf\\|alias]] |"), ["x.pdf"]);
  assert.deepEqual(linkTargets("[[a]] [[b.pdf]] ![[a]]"), ["a", "b.pdf"]);
});

test("linkTargets: Markdown links and embeds", () => {
  assert.deepEqual(linkTargets("![](x%20y.pdf)"), ["x y.pdf"]);
  assert.deepEqual(linkTargets("![](<x y.pdf>)"), ["x y.pdf"]);
  assert.deepEqual(linkTargets("[Paper](Resources/Paper.pdf#page=3)"), ["Resources/Paper.pdf"]);
  assert.deepEqual(linkTargets('[t](x.pdf "Title")'), ["x.pdf"]);
  assert.deepEqual(linkTargets("[t](x%20(1).pdf)"), ["x (1).pdf"]);
  assert.deepEqual(linkTargets("[bad](%E0%A4%A.pdf)"), ["%E0%A4%A.pdf"]);
});

test("linkTargets: ignores URLs, code and empty targets", () => {
  assert.deepEqual(linkTargets("[web](https://example.com/x.pdf) [m](mailto:a@b.c)"), []);
  assert.deepEqual(linkTargets("`![[x.pdf]]`"), []);
  assert.deepEqual(linkTargets("```\n![[x.pdf]]\n```\n![[y.pdf]]"), ["y.pdf"]);
  assert.deepEqual(linkTargets("~~~md\n[[x.pdf]]\n~~~"), []);
  assert.deepEqual(linkTargets("[[#heading]] []()"), []);
  assert.deepEqual(linkTargets("no links"), []);
});

// Resolves by exact path or by file name, like a tiny getFirstLinkpathDest.
const files = ["Resources/x.pdf", "Resources/x y.pdf", "Resources/other.pdf", "Recipes/Bread/Loaf.md"];
const resolve: ResolveLink = (linkpath) => files.find((f) => f === linkpath || f.endsWith(`/${linkpath}`)) ?? null;

test("linksTo resolves each target from the note", () => {
  assert.equal(linksTo({ path: "a.md", text: "![[x.pdf]]" }, "Resources/x.pdf", resolve), true);
  assert.equal(linksTo({ path: "a.md", text: "![](<x y.pdf>)" }, "Resources/x y.pdf", resolve), true);
  assert.equal(linksTo({ path: "a.md", text: "![[other.pdf]]" }, "Resources/x.pdf", resolve), false);
  assert.equal(linksTo({ path: "a.md", text: "![[missing.pdf]]" }, "Resources/x.pdf", resolve), false);
});

test("chooseEmbedder prefers open notes in order, then the newest backlink", () => {
  const pdfPath = "Resources/x.pdf";
  const openNotes = [
    { path: "Active.md", text: "nothing here" },
    { path: "Recipes/Bread/Loaf.md", text: "# Loaf\n![[x.pdf]]" },
    { path: "Other.md", text: "[[Resources/x.pdf]]" },
  ];
  const backlinks = [
    { path: "Old.md", mtime: 1 },
    { path: "New.md", mtime: 5 },
  ];
  assert.equal(chooseEmbedder({ pdfPath, openNotes, backlinks, resolve }), "Recipes/Bread/Loaf.md");
  assert.equal(
    chooseEmbedder({ pdfPath, openNotes: [{ path: "Active.md", text: "![[x.pdf]]" }, ...openNotes], backlinks, resolve }),
    "Active.md",
  );
  assert.equal(chooseEmbedder({ pdfPath, openNotes: [], backlinks, resolve }), "New.md");
  assert.equal(chooseEmbedder({ pdfPath, openNotes: [], backlinks: [{ path: "b.md", mtime: 1 }, { path: "a.md", mtime: 1 }], resolve }), "a.md");
  assert.equal(chooseEmbedder({ pdfPath, openNotes: openNotes.slice(0, 1), backlinks: [], resolve }), null);
});

test("chooseEmbedder skips ignored notes such as the PDF's converted notes", () => {
  const pdfPath = "Resources/x.pdf";
  const ignore = (p: string) => p === "Resources/x.md";
  assert.equal(
    chooseEmbedder({
      pdfPath,
      openNotes: [{ path: "Resources/x.md", text: '---\nsource: "[[Resources/x.pdf]]"\n---\n[[Resources/x.pdf]]' }],
      backlinks: [
        { path: "Resources/x.md", mtime: 9 },
        { path: "Recipes/Bread/Loaf.md", mtime: 1 },
      ],
      resolve,
      ignore,
    }),
    "Recipes/Bread/Loaf.md",
  );
  assert.equal(chooseEmbedder({ pdfPath, openNotes: [], backlinks: [{ path: "Resources/x.md", mtime: 9 }], resolve, ignore }), null);
});
