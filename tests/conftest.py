"""Fixtures for the pdf2md test suite.

All fixture PDFs are generated with PyMuPDF at test time; no binary
fixtures are committed.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "pdf2md.py"

if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import pymupdf  # noqa: E402

LOREM = (
    "The quick brown fox jumps over the lazy dog while the committee reviews "
    "the quarterly figures. Distributed systems must tolerate partial failure "
    "and still make progress. "
)

ODD_NAME = "My File [x] #1 Liège.pdf"


def pytest_configure(config):
    config.addinivalue_line("markers", "slow: runs the script through uv (deselect with -m 'not slow')")


def _make_text_pdf(path: Path, pages: int = 3) -> None:
    doc = pymupdf.open()
    for i in range(pages):
        page = doc.new_page()
        html = (
            f"<h1>Chapter {i + 1} Heading</h1><p>{LOREM * 3}</p>"
            f"<h2>Section {i + 1}.1 Details</h2><p>{LOREM * 2}</p>"
        )
        page.insert_htmlbox(pymupdf.Rect(72, 72, 540, 720), html)
    doc.set_metadata({"title": "Fixture Title", "author": "Fixture Author"})
    doc.save(str(path))
    doc.close()


def _make_image_pdf(path: Path) -> None:
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 200, 150), 0)
    pix.set_rect(pix.irect, (200, 30, 30))
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_htmlbox(pymupdf.Rect(72, 72, 540, 300), f"<h1>Image Report</h1><p>{LOREM * 2}</p>")
    page.insert_image(pymupdf.Rect(72, 350, 372, 575), pixmap=pix)
    doc.save(str(path))
    doc.close()


def _make_scanned_pdf(src: Path, path: Path) -> None:
    """Image-only PDF: each page is a rendered pixmap of the text PDF."""
    s = pymupdf.open(str(src))
    doc = pymupdf.open()
    for pg in s:
        pm = pg.get_pixmap(dpi=72)
        newp = doc.new_page(width=pg.rect.width, height=pg.rect.height)
        newp.insert_image(newp.rect, pixmap=pm)
    doc.save(str(path), deflate=True)
    doc.close()
    s.close()


def _make_running_header_pdf(path: Path, pages: int = 3) -> None:
    """Imitates a browser "print to PDF": title/URL header, date + "N of M" footer."""
    doc = pymupdf.open()
    for i in range(pages):
        page = doc.new_page()
        page.insert_text((36, 24), "Some Web Page Title", fontsize=8)
        page.insert_text((36, 34), "https://example.com/some/page", fontsize=8)
        page.insert_htmlbox(
            pymupdf.Rect(72, 90, 540, 700),
            f"<h1>Part {i + 1}</h1><p>{LOREM * 3}</p>",
        )
        page.insert_text((36, 815), "6/6/24, 8:38 AM", fontsize=8)
        page.insert_text((500, 815), f"{i + 1} of {pages}", fontsize=8)
    doc.save(str(path))
    doc.close()


@pytest.fixture(scope="session")
def pdfs(tmp_path_factory) -> dict[str, Path]:
    d = tmp_path_factory.mktemp("pdfs")
    text = d / "text.pdf"
    _make_text_pdf(text)

    image = d / "image.pdf"
    _make_image_pdf(image)

    encrypted = d / "encrypted.pdf"
    doc = pymupdf.open(str(text))
    doc.save(
        str(encrypted),
        encryption=pymupdf.PDF_ENCRYPT_AES_256,
        user_pw="pw",
        owner_pw="owner-pw",
    )
    doc.close()

    scanned = d / "scanned.pdf"
    _make_scanned_pdf(text, scanned)

    not_pdf = d / "not-a-pdf.pdf"
    not_pdf.write_text("this is not a PDF file\n" * 20, encoding="utf-8")

    odd = d / ODD_NAME
    _make_image_pdf(odd)

    running = d / "running.pdf"
    _make_running_header_pdf(running)

    return {
        "dir": d,
        "text": text,
        "image": image,
        "encrypted": encrypted,
        "scanned": scanned,
        "not_pdf": not_pdf,
        "odd": odd,
        "running": running,
        "missing": d / "does-not-exist.pdf",
    }


@pytest.fixture
def run_script():
    """Run pdf2md.py with the current interpreter (which has pymupdf)."""

    def _run(*args, cwd=None, env_extra=None, timeout=300):
        env = dict(os.environ)
        env.update({"PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8", "NO_COLOR": "1"})
        env.pop("PYMUPDF_MESSAGE", None)  # stdout purity must not rely on it
        if env_extra:
            env.update(env_extra)
        return subprocess.run(
            [sys.executable, str(SCRIPT), *map(str, args)],
            cwd=str(cwd) if cwd else None,
            env=env,
            capture_output=True,
            timeout=timeout,
        )

    return _run


@pytest.fixture(scope="session")
def uv_path():
    p = shutil.which("uv")
    if not p:
        for cand in ("/opt/homebrew/bin/uv", os.path.expanduser("~/.local/bin/uv"), "/usr/local/bin/uv"):
            if os.path.exists(cand):
                p = cand
                break
    return p
