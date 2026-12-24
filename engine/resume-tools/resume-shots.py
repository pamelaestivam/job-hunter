#!/usr/bin/env python3
"""One PNG per page of a resume, from the PDF exported out of the Google Doc in Drive.

Her standing rule (2026-10-25): every time a resume is created or modified, she is shown one
screenshot image per page, taken from the Drive copy and not from a local file. This tool is the
mechanical half: it turns the Drive PDF export into page images. Sending them is `SendUserFile`.

The Drive connector's `download_file_content` with exportMimeType=application/pdf returns the PDF
as base64 inside a JSON blob, and a resume is large enough that the harness saves that blob to a
file instead of printing it. Pass that saved file here directly.

  python3 resume-shots.py <drive-export.json | resume.pdf> --out=<dir> [--dpi=N]

Prints the PNG paths, one per line, in page order. Exits non-zero when the page count is not 2,
because a resume is two pages at most and a third page is a layout failure to fix, not to show.

## The pictures must not invent a difference the document does not have (2026-10-30)

One resume was shown with the first two rules on page 2 visibly thinner than the third.
The document was fine: every rule is the same 1.0pt stroke. This tool rendered at 110 dpi, which is
1.528 pixels per point, and poppler snaps each stroke to whole pixels, so a 1.0pt rule drew as 1
pixel or 2 pixels depending only on where its edges fell on the pixel grid.

So the resolution is now CHOSEN, not fixed: it is the one at which the document's own rule width is
a whole number of pixels (2 pixels for the 1.0pt Drive rule, which is 144 dpi), and edges that are a
whole number of pixels apart round the same way wherever they sit. After rendering, the tool measures
every rule in the PICTURE and exits 1 when they do not all have the same thickness, so a picture that
contradicts the document is never shown. An explicit --dpi is still honoured and still checked.
"""
import base64
import json
import os
import statistics
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import resume_style as S  # noqa: E402
from pdf_rules import page_count, page_rules  # noqa: E402

DEFAULT_DPI = 144   # 2 pixels per point: the 1.0pt Drive rule is exactly 2 pixels at any position
MIN_RULE_PX = 2     # never choose a scale where a rule is a single hairline pixel


def choose_dpi(rule_width_pt):
    """The dpi at which a rule of this width is a whole number of pixels thick (at least MIN_RULE_PX).
    1.00pt -> 144, 0.75pt -> 192. Pure, so the test can pin it."""
    if not rule_width_pt or rule_width_pt <= 0:
        return DEFAULT_DPI
    n = MIN_RULE_PX
    return round(72 * n / rule_width_pt)


def rendered_thickness(png, rules_on_page, dpi):
    """Rows of ink at each vector rule's position in the rendered picture, read near the rule's right
    end where no text sits. One number per rule, top to bottom."""
    from PIL import Image  # noqa: E402
    import numpy as np  # noqa: E402

    a = np.array(Image.open(png).convert("L")).astype(float)
    s = dpi / 72
    out = []
    for r in rules_on_page:
        x = min(int((r["x1"] - 4) * s), a.shape[1] - 3)
        lo, hi = max(int((r["y"] - 4) * s), 0), min(int((r["y"] + 4) * s), a.shape[0])
        ink = 1 - a[lo:hi, x - 2:x + 2].mean(axis=1) / 255
        out.append(int((ink >= 0.5 * ink.max()).sum()) if ink.max() > 0.2 else 0)
    return out


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    opts = dict(a[2:].split("=", 1) for a in argv if a.startswith("--") and "=" in a)
    if len(args) != 1 or "out" not in opts:
        print(__doc__)
        return 2
    src, out = Path(args[0]), Path(opts["out"])
    out.mkdir(parents=True, exist_ok=True)

    pdf = out / "drive-export.pdf"
    raw = src.read_bytes()
    if raw[:4] == b"%PDF":
        pdf.write_bytes(raw)
    else:
        blob = json.loads(raw)
        if blob.get("mimeType") != "application/pdf":
            print(f"not a PDF export: mimeType={blob.get('mimeType')!r}; ask the Drive connector for exportMimeType=application/pdf")
            return 2
        pdf.write_bytes(base64.b64decode(blob["content"]))

    all_rules = [page_rules(str(pdf), pg) for pg in range(1, page_count(str(pdf)) + 1)]
    widths = [r["width"] for rules in all_rules for r in rules]
    dpi = int(opts["dpi"]) if "dpi" in opts else choose_dpi(statistics.median(widths) if widths else None)

    # pdftoppm numbers files page-1.png, page-01.png, ... by page count; take whatever it wrote.
    for stale in out.glob("page-*.png"):
        stale.unlink()
    subprocess.run(["pdftoppm", "-r", str(dpi), "-png", str(pdf), str(out / "page")], check=True)
    pages = sorted(out.glob("page-*.png"))
    for p in pages:
        print(p)
    if len(pages) != S.PAGES:
        print(f"expected {S.PAGES} page(s), got {len(pages)}{S.LENGTH_HINT}. Fix the layout before showing it", file=sys.stderr)
        return 1

    # The picture must agree with the document: every rule the PDF draws the same width must be drawn
    # the same thickness in the image. Skipped only when PIL or numpy is missing (the check needs them).
    try:
        thick = [t for p, rules in zip(pages, all_rules) for t in rendered_thickness(p, rules, dpi)]
    except ImportError:
        print("note: PIL or numpy missing, rule-thickness check of the pictures skipped", file=sys.stderr)
        return 0
    if thick and len(set(thick)) > 1:
        print(f"the pictures disagree with the document: its {len(thick)} rules are all {statistics.median(widths):.2f}pt "
              f"but render {thick} pixels thick at {dpi} dpi ({dpi / 72:.3f} pixels per point). "
              "That is the renderer rounding a line to whole pixels, not the document; use a dpi at which the rule "
              "is a whole number of pixels (a multiple of 72 for a 1pt rule) and do not show these images.", file=sys.stderr)
        return 1
    print(f"rule thickness in the pictures: {sorted(set(thick))[0] if thick else 'n/a'} pixels, identical for all {len(thick)} rules ({dpi} dpi)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
