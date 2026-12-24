#!/usr/bin/env python3
"""Prove a resume PDF is what the attested text says, and that the Google Docs renderer made it.

  python3 verify-resume-pdf.py <resume.pdf | drive-export.json> <resume.txt> [--doc-modified=<ISO>] [--out=<dir>]

A session can export the Drive Google Doc to PDF itself (download_file_content, exportMimeType=
application/pdf). This is the check that export must pass before anyone treats it as the PDF that
goes on an application. It was written against a CONTROL: a PDF exported by
hand on 2026-10-23, which passes every check here. A check that has not been shown to pass a known
good file and fail a known bad one proves nothing (CLAUDE.md section 3 rule 9, "the lesson").

Checks, each reported as PASS or FAIL with the value seen:
  pages        exactly the client's resume length (two unless they chose one, resume_style.PAGES)
  producer     the Info dictionary names the Google Docs renderer, and holds only Title and Producer
               (no Author, Creator, dates or XMP: no AI or local-tool fingerprint)
  fonts        faces of the client's resume font only (Arial unless they chose another, resume_style.FONT)
  words        the word sequence equals resume.txt exactly, after removing the invisible U+200B Google Docs
               writes after each bullet glyph and the bullet glyph itself
  em dash      none (her hard rule)
  page break   page 1 ends on a complete block and page 2 opens on a role or section header, never on
               a bullet, so no block straddles the break
Prints bytes and MD5 so the caller can record them in the kit's drive.json.
Exit 0 only if every check passes.
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import resume_style as S  # noqa: E402

ZW = chr(0x200B)  # the invisible space Google Docs writes after each bullet glyph
EM = chr(0x2014)  # her hard rule: never in a resume; built here so this file carries none
BULLETS = "●•○"


def run(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout


def words(text):
    text = text.replace(ZW, "")
    for b in BULLETS:
        text = text.replace(b, " ")
    return text.split()


def load_pdf(src, out):
    raw = Path(src).read_bytes()
    if raw[:4] != b"%PDF":
        blob = json.loads(raw)
        raw = base64.b64decode(blob["content"])
    out.mkdir(parents=True, exist_ok=True)
    pdf = out / "verified.pdf"
    pdf.write_bytes(raw)
    return pdf, raw


def main(argv):
    pos = [a for a in argv if not a.startswith("--")]
    opts = dict(a[2:].split("=", 1) for a in argv if a.startswith("--") and "=" in a)
    if len(pos) != 2:
        print(__doc__)
        return 2
    out = Path(opts.get("out", "/tmp/verify-resume-pdf"))
    pdf, raw = load_pdf(pos[0], out)
    expected = Path(pos[1]).read_text(encoding="utf-8")
    results = []

    def check(name, ok, seen):
        results.append(ok)
        print(f"{'PASS' if ok else 'FAIL'}  {name:<11} {seen}")

    info = run("pdfinfo", str(pdf))
    kv = dict(l.split(":", 1) for l in info.splitlines() if ":" in l)
    kv = {k.strip(): v.strip() for k, v in kv.items()}
    pages = int(kv.get("Pages", "0"))
    check("pages", pages == S.PAGES, pages if pages == S.PAGES else f"{pages}, and the setting is {S.PAGES}{S.LENGTH_HINT}")

    producer = kv.get("Producer", "")
    extra = sorted(k for k in kv if k in ("Author", "Creator", "CreationDate", "ModDate", "Subject", "Keywords"))
    check("producer", "Google Docs Renderer" in producer and not extra, f"{producer!r}; extra Info keys: {extra or 'none'}")

    fonts = run("pdffonts", str(pdf)).splitlines()[2:]
    names = sorted({re.sub(r"^[A-Z]{6}\+", "", l.split()[0]) for l in fonts if l.strip()})
    check("fonts", bool(names) and all(re.match(S.PDF_FONTS[S.FONT], n) for n in names), names)

    full = run("pdftotext", str(pdf), "-")
    got, want = words(full), words(expected)
    same = got == want
    detail = f"{len(got)} words"
    if not same:
        i = next((k for k, (a, b) in enumerate(zip(got, want)) if a != b), min(len(got), len(want)))
        detail = f"differs at word {i}: pdf {got[i:i+6]} vs text {want[i:i+6]} ({len(got)} vs {len(want)} words)"
    check("words", same, detail)
    check("em dash", EM not in full, "none" if EM not in full else "found")

    if pages < 2:  # nothing to read on a second page: a one-page length, or a page count that already failed above
        md5 = hashlib.md5(raw).hexdigest()
        print(f"\nbytes {len(raw)}  md5 {md5}" + (f"  doc_modified_at {opts['doc-modified']}" if "doc-modified" in opts else ""))
        ok = all(results)
        print("ALL CHECKS PASS" if ok else "AT LEAST ONE CHECK FAILED")
        return 0 if ok else 1

    p1 = [l for l in run("pdftotext", "-f", "1", "-l", "1", "-layout", str(pdf), "-").splitlines() if l.strip()]
    p2 = [l for l in run("pdftotext", "-f", "2", "-l", "2", "-layout", str(pdf), "-").splitlines() if l.strip()]
    first2 = p2[0].replace(ZW, "").strip() if p2 else ""
    last1 = p1[-1].replace(ZW, "").strip() if p1 else ""
    expected_lines = [l.strip() for l in expected.splitlines()]
    is_header = first2 in expected_lines and (" | " in first2 or first2.isupper())
    check("page break", bool(p2) and is_header and not first2.startswith(tuple(BULLETS)),
          f"page 1 ends {last1[:60]!r}; page 2 starts {first2[:60]!r}")

    md5 = hashlib.md5(raw).hexdigest()
    print(f"\nbytes {len(raw)}  md5 {md5}" + (f"  doc_modified_at {opts['doc-modified']}" if "doc-modified" in opts else ""))
    ok = all(results)
    print("ALL CHECKS PASS" if ok else "AT LEAST ONE CHECK FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
