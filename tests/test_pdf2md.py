from __future__ import annotations

import base64
import datetime as dt
import json
import os
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

import pytest

import pdf2md
from conftest import ODD_NAME, SCRIPT

PNG_1PX = base64.b64encode(
    bytes.fromhex(
        "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
        "1f15c4890000000d49444154789c6360f8cfc0f01f0005000201e2b1a4a6"
        "0000000049454e44ae426082"
    )
).decode()

META_KEYS = {
    "schema",
    "ok",
    "pdf2md_version",
    "pymupdf_version",
    "input",
    "page_count",
    "pages_converted",
    "title",
    "author",
    "chars",
    "ocr_used",
    "images",
    "warnings",
    "error",
}


def stderr_lines(proc) -> list[str]:
    return [ln for ln in proc.stderr.decode("utf-8", "replace").splitlines() if ln.strip()]


def assert_error_last(proc, code: int, contains: str | None = None) -> str:
    assert proc.returncode == code, proc.stderr.decode("utf-8", "replace")
    lines = stderr_lines(proc)
    assert lines, "expected an error line on stderr"
    last = lines[-1]
    assert last.startswith("pdf2md: error: "), last
    assert sum(1 for ln in lines if ln.startswith("pdf2md: error:")) == 1
    if contains:
        assert contains in last
    return last


# ---------------------------------------------------------------------------
# parse_page_spec
# ---------------------------------------------------------------------------


class TestParsePageSpec:
    def test_mixed(self):
        assert pdf2md.parse_page_spec("1-3,5,8-", 10) == [0, 1, 2, 4, 7, 8, 9]

    def test_single(self):
        assert pdf2md.parse_page_spec("2", 3) == [1]

    def test_open_start(self):
        assert pdf2md.parse_page_spec("-2", 5) == [0, 1]

    def test_overlap_dedup_and_sort(self):
        assert pdf2md.parse_page_spec("3,1-2,2-3", 3) == [0, 1, 2]

    def test_whitespace(self):
        assert pdf2md.parse_page_spec(" 1 - 2 , 3 ", 3) == [0, 1, 2]

    def test_full_range(self):
        assert pdf2md.parse_page_spec("1-", 4) == [0, 1, 2, 3]

    @pytest.mark.parametrize(
        "spec",
        ["", "  ", "0", "a", "3-1", "1,,2", "1-2-3", "-", "1.5", "4", "2-4", "0-2", "x-2"],
    )
    def test_invalid(self, spec):
        with pytest.raises(ValueError):
            pdf2md.parse_page_spec(spec, 3)


# ---------------------------------------------------------------------------
# slugify
# ---------------------------------------------------------------------------


class TestSlugify:
    def test_odd_name(self):
        assert pdf2md.slugify(Path(ODD_NAME).stem) == "My-File-x-1-Li-ge"

    def test_nfd_equals_nfc(self):
        stem = "Liège Waffles"
        assert pdf2md.slugify(unicodedata.normalize("NFD", stem)) == pdf2md.slugify(stem)

    def test_keeps_safe_chars(self):
        assert pdf2md.slugify("a.b_c-D9") == "a.b_c-D9"

    def test_collapses_and_trims(self):
        assert pdf2md.slugify("  --hello   world--  ") == "hello-world"

    def test_length_limit(self):
        s = pdf2md.slugify("x" * 100)
        assert len(s) <= 60 and s == "x" * 60

    def test_length_limit_no_trailing_dash(self):
        s = pdf2md.slugify("a" * 59 + " b")
        assert len(s) <= 60 and not s.endswith("-")

    @pytest.mark.parametrize("stem", ["", "★★★", "   ", "---"])
    def test_fallback(self, stem):
        assert pdf2md.slugify(stem) == "image"


# ---------------------------------------------------------------------------
# is_effectively_empty
# ---------------------------------------------------------------------------


class TestIsEffectivelyEmpty:
    @pytest.mark.parametrize(
        "md",
        [
            "",
            "   \n\n\t  ",
            "<!-- Start of picture text -->\n<!-- End of picture text -->\n",
            "![](data:image/png;base64,AAAA)\n\n![](foo.png)",
            "![[Resources/foo-001.png]]\n" * 5,
            "<br><br/><br />",
            "short text here",  # 15 chars
            "x" * 19,
        ],
    )
    def test_empty(self, md):
        assert pdf2md.is_effectively_empty(md)

    @pytest.mark.parametrize(
        "md",
        [
            "x" * 20,
            "# A heading with some real text",
            "<!-- c -->Real words survive the comment strip.",
        ],
    )
    def test_not_empty(self, md):
        assert not pdf2md.is_effectively_empty(md)

    def test_whitespace_not_counted(self):
        assert pdf2md.is_effectively_empty("a b c d e f g h i j")  # 10 non-ws chars


# ---------------------------------------------------------------------------
# clean_markdown
# ---------------------------------------------------------------------------


class TestCleanMarkdown:
    def test_trailing_whitespace(self):
        assert pdf2md.clean_markdown("a  \nb\t\n") == "a\nb\n"

    def test_collapse_blank_lines(self):
        assert pdf2md.clean_markdown("A.\n\n\n\n\n\nB.") == "A.\n\n\nB.\n"

    def test_two_blank_lines_kept(self):
        assert pdf2md.clean_markdown("A.\n\n\nB.") == "A.\n\n\nB.\n"

    def test_bold_heading(self):
        assert pdf2md.clean_markdown("## **Results**\n") == "## Results\n"

    def test_bold_heading_trailing_space(self):
        assert pdf2md.clean_markdown("# **Title**   \n") == "# Title\n"

    def test_italic_heading(self):
        assert pdf2md.clean_markdown("### _4.8.1 Ring Membership_\n") == "### 4.8.1 Ring Membership\n"

    def test_partial_bold_heading_untouched(self):
        assert pdf2md.clean_markdown("## **A** and B\n") == "## **A** and B\n"

    def test_empty_heading_dropped(self):
        assert pdf2md.clean_markdown("# ****\n\nText.\n") == "Text.\n"

    def test_single_trailing_newline(self):
        assert pdf2md.clean_markdown("\n\nHello.\n\n\n\n") == "Hello.\n"

    def test_empty(self):
        assert pdf2md.clean_markdown("") == ""
        assert pdf2md.clean_markdown("\n \n") == ""

    def test_crlf(self):
        assert pdf2md.clean_markdown("a\r\nb\r\n") == "a\nb\n"

    def test_merge_wrapped_numbered_heading(self):
        md = "## 6.3 Divergent Versions: When and\n\n## How Many?\n\nBody."
        assert pdf2md.clean_markdown(md) == "## 6.3 Divergent Versions: When and How Many?\n\nBody.\n"

    def test_no_merge_of_consecutive_sections(self):
        md = "## 3. RELATED WORK\n\n## 3.1 Peer to Peer Systems\n"
        assert pdf2md.clean_markdown(md) == md

    def test_no_merge_different_levels(self):
        md = "# 1 Intro\n\n## Background\n"
        assert pdf2md.clean_markdown(md) == md

    def test_join_paragraph_broken_by_column(self):
        md = "A put() call may\n\nreturn to its caller early.\n"
        assert pdf2md.clean_markdown(md) == "A put() call may return to its caller early.\n"

    def test_no_join_after_sentence_end(self):
        md = "First sentence.\n\nsecond paragraph starts lowercase.\n"
        assert pdf2md.clean_markdown(md) == md

    def test_no_join_when_next_is_capitalised(self):
        md = "ends mid sentence\n\nThe next paragraph.\n"
        assert pdf2md.clean_markdown(md) == md

    def test_no_join_lists_or_code(self):
        md = "- item one\n\nlowercase after list\n\n```\ncode line\n\nmore code\n```\n"
        assert pdf2md.clean_markdown(md) == md

    def test_picture_text_end_marker(self):
        md = "<!-- Start of picture text -->\nA<br>B<br><!-- End of picture text -->\n"
        assert pdf2md.clean_markdown(md) == (
            "<!-- Start of picture text -->\nA<br>B\n<!-- End of picture text -->\n"
        )


# ---------------------------------------------------------------------------
# running headers / footers
# ---------------------------------------------------------------------------


class TestRunningLines:
    def test_remove_running_lines(self):
        running = {pdf2md._norm_running(s) for s in ["Page Title", "1 of 3", "6/6/24, 8:38 AM"]}
        md = "Page Title\n\n# Page Title\n\nBody text.\n\n2 of 3\n\n**6/6/24, 8:38 AM**\n\n| 1 of 3 |\n"
        out = pdf2md.remove_running_lines(md, running)
        assert out == "\n# Page Title\n\nBody text.\n\n\n\n| 1 of 3 |\n"

    def test_joined_fragments(self):
        running = {pdf2md._norm_running(s) for s in ["Title", "https://x.y/z", "1 of 3"]}
        md = "Title https://x.y/z\nTitle and more\n2 of 3 Title\n"
        assert pdf2md.remove_running_lines(md, running) == "Title and more\n"

    def test_noop_without_running(self):
        assert pdf2md.remove_running_lines("a\nb", set()) == "a\nb"

    def test_find_running_lines(self, pdfs):
        doc = pdf2md._open_document(pdfs["running"], None)
        try:
            found = pdf2md.find_running_lines(doc, range(doc.page_count))
        finally:
            doc.close()
        assert pdf2md._norm_running("Some Web Page Title") in found
        assert pdf2md._norm_running("3 of 3") in found
        assert not any("part" in k for k in found)

    def test_single_page_never_running(self, pdfs):
        doc = pdf2md._open_document(pdfs["running"], None)
        try:
            assert pdf2md.find_running_lines(doc, [0]) == set()
        finally:
            doc.close()


# ---------------------------------------------------------------------------
# extract_embedded_images
# ---------------------------------------------------------------------------


class TestExtractEmbeddedImages:
    def md(self):
        return (
            "Intro\n\n"
            f"![](data:image/png;base64,{PNG_1PX})\n\n"
            "Middle\n\n"
            f"![](data:image/jpeg;base64,{PNG_1PX[:20]}\n{PNG_1PX[20:]})\n"
            f"![](data:image/jpg;base64,{PNG_1PX})\n"
        )

    def test_markdown_style(self, tmp_path):
        d = tmp_path / "img dir"
        out, paths = pdf2md.extract_embedded_images(self.md(), d, "My Notes/img dir", "markdown", "doc", "png")
        assert [p.name for p in paths] == ["doc-001.png", "doc-002.jpg", "doc-003.jpg"]
        assert all(p.parent == d and p.exists() for p in paths)
        assert paths[0].read_bytes() == base64.b64decode(PNG_1PX)
        assert "![](My%20Notes/img%20dir/doc-001.png)" in out
        assert "![](My%20Notes/img%20dir/doc-002.jpg)" in out
        assert "data:image" not in out
        assert out.startswith("Intro\n\n")

    def test_wikilink_style(self, tmp_path):
        d = tmp_path / "imgs"
        out, paths = pdf2md.extract_embedded_images(self.md(), d, "Resources/x [y]-images", "wikilink", "s", "png")
        assert "![[Resources/x [y]-images/s-001.png]]" in out
        assert len(paths) == 3

    @pytest.mark.parametrize("prefix", ["", ".", "./"])
    def test_empty_prefix(self, tmp_path, prefix):
        out, _ = pdf2md.extract_embedded_images(
            f"![](data:image/png;base64,{PNG_1PX})", tmp_path / "i", prefix, "markdown", "s", "png"
        )
        assert out == "![](s-001.png)"

    def test_dir_created_lazily(self, tmp_path):
        d = tmp_path / "never"
        out, paths = pdf2md.extract_embedded_images("no images here", d, "x", "markdown", "s", "png")
        assert out == "no images here" and paths == []
        assert not d.exists()

    def test_other_images_untouched(self, tmp_path):
        md = "![](data:image/gif;base64,R0lGOD==)\n![](http://example.com/a.png)"
        out, paths = pdf2md.extract_embedded_images(md, tmp_path / "i", "x", "markdown", "s", "png")
        assert out == md and paths == []


# ---------------------------------------------------------------------------
# build_frontmatter / misc
# ---------------------------------------------------------------------------


class TestFrontmatter:
    def test_exact(self):
        fm = pdf2md.build_frontmatter("doc", "doc.pdf", 16, "2026-01-02")
        assert fm == '---\ntitle: "doc"\nsource: "doc.pdf"\npages: 16\nconverted: 2026-01-02\n---\n\n'

    def test_escaping(self):
        fm = pdf2md.build_frontmatter('a "q" \\ b', 'a "q" \\ b.pdf', 1, dt.date(2026, 3, 4))
        assert 'title: "a \\"q\\" \\\\ b"\n' in fm
        assert 'source: "a \\"q\\" \\\\ b.pdf"\n' in fm
        assert "converted: 2026-03-04\n" in fm


def test_ocr_available_is_bool():
    assert isinstance(pdf2md.ocr_available(), bool)


def test_quiet_stdout_redirects_fd_and_python(capfd):
    with pdf2md.quiet_stdout():
        print("python-print")
        os.write(1, b"fd-write\n")
    print("after")
    cap = capfd.readouterr()
    assert "python-print" in cap.err and "fd-write" in cap.err
    assert "python-print" not in cap.out and "fd-write" not in cap.out
    assert cap.out == "after\n"


# ---------------------------------------------------------------------------
# convert() in-process
# ---------------------------------------------------------------------------


class TestConvert:
    def test_text(self, pdfs):
        res = pdf2md.convert(pdfs["text"])
        assert res.page_count == 3 and res.pages_converted == 3
        assert res.title == "Fixture Title" and res.author == "Fixture Author"
        assert res.ocr_used is False and res.warnings == []
        md = pdf2md.clean_markdown(res.markdown)
        assert "# Chapter 1 Heading\n" in md
        assert "## Section 3.1 Details\n" in md

    def test_pages(self, pdfs):
        res = pdf2md.convert(pdfs["text"], pages="2-3")
        assert res.pages_converted == 2
        assert "Chapter 1" not in res.markdown and "Chapter 3" in res.markdown

    def test_bad_pages(self, pdfs):
        with pytest.raises(pdf2md.PdfError) as ei:
            pdf2md.convert(pdfs["text"], pages="9")
        assert ei.value.code == 2 and ei.value.kind == "usage"

    @pytest.mark.parametrize("key,code", [("missing", 3), ("not_pdf", 3), ("encrypted", 4)])
    def test_errors(self, pdfs, key, code):
        with pytest.raises(pdf2md.PdfError) as ei:
            pdf2md.convert(pdfs[key])
        assert ei.value.code == code

    def test_wrong_password(self, pdfs):
        with pytest.raises(pdf2md.PdfError) as ei:
            pdf2md.convert(pdfs["encrypted"], password="nope")
        assert ei.value.code == 4 and "incorrect" in ei.value.message

    def test_password(self, pdfs):
        assert "Chapter 2 Heading" in pdf2md.convert(pdfs["encrypted"], password="pw").markdown

    def test_scanned_ocr_off(self, pdfs):
        res = pdf2md.convert(pdfs["scanned"], ocr="off")
        assert pdf2md.is_effectively_empty(res.markdown)
        assert res.ocr_used is False

    def test_running_lines_removed(self, pdfs):
        md = pdf2md.convert(pdfs["running"]).markdown
        assert "Some Web Page Title" not in md and "of 3" not in md and "8:38" not in md
        assert "Part 2" in md
        kept = pdf2md.convert(pdfs["running"], drop_running=False).markdown
        assert "Some Web Page Title" in kept


# ---------------------------------------------------------------------------
# CLI (subprocess)
# ---------------------------------------------------------------------------


class TestCli:
    def test_version(self, run_script):
        p = run_script("--version")
        assert p.returncode == 0
        assert re.fullmatch(r"pdf2md 0\.1\.0 \(pymupdf [0-9][^)]*\)\n", p.stdout.decode())

    def test_stdout_purity(self, run_script, pdfs, tmp_path):
        p = run_script(pdfs["text"], "-q", cwd=tmp_path)
        assert p.returncode == 0, p.stderr.decode()
        out = p.stdout.decode("utf-8")
        assert out.startswith('---\ntitle: "text"\nsource: "text.pdf"\npages: 3\n')
        assert "# Chapter 1 Heading" in out
        assert "pdf2md:" not in out and "Document parser" not in out and "RapidOCR" not in out
        assert out.endswith("\n") and not out.endswith("\n\n")
        # Same as -o output.
        o = tmp_path / "o.md"
        p2 = run_script(pdfs["text"], "-o", o, cwd=tmp_path)
        assert p2.returncode == 0 and p2.stdout == b""
        assert o.read_text("utf-8") == out

    def test_dash_output_is_stdout(self, run_script, pdfs, tmp_path):
        p = run_script(pdfs["text"], "-o", "-", "--no-frontmatter", cwd=tmp_path)
        assert p.returncode == 0
        assert p.stdout.decode().startswith("# Chapter 1 Heading")
        assert list(tmp_path.iterdir()) == []

    def test_output_file(self, run_script, pdfs, tmp_path):
        o = tmp_path / "sub" / "out.md"
        o.parent.mkdir()
        p = run_script(pdfs["text"], "-o", o)
        assert p.returncode == 0, p.stderr.decode()
        assert p.stdout == b""
        text = o.read_text("utf-8")
        today = dt.date.today().strftime("%Y-%m-%d")
        assert text.startswith(
            f'---\ntitle: "text"\nsource: "text.pdf"\npages: 3\nconverted: {today}\n---\n\n# Chapter 1 Heading\n'
        )
        assert sorted(x.name for x in o.parent.iterdir()) == ["out.md"]  # no tmp leftovers
        assert any(ln.startswith("pdf2md: wrote ") for ln in stderr_lines(p))

    def test_quiet(self, run_script, pdfs, tmp_path):
        p = run_script(pdfs["text"], "-o", tmp_path / "o.md", "-q")
        assert p.returncode == 0
        assert not any(ln.startswith("pdf2md: ") for ln in stderr_lines(p))

    def test_no_frontmatter(self, run_script, pdfs, tmp_path):
        o = tmp_path / "out.md"
        p = run_script(pdfs["text"], "-o", o, "--no-frontmatter")
        assert p.returncode == 0
        assert o.read_text("utf-8").startswith("# Chapter 1 Heading\n")

    def test_pages(self, run_script, pdfs, tmp_path):
        o, m = tmp_path / "out.md", tmp_path / "meta.json"
        p = run_script(pdfs["text"], "-o", o, "--pages", "2", "--meta-out", m, "--no-frontmatter")
        assert p.returncode == 0
        text = o.read_text("utf-8")
        assert "Chapter 2 Heading" in text and "Chapter 1" not in text and "Chapter 3" not in text
        meta = json.loads(m.read_text("utf-8"))
        assert meta["page_count"] == 3 and meta["pages_converted"] == 1

    @pytest.mark.parametrize("spec", ["5", "abc", "0", "3-1", ""])
    def test_bad_pages_exit_2(self, run_script, pdfs, tmp_path, spec):
        o = tmp_path / "out.md"
        p = run_script(pdfs["text"], "-o", o, "--pages", spec)
        assert_error_last(p, 2)
        assert not o.exists()

    def test_argparse_error_exit_2(self, run_script, pdfs):
        p = run_script(pdfs["text"], "--bogus-flag")
        assert_error_last(p, 2)
        assert p.stdout == b""

    def test_missing_input_arg_exit_2(self, run_script):
        assert_error_last(run_script(), 2)

    def test_bad_choice_exit_2(self, run_script, pdfs):
        assert_error_last(run_script(pdfs["text"], "--ocr", "sometimes"), 2)

    @pytest.mark.parametrize("key", ["not_pdf", "missing"])
    def test_unreadable_exit_3(self, run_script, pdfs, tmp_path, key):
        o, m = tmp_path / "out.md", tmp_path / "meta.json"
        p = run_script(pdfs[key], "-o", o, "--meta-out", m)
        assert_error_last(p, 3)
        assert not o.exists()
        meta = json.loads(m.read_text("utf-8"))
        assert meta["ok"] is False and meta["error"]["code"] == 3 and meta["error"]["kind"] == "unreadable"

    def test_directory_exit_3(self, run_script, pdfs, tmp_path):
        assert_error_last(run_script(tmp_path, "-o", tmp_path / "o.md"), 3)

    def test_encrypted_exit_4(self, run_script, pdfs, tmp_path):
        o, m = tmp_path / "out.md", tmp_path / "meta.json"
        p = run_script(pdfs["encrypted"], "-o", o, "--meta-out", m)
        assert_error_last(p, 4, "password")
        assert not o.exists()
        meta = json.loads(m.read_text("utf-8"))
        assert meta["error"] == {"code": 4, "kind": "encrypted", "message": meta["error"]["message"]}
        assert meta["ok"] is False

    def test_encrypted_wrong_password_exit_4(self, run_script, pdfs, tmp_path):
        p = run_script(pdfs["encrypted"], "-o", tmp_path / "o.md", "--password", "wrong")
        assert_error_last(p, 4)

    def test_encrypted_with_password_ok(self, run_script, pdfs, tmp_path):
        o = tmp_path / "out.md"
        p = run_script(pdfs["encrypted"], "-o", o, "--password", "pw")
        assert p.returncode == 0, p.stderr.decode()
        assert "# Chapter 1 Heading" in o.read_text("utf-8")

    def test_scanned_exit_5(self, run_script, pdfs, tmp_path):
        o, m, imgs = tmp_path / "out.md", tmp_path / "meta.json", tmp_path / "imgs"
        extra = [] if not pdf2md.ocr_available() else ["--ocr", "off"]
        p = run_script(pdfs["scanned"], "-o", o, "--meta-out", m, "--images-dir", imgs, *extra)
        last = assert_error_last(p, 5)
        if not extra:
            assert "--with rapidocr_onnxruntime" in last
        assert not o.exists()
        assert not imgs.exists()
        meta = json.loads(m.read_text("utf-8"))
        assert set(meta) == META_KEYS
        assert meta["ok"] is False
        assert meta["error"]["code"] == 5 and meta["error"]["kind"] == "no_text"
        assert meta["page_count"] == 3

    def test_scanned_allow_empty(self, run_script, pdfs, tmp_path):
        o = tmp_path / "out.md"
        p = run_script(pdfs["scanned"], "-o", o, "--allow-empty", "--ocr", "off")
        assert p.returncode == 0
        assert o.exists()
        assert any(ln.startswith("pdf2md: warning: ") for ln in stderr_lines(p))

    def test_meta_out(self, run_script, pdfs, tmp_path):
        o, m = tmp_path / "out.md", tmp_path / "meta.json"
        p = run_script(pdfs["text"], "-o", o, "--meta-out", m)
        assert p.returncode == 0
        meta = json.loads(m.read_text("utf-8"))
        assert set(meta) == META_KEYS
        assert meta["schema"] == 1 and meta["ok"] is True and meta["error"] is None
        assert meta["pdf2md_version"] == pdf2md.__version__
        assert isinstance(meta["pymupdf_version"], str) and meta["pymupdf_version"]
        assert meta["input"] == str(pdfs["text"].resolve()) or os.path.samefile(meta["input"], pdfs["text"])
        assert os.path.isabs(meta["input"])
        assert meta["page_count"] == 3 and meta["pages_converted"] == 3
        assert meta["title"] == "Fixture Title" and meta["author"] == "Fixture Author"
        assert isinstance(meta["chars"], int) and meta["chars"] > 500
        assert meta["ocr_used"] is False and meta["images"] == [] and meta["warnings"] == []

    def test_images_markdown_default_prefix(self, run_script, pdfs, tmp_path):
        o, m = tmp_path / "notes" / "out.md", tmp_path / "meta.json"
        o.parent.mkdir()
        imgs = tmp_path / "attach ments" / "imgs"
        p = run_script(pdfs["image"], "-o", o, "--images-dir", imgs, "--meta-out", m, "--no-frontmatter")
        assert p.returncode == 0, p.stderr.decode()
        files = sorted(imgs.iterdir())
        assert [f.name for f in files] == ["image-001.png"]
        assert files[0].read_bytes().startswith(b"\x89PNG")
        text = o.read_text("utf-8")
        assert "![](../attach%20ments/imgs/image-001.png)" in text
        assert "data:image" not in text
        meta = json.loads(m.read_text("utf-8"))
        assert meta["images"] == [str(files[0])]

    def test_images_jpg(self, run_script, pdfs, tmp_path):
        o, imgs = tmp_path / "out.md", tmp_path / "imgs"
        p = run_script(pdfs["image"], "-o", o, "--images-dir", imgs, "--image-format", "jpg")
        assert p.returncode == 0, p.stderr.decode()
        assert [f.name for f in imgs.iterdir()] == ["image-001.jpg"]
        assert "![](imgs/image-001.jpg)" in o.read_text("utf-8")

    def test_images_dir_not_created_without_images(self, run_script, pdfs, tmp_path):
        imgs = tmp_path / "imgs"
        p = run_script(pdfs["text"], "-o", tmp_path / "o.md", "--images-dir", imgs)
        assert p.returncode == 0
        assert not imgs.exists()

    def test_no_images_dir_means_no_images(self, run_script, pdfs, tmp_path):
        o = tmp_path / "out.md"
        p = run_script(pdfs["image"], "-o", o, cwd=tmp_path)
        assert p.returncode == 0
        assert "data:image" not in o.read_text("utf-8")
        assert sorted(x.name for x in tmp_path.iterdir()) == ["out.md"]

    def test_odd_filename_wikilink(self, run_script, pdfs, tmp_path):
        o, m = tmp_path / "out.md", tmp_path / "meta.json"
        imgs = tmp_path / "My File [x] #1 Liège-images"
        p = run_script(
            pdfs["odd"],
            "-o", o,
            "--meta-out", m,
            "--images-dir", imgs,
            "--image-link-prefix", "Resources/My File [x] #1 Liège-images",
            "--image-link-style", "wikilink",
        )
        assert p.returncode == 0, p.stderr.decode()
        assert [f.name for f in imgs.iterdir()] == ["My-File-x-1-Li-ge-001.png"]
        text = o.read_text("utf-8")
        assert text.startswith('---\ntitle: "My File [x] #1 Liège"\nsource: "My File [x] #1 Liège.pdf"\n')
        assert "![[Resources/My File [x] #1 Liège-images/My-File-x-1-Li-ge-001.png]]" in text
        meta = json.loads(m.read_text("utf-8"))
        assert meta["input"].endswith("Liège.pdf")

    def test_odd_filename_markdown(self, run_script, pdfs, tmp_path):
        o = tmp_path / "out.md"
        p = run_script(
            pdfs["odd"], "-o", o, "--images-dir", tmp_path / "i",
            "--image-link-prefix", "A B/[x] #1",
        )
        assert p.returncode == 0, p.stderr.decode()
        assert "![](A%20B/%5Bx%5D%20%231/My-File-x-1-Li-ge-001.png)" in o.read_text("utf-8")

    def test_odd_filename_stdout(self, run_script, pdfs, tmp_path):
        p = run_script(pdfs["odd"], "--no-frontmatter", cwd=tmp_path)
        assert p.returncode == 0
        assert "Image Report" in p.stdout.decode("utf-8")

    def test_keep_repeated_lines(self, run_script, pdfs, tmp_path):
        o = tmp_path / "o.md"
        assert run_script(pdfs["running"], "-o", o).returncode == 0
        assert "https://example.com/some/page" not in o.read_text("utf-8")
        assert run_script(pdfs["running"], "-o", o, "--keep-repeated-lines").returncode == 0
        assert "https://example.com/some/page" in o.read_text("utf-8")

    def test_strip_headers_footers_accepted(self, run_script, pdfs, tmp_path):
        o = tmp_path / "o.md"
        p = run_script(pdfs["text"], "-o", o, "--strip-headers-footers")
        assert p.returncode == 0
        assert "Chapter 3 Heading" in o.read_text("utf-8")


# ---------------------------------------------------------------------------
# through uv (PEP 723 header)
# ---------------------------------------------------------------------------


@pytest.mark.slow
def test_uv_run_script(uv_path, pdfs, tmp_path):
    if not uv_path:
        pytest.skip("uv not installed")
    o = tmp_path / "out.md"
    p = subprocess.run(
        [uv_path, "run", "--quiet", "--no-progress", "--script", str(SCRIPT), str(pdfs["text"]), "-o", str(o)],
        cwd=str(tmp_path),
        capture_output=True,
        timeout=600,
    )
    assert p.returncode == 0, p.stderr.decode("utf-8", "replace")
    assert p.stdout == b""
    assert "# Chapter 1 Heading" in o.read_text("utf-8")


def test_script_is_executable_with_pep723_header():
    text = SCRIPT.read_text("utf-8")
    assert text.startswith("#!/usr/bin/env -S uv run --script\n# /// script\n")
    assert '# dependencies = ["pymupdf>=2.2,<3"]' in text
    assert '# requires-python = ">=3.11"' in text
    if sys.platform != "win32":
        assert os.access(SCRIPT, os.X_OK)


def test_rapidocr_onnx_patch_tolerates_no_text(monkeypatch):
    """RapidOCR returns None for an image without text; the patched backend must return [] instead of crashing."""
    import types

    calls = []

    class Engine:
        def __call__(self, img):
            calls.append(img)
            return (None, [0.1]) if img == "blank" else ([[[[0, 0]] * 4, "hi", "0.9"]], [0.1])

    def broken_full_ocr(img):
        results, _ = Engine()(img)
        return [(b, t, float(s)) for b, t, s in results]

    engine = Engine()
    backend = types.ModuleType("pymupdf4llm.ocr.rapidocr_onnx_backend")
    backend.init_engine = lambda: engine
    backend.full_ocr = broken_full_ocr
    api = types.ModuleType("pymupdf4llm.ocr.rapidocr_api")
    api.full_ocr = broken_full_ocr
    ocr_pkg = types.ModuleType("pymupdf4llm.ocr")
    ocr_pkg.rapidocr_api = api
    ocr_pkg.rapidocr_onnx_backend = backend
    monkeypatch.setitem(sys.modules, "pymupdf4llm.ocr", ocr_pkg)
    monkeypatch.setitem(sys.modules, "pymupdf4llm.ocr.rapidocr_api", api)
    monkeypatch.setitem(sys.modules, "pymupdf4llm.ocr.rapidocr_onnx_backend", backend)

    with pytest.raises(TypeError):
        broken_full_ocr("blank")
    pdf2md._patch_rapidocr_onnx()
    assert api.full_ocr is backend.full_ocr
    assert api.full_ocr("blank") == []
    assert api.full_ocr("text") == [([[0, 0]] * 4, "hi", 0.9)]
    patched = api.full_ocr
    pdf2md._patch_rapidocr_onnx()  # idempotent
    assert api.full_ocr is patched
