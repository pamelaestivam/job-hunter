#!/usr/bin/env python3
"""
Dump a resume .docx as a canonical run-level text form.

    python3 docx-runs.py resume.docx > resume.runs.txt

Why this exists: it is the ONLY honest way to prove that the new Node assembler reproduces a
resume that has already shipped. `docs/15` asks for a golden fixture and the temptation is to
generate it from the assembler itself, which proves nothing at all. This reads the bytes of the
.docx an earlier generator produced, which is the artifact that actually reached the candidate's
Drive folder, and turns it into a text form a Node test can compare against with no Python and
no network.

The form is deliberately lossy in exactly one direction: it keeps every character of text and
every bold boundary, because those are what `resume-source.json` stores as `(text, bold)` parts,
and it drops font sizes and colours, which are the layout module's business and are already
covered by `check-resume-layout.py`. A mismatch here therefore always means a CONTENT
difference, never a styling one, which is what makes a failure worth reading.

Paragraph kinds are prefixed so a heading cannot silently become body text:

    HEAD|  the paragraph carrying the navy bottom border
    ROLE|  a role heading (bold company, then " | title")
    BULL|  a List Bullet paragraph
    BODY|  everything else

Bold runs are wrapped in `**` and italic runs in `//`, so both boundaries are visible in a diff. Adjacent runs with the same
bold state are merged first, because python-docx splits runs on formatting boundaries that carry
no meaning here and an unmerged dump would differ over invisible run splits.
"""
import re
import sys
import zipfile

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def paragraphs(path):
    xml = zipfile.ZipFile(path).read("word/document.xml").decode("utf-8")
    for p in re.findall(r"<w:p[ >].*?</w:p>", xml, re.S):
        runs = []
        for r in re.findall(r"<w:r[ >].*?</w:r>", p, re.S):
            text = "".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", r))
            if not text:
                continue
            rpr = re.search(r"<w:rPr>.*?</w:rPr>", r, re.S)
            props = rpr.group(0) if rpr else ""
            runs.append((unescape(text), is_bold(props), is_italic(props)))
        if not runs:
            continue

        if "<w:pBdr>" in p:
            kind = "HEAD"
        elif "List Bullet" in p or 'w:val="ListBullet"' in p:
            kind = "BULL"
        elif "<w:keepNext" in p and runs[0][1] and any(" | " in t for t, _, _ in runs):
            kind = "ROLE"
        else:
            kind = "BODY"
        yield kind, merge(runs)


def is_italic(rpr_xml):
    """Same explicit-false trap as bold: python-docx writes `<w:i w:val="0"/>` all over."""
    m = re.search(r'<w:i(?:\s+w:val="([^"]*)")?\s*/>', rpr_xml)
    if not m:
        return False
    return (m.group(1) or "1").lower() not in ("0", "false", "off")


def is_bold(rpr_xml):
    """
    `<w:b/>` means bold. `<w:b w:val="0"/>` means EXPLICITLY NOT BOLD, and python-docx emits it
    on every run where the builder wrote `bold=False`, which is most of them.

    The first version of this matched `<w:b ...?/>` and so reported every run in the document as
    bold. It looked plausible in a diff, and it would have made the fidelity test worthless in
    exactly the direction that matters: bold is the second half of every `(text, bold)` part the
    source of record stores, so a golden that says "all bold" agrees with any assembler at all.
    `w:bCs` is the complex-script twin and is deliberately not matched.
    """
    m = re.search(r'<w:b(?:\s+w:val="([^"]*)")?\s*/>', rpr_xml)
    if not m:
        return False
    return (m.group(1) or "1").lower() not in ("0", "false", "off")


def unescape(s):
    return (s.replace("&lt;", "<").replace("&gt;", ">")
             .replace("&quot;", '"').replace("&apos;", "'").replace("&amp;", "&"))


def merge(runs):
    out = []
    for text, bold, italic in runs:
        if out and out[-1][1] == bold and out[-1][2] == italic:
            out[-1][0] += text
        else:
            out.append([text, bold, italic])
    return [(t, b, i) for t, b, i in out]


def render(runs):
    out = []
    for t, b, i in runs:
        if b:
            t = f"**{t}**"
        if i:
            t = f"//{t}//"
        out.append(t)
    return "".join(out)


def main():
    if len(sys.argv) < 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    for kind, runs in paragraphs(sys.argv[1]):
        print(f"{kind}|{render(runs)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
