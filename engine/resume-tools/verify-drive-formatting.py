#!/usr/bin/env python3
"""
verify-drive-formatting.py <exported.html> [--layout=applications/<dir>/layout.json]

Gate 10, applied to VISUAL FORMATTING rather than content. `verify-drive-delivery.py`
already proves the words Drive holds match the attested `resume.txt`; nothing proved the
page Drive actually built matches `resume_style.py`'s layout of record, and that gap is
why the margin bug shipped for two weeks under a passing test suite (see TECH-DEBT.md
`html-delivery-page-margins-and-font-diverge-from-docx`).

## What this checks, and why each one is here

1. **Page margins.** `ops-to-html.py` puts the true margins on `<body style="padding:...">`.
   Live-tested 2026-09-10: an inner div's `max-width` is silently discarded by Drive's
   importer for page setup, defaulting to 1 inch on every side instead. This asserts the
   EXPORTED document's body padding matches `resume_style.py`'s margins exactly, which is
   the only way to know the fix landed rather than merely that the source asked for it.
   Margins are FLEXIBLE by her rule of 2026-10-07 (`resume_style.MARGIN_LADDER`): with
   `--layout=` the export must match the rung the layout gate chose for that resume exactly;
   without it, any rung of the ladder passes and Drive's 1in default still fails.
2. **Font.** Arial, by her rule of 2026-10-07 (it was Calibri, which Drive's HTML importer
   turned into Arial anyway). Anything else is drift and fails loudly.
3. **Heading colour and rule.** A spot check that headings still carry NAVY and the
   0.75pt bottom rule, catching a delivery that lost formatting entirely (the plain-text
   and hand-written-HTML fallbacks tried on 2026-09-09 would both fail
   this immediately, which is the point).

## Usage

Export the delivered Google Doc as text/html (`download_file_content`,
`exportMimeType=text/html`), save the raw HTML, then:

    python3 verify-drive-formatting.py /tmp/exported.html

Exit 0 means the formatting matches the layout of record. Any other exit means DO NOT send
the link: the delivery has drifted from `resume_style.py` and needs re-uploading, not
explaining away.

This is deliberately narrow, the same way `verify-drive-delivery.py` is deliberately
narrow: it checks the properties that have actually broken before, not everything CSS can
express. It cannot run in CI, because it needs a real Drive export; the gate is a live
session running it as part of every delivery, per `pick.md`/`jd.md`.
"""
import re
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import resume_style as S  # noqa: E402


def pt(inches):
    return round(inches * 72, 2)


def find_body_padding(html):
    m = re.search(r'<body[^>]*style="([^"]*)"', html)
    if not m:
        return None
    style = m.group(1)
    pm = re.search(r'padding:\s*([\d.]+)pt\s+([\d.]+)pt\s+([\d.]+)pt\s+([\d.]+)pt', style)
    if not pm:
        return None
    return tuple(float(x) for x in pm.groups())


def find_fonts(html):
    # Drive's export writes font-family as an HTML-entity-quoted CSS value, e.g.
    # font-family:&quot;Calibri&quot;. Match either that or a bare name defensively.
    return set(re.findall(r'font-family:&quot;([^&]+)&quot;', html))


def find_heading_style(html):
    # The first heading-shaped span: navy, bold, HEADING_PT size, per ops-to-html.py's
    # `render()`. Matched loosely since Drive re-serialises the style string on export.
    m = re.search(r'font-size:' + str(S.HEADING_PT) + r'pt[^"]*color:#([0-9a-fA-F]{6})', html)
    if not m:
        m = re.search(r'color:#([0-9a-fA-F]{6})[^"]*font-size:' + str(S.HEADING_PT) + r'pt', html)
    return m.group(1).upper() if m else None


def find_rule_evidence(html):
    """Whether a heading's rule survived, in EITHER of the two shapes Drive uses for it.

    A document built by hand in the Docs editor keeps the rule as a paragraph
    `border-bottom-width` CSS property (see drive-export-good.html). A document delivered
    through ops-to-html.py's upload path is converted by Drive's importer into a literal
    `<hr>` element instead, and that `<hr>` carries no width in Drive's own re-export, so
    its exact thickness cannot be verified this way. Either shape counts as "the rule is
    there"; only the total absence of both is a real defect (the plain-text and
    hand-written-HTML delivery fallbacks tried on 2026-09-09 have neither).
    Returns (found, width_pt_or_None).
    """
    m = re.search(r'border-bottom-width:\s*([\d.]+)pt', html)
    if m:
        return True, float(m.group(1))
    if '<hr' in html.lower():
        return True, None
    return False, None


def expected_margins(layout_path):
    """Every (top, right, bottom, left) margin set in pt that counts as correct."""
    if layout_path:
        import json
        with open(layout_path, encoding='utf-8') as fh:
            m = json.load(fh)['margins_in']
        return [(pt(m['top']), pt(m['right']), pt(m['bottom']), pt(m['left']))]
    return [tuple(pt(x) for x in rung) for rung in S.MARGIN_LADDER]


def main(argv):
    layout_path = None
    args = []
    for a in argv:
        if a.startswith('--layout='):
            layout_path = a[len('--layout='):]
        else:
            args.append(a)
    if len(args) != 1:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    html = open(args[0], encoding='utf-8').read()
    problems = []

    allowed = expected_margins(layout_path)
    padding = find_body_padding(html)
    if padding is None:
        problems.append('no <body style="padding:...pt ...pt ...pt ...pt"> found at all; '
                         'the delivery is not carrying page margins the way ops-to-html.py sets them')
    # Drive's HTML export rounds page padding to whole points (51.02pt comes back as 51pt,
    # measured on a real delivery, 2026-10-07), so a match is within half a point.
    elif not any(all(abs(a - b) <= 0.5 for a, b in zip(padding, rung)) for rung in allowed):
        problems.append(f'page margins are {padding}pt, expected one of {allowed}pt '
                         f'(top/right/bottom/left, from ' + ('layout.json' if layout_path else
                         'resume_style.MARGIN_LADDER') + '); Drive may have fallen back '
                         f'to its own default instead of the uploaded body padding')

    fonts = find_fonts(html)
    unexpected = fonts - {S.FONT}
    if not fonts:
        problems.append('no font-family found in the export at all')
    elif unexpected:
        problems.append(f'unexpected font(s) {sorted(unexpected)}; expected only {S.FONT!r} '
                         f'(her rule, 2026-10-07). A different font means something in the '
                         f'delivery changed.')

    heading_color = find_heading_style(html)
    if heading_color is None:
        problems.append(f'no heading found at {S.HEADING_PT}pt in navy; headings may have lost their '
                         f'styling entirely (this is what the plain-text and hand-written-HTML '
                         f'fallbacks both look like)')
    elif heading_color != S.NAVY.upper():
        problems.append(f'heading colour is #{heading_color}, expected #{S.NAVY.upper()}')

    rule_found, rule_width = find_rule_evidence(html)
    expected_rule = round(S.RULE_PT, 2)
    # Drive re-serialises the requested 0.75pt border as 0.8pt even on a document built by
    # hand in the Docs editor (confirmed against the candidate's own reference doc 2026-09-10) - a
    # rounding Drive itself performs, not a delivery defect. Tolerance, not exact match.
    RULE_TOLERANCE_PT = 0.1
    if not rule_found:
        problems.append('no section-heading rule found under any heading, as either a '
                         'border-bottom-width or an <hr>; headings may have lost their styling '
                         'entirely (this is what the plain-text and hand-written-HTML fallbacks '
                         'both look like)')
    elif rule_width is not None and abs(rule_width - expected_rule) > RULE_TOLERANCE_PT:
        problems.append(f'heading rule is {rule_width}pt, expected {expected_rule}pt '
                         f'(±{RULE_TOLERANCE_PT}pt for Drive\'s own rounding)')

    if not problems:
        print('formatting verified: margins, font, and heading style all match resume_style.py')
        return 0

    print('DELIVERY FORMATTING DOES NOT MATCH resume_style.py')
    for p in problems:
        print(f'  - {p}')
    print()
    print('Do NOT send this link. Trash the document in Drive and upload it again.')
    return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
