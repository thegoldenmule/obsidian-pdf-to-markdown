#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=2.2,<3"]
#
# # Resolve only packages published before this date, so a given release of the
# # plugin always installs the same versions. Bump it deliberately in a release.
# [tool.uv]
# exclude-newer = "2026-11-28T00:00:00Z"
# ///
"""pdf2md: convert a PDF to Markdown with PyMuPDF (pymupdf4llm).

Usage: pdf2md.py INPUT [-o OUTPUT] [options]   (see --help)

Exit codes:
  0 ok, 1 internal error, 2 bad arguments, 3 unreadable / not a PDF,
  4 password required or wrong, 5 no extractable text (likely scanned).

stdout carries only the Markdown (when no -o is given) or the --version line.
Everything else goes to stderr, prefixed with "pdf2md: ". A fatal error is
reported as exactly one "pdf2md: error: <message>" line, printed last.

OCR for scanned PDFs needs an OCR engine, e.g.:
  uv run --with rapidocr_onnxruntime pdf2md.py scanned.pdf -o out.md
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import dataclasses
import datetime as _dt
import importlib.metadata
import json
import os
import re
import sys
import time
import traceback
import unicodedata
from pathlib import Path
from urllib.parse import quote

__version__ = "0.1.0"

PROG = "pdf2md"
EMPTY_THRESHOLD = 20
OCR_HINT = "run with an OCR engine, e.g. `uv run --with rapidocr_onnxruntime pdf2md.py ...`"

KIND_BY_CODE = {
    1: "internal",
    2: "usage",
    3: "unreadable",
    4: "encrypted",
    5: "no_text",
}


# --------------------------------------------------------------------------
# errors / results
# --------------------------------------------------------------------------


class PdfError(Exception):
    """A user-facing failure with a contract exit code."""

    def __init__(self, code: int, kind: str, message: str):
        super().__init__(message)
        self.code = code
        self.kind = kind
        self.message = message


@dataclasses.dataclass
class ConvResult:
    markdown: str
    page_count: int
    pages_converted: int
    title: str | None = None
    author: str | None = None
    ocr_used: bool = False
    warnings: list[str] = dataclasses.field(default_factory=list)


# --------------------------------------------------------------------------
# logging (stderr only)
# --------------------------------------------------------------------------

_QUIET = False


def _emit(line: str) -> None:
    try:
        sys.stdout.flush()
    except Exception:
        pass
    print(line, file=sys.stderr, flush=True)


def info(msg: str) -> None:
    if not _QUIET:
        _emit(f"{PROG}: {msg}")


def warn(msg: str) -> None:
    _emit(f"{PROG}: warning: {msg}")


def error(msg: str) -> None:
    # Collapse to a single line: the plugin reads the last error line.
    _emit(f"{PROG}: error: {' '.join(str(msg).split())}")


# --------------------------------------------------------------------------
# pure helpers
# --------------------------------------------------------------------------

_RANGE_RE = re.compile(r"^\s*(\d*)\s*(-?)\s*(\d*)\s*$")


def parse_page_spec(spec: str, page_count: int) -> list[int]:
    """Parse a 1-based page spec ("1-3,5,8-", "-4") into sorted 0-based indices.

    Raises ValueError on syntax errors or out-of-range pages.
    """
    if spec is None or not str(spec).strip():
        raise ValueError("empty page spec")
    pages: set[int] = set()
    for part in str(spec).split(","):
        if not part.strip():
            raise ValueError(f"invalid page spec {spec!r}")
        m = _RANGE_RE.match(part)
        if not m:
            raise ValueError(f"invalid page spec {part.strip()!r}")
        a, dash, b = m.groups()
        if not dash:
            if not a or b:
                raise ValueError(f"invalid page spec {part.strip()!r}")
            start = end = int(a)
        else:
            if not a and not b:
                raise ValueError(f"invalid page spec {part.strip()!r}")
            start = int(a) if a else 1
            end = int(b) if b else page_count
        if start < 1 or end < 1:
            raise ValueError(f"page numbers start at 1: {part.strip()!r}")
        if start > end:
            raise ValueError(f"descending page range {part.strip()!r}")
        if start > page_count or end > page_count:
            raise ValueError(
                f"page {max(start, end)} out of range (document has {page_count} pages)"
            )
        pages.update(range(start - 1, end))
    return sorted(pages)


def slugify(stem: str) -> str:
    """Filesystem/link-safe slug: [A-Za-z0-9._-], runs collapsed, <=60 chars."""
    s = unicodedata.normalize("NFC", stem or "")
    s = re.sub(r"[^A-Za-z0-9._-]", "-", s)
    s = re.sub(r"-{2,}", "-", s)
    s = s.strip("-._")
    s = s[:60].strip("-._")
    return s or "image"


_EMPTY_STRIP_RES = [
    re.compile(r"<!--.*?-->", re.S),
    re.compile(r"!\[\[[^\]]*\]\]"),
    re.compile(r"!\[[^\]]*\]\([^)]*\)"),
    re.compile(r"<br\s*/?>", re.I),
    re.compile(r"\s+"),
]


def is_effectively_empty(md: str) -> bool:
    """True if markdown has <20 chars once comments, images, <br> and whitespace go."""
    s = md or ""
    for rx in _EMPTY_STRIP_RES:
        s = rx.sub("", s)
    return len(s) < EMPTY_THRESHOLD


_BOLD_HEADING_RE = re.compile(r"^(#{1,6}) \*\*(.+?)\*\*\s*$", re.M)
_HEADING_RE = re.compile(r"^(#{1,6})[ \t]+(.*?)[ \t]*$")
_NUMBERED_HEADING_RE = re.compile(r"^\d+(\.\d+)*\.?\s")
_FENCE_RE = re.compile(r"^\s*(```|~~~)")
# A line that is not plain paragraph text (heading, list, table, quote, html, image, rule...).
_NON_PARA_RE = re.compile(r"^\s*(#|\||>|<|!\[|[-*+]\s|\d+[.)]\s|```|~~~|---|\*\*\*|___|\$\$)")


def _unwrap_heading_text(text: str) -> str:
    for rx in (r"\*\*(.+?)\*\*", r"__(.+?)__", r"\*([^*].*?)\*", r"_([^_].*?)_"):
        m = re.fullmatch(rx, text)
        if m:
            return m.group(1).strip()
    return text


def _merge_split_headings(lines: list[str]) -> list[str]:
    """Join a numbered heading wrapped onto a second heading line.

    "## 6.3 Divergent Versions: When and" + "" + "## How Many?"
    -> "## 6.3 Divergent Versions: When and How Many?"
    """
    out: list[str] = []
    i = 0
    while i < len(lines):
        ln = lines[i]
        m1 = _HEADING_RE.match(ln)
        if m1 and i + 2 < len(lines) and lines[i + 1] == "":
            m2 = _HEADING_RE.match(lines[i + 2])
            t1, t2 = m1.group(2), (m2.group(2) if m2 else "")
            if (
                m2
                and m1.group(1) == m2.group(1)
                and _NUMBERED_HEADING_RE.match(t1)
                and not re.match(r"^\d", t2)
                and not re.search(r"[.:!?]$", t1)
                and len(t1) + len(t2) <= 120
            ):
                out.append(f"{m1.group(1)} {t1} {t2}")
                i += 3
                continue
        out.append(ln)
        i += 1
    return out


def _join_broken_paragraphs(lines: list[str]) -> list[str]:
    """Re-join a paragraph split by a column/page break.

    Only when the first part ends mid-sentence (lowercase letter, comma, ...)
    and the continuation, after exactly one blank line, starts lowercase.
    """
    out: list[str] = []
    in_fence = False
    i = 0
    while i < len(lines):
        ln = lines[i]
        if _FENCE_RE.match(ln):
            in_fence = not in_fence
        if (
            not in_fence
            and ln
            and not _NON_PARA_RE.match(ln)
            and re.search(r"[a-z,;]$", ln)
            and i + 2 < len(lines)
            and lines[i + 1] == ""
            and re.match(r"^[a-z]", lines[i + 2])
            and not _NON_PARA_RE.match(lines[i + 2])
        ):
            lines[i + 2] = f"{ln} {lines[i + 2]}"
            i += 2
            continue
        out.append(ln)
        i += 1
    return out


def clean_markdown(md: str) -> str:
    """Normalise whitespace and tidy pymupdf4llm artefacts."""
    md = (md or "").replace("\r\n", "\n").replace("\r", "\n")
    # Put the closing picture-text marker on its own line, without a stray <br>.
    md = re.sub(r"(?:<br>)*<!-- End of picture text -->", "\n<!-- End of picture text -->", md)
    lines = [ln.rstrip() for ln in md.split("\n")]
    out: list[str] = []
    for ln in lines:
        m = _HEADING_RE.match(ln)
        if m:
            text = _unwrap_heading_text(m.group(2))
            # Headings with no text (or just emphasis markers) are noise.
            if not re.sub(r"[*_\s]", "", text):
                continue
            ln = f"{m.group(1)} {text}"
        out.append(ln)
    out = _merge_split_headings(out)
    out = _join_broken_paragraphs(out)
    md = "\n".join(out)
    md = _BOLD_HEADING_RE.sub(r"\1 \2", md)
    md = re.sub(r"\n{4,}", "\n\n\n", md)  # 3+ blank lines -> 2
    md = md.strip("\n")
    return md + "\n" if md else ""


def _norm_running(s: str) -> str:
    s = unicodedata.normalize("NFC", s)
    s = re.sub(r"</?u>|\*\*|__|`", "", s)
    s = re.sub(r"(?<!\w)[*_]|[*_](?!\w)", "", s)
    s = re.sub(r"\d+", "#", s)
    return " ".join(s.split()).casefold()


def find_running_lines(doc, page_indices, margin: float = 0.10) -> set[str]:
    """Normalised text lines repeated in the top/bottom margin of many pages.

    Browser "print to PDF" output repeats title, URL, date and "N of M" on
    every page; the layout engine often keeps them as body text.
    """
    n = len(page_indices)
    if n < 2:
        return set()
    counts: dict[str, int] = {}
    for i in page_indices:
        try:
            page = doc[i]
            h = page.rect.height
            seen = set()
            for b in page.get_text("blocks"):
                x0, y0, x1, y1, text = b[:5]
                if not (y1 <= h * margin or y0 >= h * (1 - margin)):
                    continue
                lines = str(text).splitlines()
                for line in lines + [" ".join(lines)]:
                    key = _norm_running(line)
                    if key:
                        seen.add(key)
            for key in seen:
                counts[key] = counts.get(key, 0) + 1
        except Exception:
            continue
    need = max(2, -(-n // 2))
    return {k for k, c in counts.items() if c >= need}


def remove_running_lines(md: str, running: set[str]) -> str:
    """Drop stand-alone non-heading lines that match a running header/footer."""
    if not running:
        return md
    keys = sorted(running, key=len, reverse=True)

    def is_running(norm: str) -> bool:
        # The line may be several running fragments joined ("date  1 of 3").
        while norm:
            for k in keys:
                if norm == k:
                    return True
                if norm.startswith(k + " "):
                    norm = norm[len(k) + 1 :]
                    break
            else:
                return False
        return False

    out = []
    for ln in md.split("\n"):
        s = ln.strip()
        if s and not s.startswith(("#", "|", "!", "<")) and is_running(_norm_running(s)):
            continue
        out.append(ln)
    return "\n".join(out)


def _yaml_quote(value: str) -> str:
    v = str(value).replace("\\", "\\\\").replace('"', '\\"')
    v = v.replace("\n", " ").replace("\r", " ")
    return f'"{v}"'


def build_frontmatter(title: str, source: str, pages: int, date) -> str:
    if isinstance(date, (_dt.date, _dt.datetime)):
        date = date.strftime("%Y-%m-%d")
    return (
        "---\n"
        f"title: {_yaml_quote(title)}\n"
        f"source: {_yaml_quote(source)}\n"
        f"pages: {int(pages)}\n"
        f"converted: {date}\n"
        "---\n"
        "\n"
    )


_DATA_URI_RE = re.compile(r"!\[\]\(data:image/(png|jpe?g);base64,([A-Za-z0-9+/=\s]+)\)")


def _link_target(prefix: str, filename: str) -> str:
    prefix = (prefix or "").replace("\\", "/").rstrip("/")
    if prefix in ("", "."):
        return filename
    return f"{prefix}/{filename}"


def extract_embedded_images(
    md: str,
    images_dir,
    link_prefix: str,
    style: str,
    slug: str,
    fmt: str = "png",
) -> tuple[str, list[Path]]:
    """Replace base64 data-URI images with files in images_dir and links to them.

    images_dir is created only if at least one image is written.
    """
    images_dir = Path(images_dir)
    written: list[Path] = []

    def repl(m: re.Match) -> str:
        sub = m.group(1).lower()
        ext = "png" if sub == "png" else "jpg"
        try:
            data = base64.b64decode(re.sub(r"\s+", "", m.group(2)), validate=True)
        except Exception:
            return m.group(0)
        if not data:
            return ""
        images_dir.mkdir(parents=True, exist_ok=True)
        name = f"{slug}-{len(written) + 1:03d}.{ext}"
        path = images_dir / name
        path.write_bytes(data)
        written.append(path)
        target = _link_target(link_prefix, name)
        if style == "wikilink":
            return f"![[{target}]]"
        return f"![]({quote(target, safe='/')})"

    return _DATA_URI_RE.sub(repl, md), written


def ocr_available() -> bool:
    for dist in ("rapidocr", "rapidocr_onnxruntime"):
        try:
            if importlib.metadata.version(dist):
                return True
        except Exception:
            pass
    return False


# --------------------------------------------------------------------------
# stdout protection
# --------------------------------------------------------------------------


def _libc_fflush() -> None:
    try:
        import ctypes

        ctypes.CDLL(None).fflush(None)
    except Exception:
        pass


@contextlib.contextmanager
def quiet_stdout():
    """Route everything written to stdout (Python and fd 1) to stderr."""
    try:
        import pymupdf

        pymupdf.set_messages(stream=sys.stderr)
    except Exception:
        pass
    for s in (sys.stdout, sys.stderr):
        try:
            s.flush()
        except Exception:
            pass
    saved = None
    try:
        saved = os.dup(1)
        os.dup2(2, 1)
    except OSError:
        saved = None
    try:
        with contextlib.redirect_stdout(sys.stderr):
            yield
    finally:
        for s in (sys.stdout, sys.stderr):
            try:
                s.flush()
            except Exception:
                pass
        _libc_fflush()
        if saved is not None:
            try:
                os.dup2(saved, 1)
            finally:
                os.close(saved)


# --------------------------------------------------------------------------
# conversion
# --------------------------------------------------------------------------


def _pymupdf_version() -> str:
    try:
        import pymupdf

        return str(pymupdf.__version__)
    except Exception:
        try:
            return importlib.metadata.version("pymupdf")
        except Exception:
            return "unknown"


def _open_document(path, password):
    import pymupdf

    p = Path(path)
    if not p.exists():
        raise PdfError(3, "unreadable", f"file not found: {path}")
    if not p.is_file():
        raise PdfError(3, "unreadable", f"not a file: {path}")
    try:
        doc = pymupdf.open(str(p), filetype="pdf")
    except Exception as e:  # FileDataError, EmptyFileError, RuntimeError, ...
        raise PdfError(3, "unreadable", f"cannot open PDF: {e}") from None
    if not doc.is_pdf:
        doc.close()
        raise PdfError(3, "unreadable", f"not a PDF: {path}")
    if doc.needs_pass:
        if not doc.authenticate(password or ""):
            doc.close()
            if password:
                raise PdfError(4, "encrypted", "incorrect password for encrypted PDF")
            raise PdfError(4, "encrypted", "PDF is password-protected (use --password)")
    if doc.page_count < 1:
        doc.close()
        raise PdfError(3, "unreadable", "PDF has no pages")
    return doc


def _meta_str(doc, key: str) -> str | None:
    try:
        v = (doc.metadata or {}).get(key)
    except Exception:
        return None
    v = (v or "").strip()
    return v or None


def _patch_rapidocr_onnx() -> None:
    """Make pymupdf4llm's rapidocr_onnxruntime backend survive images without text.

    RapidOCR returns None instead of an empty list when it finds no text, and the backend iterates the result
    unchecked, so any OCRed page region without text crashed the whole conversion with
    "TypeError: 'NoneType' object is not iterable". The `rapidocr` backend already handles this.
    """
    try:
        from pymupdf4llm.ocr import rapidocr_api
        from pymupdf4llm.ocr import rapidocr_onnx_backend as backend
    except Exception:
        return  # no OCR engine, or a pymupdf4llm layout this patch doesn't know: leave it alone
    original = getattr(backend, "full_ocr", None)
    if original is None or getattr(original, "_pdf2md_safe", False):
        return

    def full_ocr(img):
        results, _times = backend.init_engine()(img)
        return [(box, text, float(score)) for box, text, score in (results or [])]

    full_ocr._pdf2md_safe = True
    backend.full_ocr = full_ocr
    if getattr(rapidocr_api, "full_ocr", None) is original:
        rapidocr_api.full_ocr = full_ocr


def _to_markdown(path, password, *, page_list, ocr_mode, force_ocr, images, image_format, dpi, strip_hf, no_text=()):
    """Run pymupdf4llm once. Returns (markdown, ocr_happened)."""
    import pymupdf4llm

    if ocr_mode != "off" and ocr_available():
        _patch_rapidocr_onnx()

    doc = _open_document(path, password)
    try:
        kwargs = dict(
            pages=page_list,
            header=not strip_hf,
            footer=not strip_hf,
            embed_images=bool(images),
            write_images=False,
            image_format=image_format,
            dpi=dpi,
            show_progress=False,
            page_chunks=False,
            page_separators=False,
            use_ocr=ocr_mode != "off",
            force_ocr=bool(force_ocr),
        )
        try:
            md = pymupdf4llm.to_markdown(doc, **kwargs)
        except ValueError as e:
            if "OCR" in str(e):
                raise PdfError(5, "no_text", f"OCR requested but no OCR engine is available; {OCR_HINT}") from None
            raise
        if isinstance(md, list):  # defensive: page_chunks
            md = "\n\n".join(c.get("text", "") for c in md)
        # OCR inserts a text layer into the in-memory pages it processed.
        ocr_happened = bool(force_ocr)
        for pno in no_text:
            try:
                if doc[pno - 1].get_text().strip():
                    ocr_happened = True
                    break
            except Exception:
                pass
        return md or "", ocr_happened
    finally:
        doc.close()


def convert(
    path,
    *,
    pages: str | None = None,
    ocr: str = "auto",
    images: bool = False,
    image_format: str = "png",
    dpi: int = 150,
    strip_hf: bool = False,
    password: str | None = None,
    drop_running: bool = True,
) -> ConvResult:
    """Convert a PDF to (uncleaned) markdown in memory.

    With images=True the markdown contains base64 data-URI images for
    extract_embedded_images(). Lines repeated in the page margins (running
    headers/footers) are dropped unless drop_running=False. Raises PdfError.
    """
    doc = _open_document(path, password)
    try:
        page_count = doc.page_count
        if pages is not None:
            try:
                page_list = parse_page_spec(pages, page_count)
            except ValueError as e:
                raise PdfError(2, "usage", f"bad --pages: {e}") from None
        else:
            page_list = None
        indices = page_list if page_list is not None else list(range(page_count))
        no_text = []
        for i in indices:
            try:
                if not doc[i].get_text().strip():
                    no_text.append(i + 1)
            except Exception:
                no_text.append(i + 1)
        running = find_running_lines(doc, indices) if drop_running else set()
        title = _meta_str(doc, "title")
        author = _meta_str(doc, "author")
    finally:
        doc.close()

    opts = dict(
        page_list=page_list,
        ocr_mode=ocr,
        images=images,
        image_format=image_format,
        dpi=dpi,
        strip_hf=strip_hf,
        no_text=no_text,
    )
    warnings: list[str] = []
    with quiet_stdout():
        md, ocr_used = _to_markdown(path, password, force_ocr=(ocr == "force"), **opts)
        md = remove_running_lines(md, running)
        if ocr == "auto" and is_effectively_empty(md) and ocr_available():
            info("no text layer found; retrying with OCR")
            md, ocr_used = _to_markdown(path, password, force_ocr=True, **opts)
            md = remove_running_lines(md, running)

    if no_text and not is_effectively_empty(md):
        msg = "pages with no text layer: " + ", ".join(str(n) for n in no_text)
        if ocr_used:
            msg += " (OCR applied)"
        warnings.append(msg)

    return ConvResult(
        markdown=md,
        page_count=page_count,
        pages_converted=len(indices),
        title=title,
        author=author,
        ocr_used=ocr_used,
        warnings=warnings,
    )


# --------------------------------------------------------------------------
# output
# --------------------------------------------------------------------------


def _atomic_write(path: Path, data: str) -> None:
    path = Path(path)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise


def _write_meta(path, meta: dict) -> None:
    try:
        _atomic_write(Path(path), json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
    except Exception as e:
        warn(f"could not write metadata to {path}: {e}")


def _base_meta(input_path: str) -> dict:
    try:
        abs_input = os.path.abspath(input_path)
    except Exception:
        abs_input = str(input_path)
    return {
        "schema": 1,
        "ok": False,
        "pdf2md_version": __version__,
        "pymupdf_version": _pymupdf_version(),
        "input": abs_input,
        "page_count": None,
        "pages_converted": None,
        "title": None,
        "author": None,
        "chars": 0,
        "ocr_used": False,
        "images": [],
        "warnings": [],
        "error": None,
    }


def _version_line() -> str:
    return f"{PROG} {__version__} (pymupdf {_pymupdf_version()})"


class _VersionAction(argparse.Action):
    def __init__(self, option_strings, dest=argparse.SUPPRESS, default=argparse.SUPPRESS, help=None):
        super().__init__(option_strings=option_strings, dest=dest, default=default, nargs=0, help=help)

    def __call__(self, parser, namespace, values, option_string=None):
        sys.stdout.write(_version_line() + "\n")
        sys.stdout.flush()
        parser.exit(0)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog=PROG,
        description="Convert a PDF to Markdown (PyMuPDF / pymupdf4llm).",
        epilog="Exit codes: 0 ok, 1 internal, 2 usage, 3 unreadable, 4 encrypted, 5 no text.",
    )
    p.add_argument("input", metavar="INPUT", help="PDF file to convert")
    p.add_argument("-o", "--output", metavar="PATH", help='write markdown here ("-" or omitted = stdout)')
    p.add_argument("--pages", metavar="SPEC", help='1-based pages, e.g. "1-3,5,8-"')
    p.add_argument("--images-dir", metavar="DIR", help="extract images into DIR (created only if needed)")
    p.add_argument("--image-link-prefix", metavar="STR", help="prefix for image links (default: DIR relative to the output)")
    p.add_argument("--image-link-style", choices=["markdown", "wikilink"], default="markdown")
    p.add_argument("--image-format", choices=["png", "jpg"], default="png")
    p.add_argument("--image-dpi", type=int, default=150, metavar="N")
    p.add_argument("--ocr", choices=["auto", "force", "off"], default="auto")
    p.add_argument("--strip-headers-footers", action="store_true", help="drop page headers and footers")
    p.add_argument(
        "--keep-repeated-lines",
        action="store_true",
        help="keep lines repeated in the top/bottom margin of most pages (running headers/footers)",
    )
    p.add_argument("--no-frontmatter", action="store_true", help="do not prepend YAML frontmatter")
    p.add_argument("--meta-out", metavar="PATH", help="write JSON metadata here")
    p.add_argument("--password", metavar="PW", help="password for encrypted PDFs")
    p.add_argument("--allow-empty", action="store_true", help="exit 0 even if no text was extracted")
    p.add_argument("-q", "--quiet", action="store_true", help="suppress info lines")
    p.add_argument("--version", action=_VersionAction, help="print version and exit")
    return p


def main(argv=None) -> int:
    global _QUIET
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as e:
        if e.code is None:
            return 0
        return e.code if isinstance(e.code, int) else 2
    _QUIET = bool(args.quiet)

    if args.image_dpi < 1:
        error("--image-dpi must be a positive integer")
        return 2

    to_stdout = args.output in (None, "-")
    out_path = None if to_stdout else Path(os.path.abspath(args.output))
    meta = _base_meta(args.input)
    images_written: list[Path] = []
    created_images_dir = False
    t0 = time.monotonic()

    try:
        info(f"converting {os.path.basename(args.input)}")
        res = convert(
            args.input,
            pages=args.pages,
            ocr=args.ocr,
            images=bool(args.images_dir),
            image_format=args.image_format,
            dpi=args.image_dpi,
            strip_hf=args.strip_headers_footers,
            password=args.password,
            drop_running=not args.keep_repeated_lines,
        )
        meta.update(
            page_count=res.page_count,
            pages_converted=res.pages_converted,
            title=res.title,
            author=res.author,
            ocr_used=res.ocr_used,
        )
        md = res.markdown

        if is_effectively_empty(md):
            if res.ocr_used:
                msg = "no extractable text, even after OCR"
            elif args.ocr == "off":
                msg = "no extractable text (OCR disabled; likely a scanned PDF)"
            else:
                msg = f"no extractable text (likely a scanned PDF); {OCR_HINT}"
            if not args.allow_empty:
                raise PdfError(5, "no_text", msg)
            res.warnings.append(msg)

        for w in res.warnings:
            warn(w)

        if args.images_dir:
            images_dir = Path(os.path.abspath(args.images_dir))
            created_images_dir = not images_dir.exists()
            if args.image_link_prefix is not None:
                prefix = args.image_link_prefix
            else:
                base = out_path.parent if out_path else Path.cwd()
                prefix = Path(os.path.relpath(images_dir, base)).as_posix()
            md, images_written = extract_embedded_images(
                md,
                images_dir,
                prefix,
                args.image_link_style,
                slugify(Path(args.input).stem),
                args.image_format,
            )

        body = clean_markdown(md)
        text = body
        if not args.no_frontmatter:
            p = Path(args.input)
            text = build_frontmatter(p.stem, p.name, res.page_count, _dt.date.today()) + body

        if to_stdout:
            sys.stdout.write(text)
            sys.stdout.flush()
        else:
            try:
                _atomic_write(out_path, text)
            except OSError as e:
                raise PdfError(1, "internal", f"cannot write output {out_path}: {e}") from None

        meta.update(
            ok=True,
            chars=len(body),
            images=[str(p) for p in images_written],
            warnings=list(res.warnings),
        )
        if args.meta_out:
            _write_meta(args.meta_out, meta)
        dest = "stdout" if to_stdout else str(out_path)
        info(
            f"wrote {dest} ({res.pages_converted} pages, {len(body)} chars, "
            f"{len(images_written)} images{', OCR' if res.ocr_used else ''}) "
            f"in {time.monotonic() - t0:.1f}s"
        )
        return 0

    except PdfError as e:
        _cleanup_images(images_written, created_images_dir)
        if args.meta_out:
            meta.update(ok=False, error={"code": e.code, "kind": e.kind, "message": e.message})
            _write_meta(args.meta_out, meta)
        error(e.message)
        return e.code
    except KeyboardInterrupt:
        _cleanup_images(images_written, created_images_dir)
        error("interrupted")
        return 1
    except Exception as e:
        _cleanup_images(images_written, created_images_dir)
        traceback.print_exc(file=sys.stderr)
        if args.meta_out:
            meta.update(ok=False, error={"code": 1, "kind": "internal", "message": f"{type(e).__name__}: {e}"})
            _write_meta(args.meta_out, meta)
        error(f"internal error: {type(e).__name__}: {e}")
        return 1


def _cleanup_images(paths: list[Path], remove_dir: bool) -> None:
    for p in paths:
        with contextlib.suppress(OSError):
            p.unlink()
    if remove_dir and paths:
        with contextlib.suppress(OSError):
            paths[0].parent.rmdir()


if __name__ == "__main__":
    for _s in (sys.stdout, sys.stderr):
        with contextlib.suppress(Exception):
            _s.reconfigure(encoding="utf-8")
    sys.exit(main())
