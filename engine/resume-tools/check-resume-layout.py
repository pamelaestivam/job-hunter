#!/usr/bin/env python3
"""
Verify a resume .docx against the protocol item 16 layout gates, by RENDERING it.

Why this exists: keep_with_next / keep_together are a backstop, not a guarantee.
LibreOffice (and, on the evidence, Google Docs) stop honouring a keepNext chain once
the chain is long, so a four-bullet role block CAN still straddle a page even with
every flag set correctly. Length control is the real mechanism, and the only way to
know it worked is to render and look. This script does the looking mechanically.

Gates checked:
  (a) page count <= MAX_PAGES
  (b) the SUMMARY body is <= MAX_SUMMARY_LINES *rendered* lines
  (c) no atomic block straddles a page break, where an atomic block is:
        - a role block (a role heading and everything under it), and
        - any section other than PROFESSIONAL EXPERIENCE.
      PROFESSIONAL EXPERIENCE is a container and is *expected* to span pages; what
      must not split is each role block inside it. Its heading must still not be
      orphaned at the foot of a page.

Anchors are derived FROM THE DOCUMENT, not hardcoded, so this works unchanged on the
marketing, eval-analyst, and any per-req tailored resume.

Usage:  python3 check-resume-layout.py resume.docx
Needs:  libreoffice-writer (soffice) and poppler-utils (pdftotext).
Exit 0 = all gates pass. Exit 1 = a gate failed, with the reason printed.
"""
import os
import re
import subprocess
import sys
import tempfile
import zipfile

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import resume_style as S  # noqa: E402

MAX_PAGES = S.PAGES  # two unless the client chose one (engine/lib/settings.mjs resume_pages)
MAX_SUMMARY_LINES = 4

# The one section that is a container rather than an atomic block.
CONTAINER_SECTION = "PROFESSIONAL EXPERIENCE"


def derive_anchors(docx):
    """
    Classify anchors STRUCTURALLY, from the paragraph XML, not from the shape of the
    text. Matching on text shape was wrong in two ways worth remembering:
      - the candidate's name is all-caps, so it read as a section heading;
      - the CERTIFICATIONS and LANGUAGES lines contain ' | ' as a separator, so they
        read as role headings, which chopped those sections into bogus sub-blocks and
        would have MASKED a genuine straddle inside them.
    The generator's real conventions are unambiguous, so key off those:
      - a section heading is the paragraph carrying the navy bottom border (w:pBdr);
      - a role heading has w:keepNext, a ' | ' separator, and a bold leading run.
    """
    xml = zipfile.ZipFile(docx).read("word/document.xml").decode("utf-8")
    sections, roles = [], []
    for p in re.findall(r"<w:p[ >].*?</w:p>", xml, re.S):
        text = "".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", p)).strip()
        if not text:
            continue
        if "<w:pBdr>" in p:
            sections.append(text)
        elif "<w:keepNext" in p and " | " in text and "<w:b/>" in p:
            roles.append(text)
    return sections, roles


def render(docx, workdir):
    env = dict(os.environ, HOME=workdir)
    subprocess.run(
        ["soffice", "--headless", "--norestore", "--convert-to", "pdf",
         docx, "--outdir", workdir],
        check=True, capture_output=True, env=env,
    )
    pdf = os.path.join(workdir, os.path.splitext(os.path.basename(docx))[0] + ".pdf")
    if not os.path.exists(pdf):
        raise SystemExit("render failed: no PDF produced")
    return pdf


def page_lines(pdf):
    """[(page_number, line_text)] for every non-blank rendered line, in order."""
    n = len(re.findall(rb"/Type\s*/Page[^s]", open(pdf, "rb").read()))
    lines = []
    for page in range(1, n + 1):
        out = subprocess.run(
            ["pdftotext", "-layout", "-f", str(page), "-l", str(page), pdf, "-"],
            check=True, capture_output=True,
        )
        for line in out.stdout.decode("utf-8", "replace").splitlines():
            if line.strip():
                lines.append((page, line.strip()))
    return n, lines


def starts_block(line, sections, roles):
    """Return the anchor this rendered line begins, if any."""
    for s in sections:
        if line == s:
            return ("section", s)
    for r in roles:
        # pdftotext may wrap a long role line; match on its leading portion.
        if line.startswith(r[:40]):
            return ("role", r)
    return None


def main():
    if len(sys.argv) < 2:
        raise SystemExit("usage: check-resume-layout.py resume.docx")
    docx = os.path.abspath(sys.argv[1])
    sections, roles = derive_anchors(docx)
    failures = []

    with tempfile.TemporaryDirectory() as workdir:
        pdf = render(docx, workdir)
        n_pages, lines = page_lines(pdf)

        # (a) page count
        if n_pages > MAX_PAGES:
            failures.append(f"(a) {n_pages} pages, ceiling is {MAX_PAGES}")

        # (b) rendered summary length
        try:
            start = next(i for i, (_, t) in enumerate(lines) if t == "SUMMARY")
            end = next(i for i, (_, t) in enumerate(lines)
                       if i > start and starts_block(t, sections, roles))
            body = end - start - 1
            if body > MAX_SUMMARY_LINES:
                failures.append(
                    f"(b) summary is {body} rendered lines, max is "
                    f"{MAX_SUMMARY_LINES}")
        except StopIteration:
            failures.append("(b) could not locate the SUMMARY block to measure")

        # (c) atomic blocks must not straddle.
        # Walk the rendered lines, cutting a new block at each anchor.
        blocks = []  # (kind, name, [pages...])
        current = None
        for page, text in lines:
            anchor = starts_block(text, sections, roles)
            if anchor:
                if current:
                    blocks.append(current)
                current = [anchor[0], anchor[1], [page]]
            elif current:
                current[2].append(page)
        if current:
            blocks.append(current)

        for kind, name, pgs in blocks:
            spread = sorted(set(pgs))
            if len(spread) == 1:
                continue
            if kind == "section" and name == CONTAINER_SECTION:
                # Container: allowed to span pages, but its heading must not be
                # orphaned, i.e. the first line under it must share its page.
                heading_page = pgs[0]
                first_content_page = pgs[1] if len(pgs) > 1 else heading_page
                if first_content_page != heading_page:
                    failures.append(
                        f"(c) section heading '{name}' is orphaned at the foot of "
                        f"page {heading_page}")
                continue
            failures.append(
                f"(c) {kind} block '{name[:48]}' straddles pages "
                f"{spread[0]}-{spread[-1]}")

    print(f"pages: {n_pages}")
    if failures:
        print("LAYOUT GATE FAILURES:")
        for f in failures:
            print("  -", f)
        return 1
    print("all layout gates pass (pages, summary length, no straddling blocks)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
