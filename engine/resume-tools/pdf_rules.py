"""
pdf_rules.py: the horizontal rules in a PDF, read as VECTOR lines (not as pixels).

One definition, imported by verify-drive-rules.py (is the delivered document right?) and
resume-shots.py (are the pictures we show of it faithful?).

## Why vector, and why this exists (the candidate and the coach, 2026-10-30)

One resume looked wrong: on page 2 the rules under EDUCATION and CERTIFICATIONS were
visibly thinner than the one under LANGUAGES. Measured, the Drive PDF stores all six rules as
the same stroke (1.0pt, navy, same span), and so does the .docx (six identical borders). The
difference was in the PICTURES: resume-shots.py rendered at 110 dpi, which is 1.528 pixels per
point, and poppler's pdftoppm snaps every stroke to whole pixels. A 1.0pt line is then 1 pixel
or 2 pixels thick depending only on where its edges fall on the pixel grid. Nothing about the
document differed. Her own reference documents do exactly the same under that renderer.

So a raster is the wrong place to judge a rule: it measures the renderer. The vector line is the
document's own statement of what it drew, and it is what this module returns.

Reads the PDF with `pdftocairo -svg` (poppler-utils, already required by the layout tools), one
page per call. SVG units are points with the origin at the top left, the same frame
`pdftotext -bbox` uses, so a heading's box and a rule compare directly.
"""
import math
import re
import subprocess

MIN_RULE_LENGTH_PT = 200   # a section rule spans the text column; this excludes underlines and table ticks


def _attrs(tag):
    return dict(re.findall(r'([\w:-]+)="([^"]*)"', tag))


def _rgb(stroke):
    """'rgb(12.1%, 21.9%, 39.2%)' -> (31, 56, 100); anything else -> None."""
    m = re.match(r"rgb\(([\d.]+)%,\s*([\d.]+)%,\s*([\d.]+)%\)", stroke or "")
    return tuple(round(float(g) * 2.55) for g in m.groups()) if m else None


def parse_svg_rules(svg):
    """Horizontal stroked lines at least MIN_RULE_LENGTH_PT long, as dicts, top to bottom:
    {y, x0, x1, width, rgb}. All lengths in points; `width` is the stroke width as drawn."""
    rules = []
    for tag in re.findall(r"<path\b[^>]*>", svg):
        a = _attrs(tag)
        if a.get("fill", "none") != "none" or "stroke" not in a:
            continue
        nums = re.findall(r"-?\d+(?:\.\d+)?", a.get("d", ""))
        if len(nums) != 4 or not re.match(r"\s*M\s", a.get("d", "")) or " L " not in a["d"]:
            continue
        x1, y1, x2, y2 = (float(n) for n in nums)
        sx = sy = 1.0
        ex = ey = 0.0
        m = re.match(r"matrix\(([^)]*)\)", a.get("transform", ""))
        if m:
            ma, mb, mc, md, me, mf = (float(v) for v in m.group(1).split(","))
            if abs(mb) > 1e-9 or abs(mc) > 1e-9:
                continue   # rotated or skewed: not a horizontal rule
            sx, sy, ex, ey = ma, md, me, mf
        px1, px2 = x1 * sx + ex, x2 * sx + ex
        py1, py2 = y1 * sy + ey, y2 * sy + ey
        if abs(py1 - py2) > 0.01 or abs(px2 - px1) < MIN_RULE_LENGTH_PT:
            continue
        rules.append({
            "y": py1,
            "x0": min(px1, px2),
            "x1": max(px1, px2),
            "width": float(a.get("stroke-width", "1")) * math.sqrt(abs(sx * sy)),
            "rgb": _rgb(a.get("stroke")),
        })
    return sorted(rules, key=lambda r: r["y"])


def page_count(pdf):
    out = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout
    m = re.search(r"Pages:\s+(\d+)", out)
    return int(m.group(1)) if m else 0


def page_rules(pdf, page):
    svg = subprocess.run(["pdftocairo", "-svg", "-f", str(page), "-l", str(page), pdf, "-"],
                         capture_output=True, text=True).stdout
    return parse_svg_rules(svg)


def uniformity_problems(rules, tol_width=0.05, tol_span=1.0, min_width=0.5, max_width=1.5):
    """One definition of 'these section rules are consistent'. Pure, so a test can pin it.
    `rules` is a list of parse_svg_rules dicts (all the section rules of one document)."""
    problems = []
    if not rules:
        return problems
    widths = [r["width"] for r in rules]
    if max(widths) - min(widths) > tol_width:
        problems.append("rule widths differ across the document: "
                        + ", ".join(f"{w:.2f}pt" for w in widths))
    for w in widths:
        if not (min_width <= w <= max_width):
            problems.append(f"rule width {w:.2f}pt is outside {min_width} to {max_width}pt")
            break
    x0s, x1s = [r["x0"] for r in rules], [r["x1"] for r in rules]
    if max(x0s) - min(x0s) > tol_span or max(x1s) - min(x1s) > tol_span:
        problems.append("rules do not share the same left and right ends")
    return problems
