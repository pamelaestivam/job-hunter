#!/usr/bin/env python3
"""
verify-drive-rules.py <drive-export.json | resume.pdf> [--max-gap=4.5]

Gate 10 for the rule under each section heading: where it sits, what colour it is, and that
every one of them is the SAME line.

## Defect 1 (the candidate and the coach, 2026-10-29): the rule floated away from its heading

One resume shipped to Drive with every section rule floating about
13 points BELOW its heading, in gray. In her own corrected documents the rule sits about 2 to 3 points
under the heading, navy (1F3864).

Cause, measured: Drive's HTML importer (and the RTF importer) turns a paragraph's bottom border into a
separate default-gray horizontal rule object with its own spacing (the export shows `<hr>` after the
heading, not a border on it). A real paragraph border only survives a .docx upload (base64Content,
Drive's own docx converter), or the Docs API (`docs-fixup.py`). TECH-DEBT.md
`html-importer-floats-heading-rules`.

## Defect 2 (the candidate and the coach, 2026-10-30): "the first two rules on page 2 are thinner"

Measured at the vector level, all six rules in the Drive PDF were the same 1.0pt navy stroke, and the
.docx held six identical borders. The thin look came from the PICTURES: the screenshot tool rendered at
110 dpi (1.528 pixels per point) and poppler snaps a stroke to whole pixels, so the same 1.0pt rule drew
as 1 pixel or 2 pixels depending only on its position on the pixel grid. This tool used to judge the
rules from a 200 dpi raster, which cannot see that; it now reads them as vector lines
(`pdf_rules.py`), so what it reports is the document's own width, colour and span, never a renderer's
rounding. `resume-shots.py` carries the matching fix for the pictures.

## What it measures, per section heading found on every page

- the vertical gap from the bottom of the heading's text box to the top of the rule under it, in points
- the rule's colour (navy 1F3864 within a tolerance; the importer's gray fails)
- across ALL the rules of the document: the same stroke width (within 0.05pt, and between 0.5 and 1.5pt)
  and the same left and right ends

It fails (exit 1) when any heading's gap is above --max-gap (default 4.5; her references measure 2.3 to
2.9, a good Drive docx 1.7 to 2.6), a rule is not navy, the rules differ in width or span, or no heading
with a rule is found at all (a delivery that lost its rules entirely must not pass).

Usage (the Drive connector saves a large export to a file automatically; pass that file, or a PDF):

    python3 engine/resume-tools/verify-drive-rules.py <saved export json or .pdf>
"""
import base64
import json
import os
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import resume_style as S  # noqa: E402
from pdf_rules import page_count, page_rules, uniformity_problems  # noqa: E402

HEADINGS = {"SUMMARY", "SKILLS", "EXPERIENCE", "EDUCATION", "CERTIFICATIONS", "LANGUAGES"}
NAVY = tuple(int(S.NAVY[i:i + 2], 16) for i in (0, 2, 4))


def verdict(gap_pt, rgb, max_gap):
    """One definition of 'this rule is right'. Pure, so the test can pin it."""
    problems = []
    if gap_pt > max_gap:
        problems.append(f"rule is {gap_pt:.1f}pt below the heading (limit {max_gap}pt)")
    if rgb is None or any(abs(a - b) > 12 for a, b in zip(rgb, NAVY)):
        problems.append(f"rule colour is {tuple(rgb) if rgb else 'unknown'}, not {S.ACCENT} {NAVY}")
    return problems


def load_pdf(src, tmp):
    if src.lower().endswith(".pdf"):
        return src
    d = json.load(open(src, encoding="utf8"))
    out = os.path.join(tmp, "export.pdf")
    open(out, "wb").write(base64.b64decode(d["content"]))
    return out


def measure(pdf):
    """[(page, heading word, rule dict or None, gap in pt or None)] for every section heading."""
    rows = []
    for pg in range(1, page_count(pdf) + 1):
        bbox = subprocess.run(["pdftotext", "-bbox", "-f", str(pg), "-l", str(pg), pdf, "-"],
                              capture_output=True, text=True).stdout
        words = [(float(m.group(2)), float(m.group(4)), m.group(5)) for m in
                 re.finditer(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>', bbox)]
        rules = page_rules(pdf, pg)
        for ymin, ymax, word in words:
            if word not in HEADINGS:
                continue
            below = [r for r in rules if r["y"] - r["width"] / 2 >= ymin]
            if not below:
                rows.append((pg, word, None, None))
                continue
            r = below[0]
            rows.append((pg, word, r, (r["y"] - r["width"] / 2) - ymax))
    return rows


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    opts = dict(a[2:].split("=", 1) for a in argv if a.startswith("--") and "=" in a)
    if len(args) != 1:
        print(__doc__)
        return 2
    max_gap = float(opts.get("max-gap", 4.5))
    with tempfile.TemporaryDirectory() as tmp:
        pdf = load_pdf(args[0], tmp)
        rows = measure(pdf)
    if not rows:
        print("FAIL: no section heading found in the export, so no rule could be measured")
        return 1
    bad = 0
    for pg, word, rule, gap in rows:
        if rule is None:
            print(f"FAIL page {pg} {word}: no rule found under the heading")
            bad += 1
            continue
        problems = verdict(gap, rule["rgb"], max_gap)
        print(f"{'FAIL' if problems else 'ok  '} page {pg} {word:<14} gap {gap:4.1f}pt  "
              f"width {rule['width']:.2f}pt  rule {rule['rgb']}" + (f"  <- {'; '.join(problems)}" if problems else ""))
        bad += bool(problems)
    found = [r for _, _, r, _ in rows if r is not None]
    consistency = uniformity_problems(found)
    for p in consistency:
        print(f"FAIL consistency: {p}")
    bad += len(consistency)
    print(f"\n{len(rows)} heading rule(s) measured, {bad} wrong")
    if bad:
        print("Drive's HTML and RTF importers float the rule away from the heading in gray. Deliver the .docx with "
              "base64Content (conversion on), or run docs-fixup.py through the Docs connector.")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
