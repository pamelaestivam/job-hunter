#!/usr/bin/env python3
"""
resume_style.py: THE FROZEN VISUAL IDENTITY. One definition, two renderers.

Protocol item 16 calls the .docx layout "the layout of record". This module holds the
NUMBERS behind that layout so the .docx builder (resume_layout.py) and the Google-Doc
builder (ops-to-html.py) cannot disagree about them. Before this existed they did, and
it shipped: a resume delivered 2026-08-27 carried 14pt section headings against the
standard 12pt, browser-default line spacing against the standard 1.0, px units where
the standard is pt, and no page margins at all. The coach caught it by eye, comparing the
delivered document against the first resume of record. Every one of those was the
HTML renderer having been written by hand from a visual impression of the .docx rather
than from its constants.

So: nothing here may be duplicated into either renderer as a literal. A number that
appears in a renderer and not in this file is a number that can drift again, and
`engine/test/run.mjs` fails the build if the two renderers disagree.

This module deliberately imports NOTHING. ops-to-html.py runs in environments where
python-docx is not installed, and a shared constants module that drags in a rendering
dependency is a shared constants module people copy out of instead of importing.

Units are points except where a name says `_IN` (inches), matching the .docx vocabulary
rather than the browser's, because the .docx is the layout of record and the HTML is the
translation of it.
"""

import json as _json
import os as _os

_ROOT = _os.environ.get("YOUWORK_ROOT") or _os.path.dirname(_os.path.dirname(_os.path.dirname(_os.path.realpath(__file__))))


# resume-templates.py draws the same resume in several looks by setting this to {"resume_template": ..., ...}. Nothing else sets it.
_TRY = _json.loads(_os.environ.get("YOUWORK_RESUME_LOOK") or "{}")


def _preference(name, default, allowed):
    """A resume setting of this client (youwork.json `preferences`, engine/lib/settings.mjs), or the default."""
    try:
        with open(_os.path.join(_ROOT, "youwork.json"), encoding="utf8") as fh:
            value = _json.load(fh).get("preferences", {}).get(name, default)
    except FileNotFoundError:
        value = default
    value = _TRY.get(name, value)
    if value is None:      # not chosen yet
        return default
    if value not in allowed:
        raise ValueError(f"youwork.json preferences.{name} is {value!r}; it must be one of {allowed}")
    return value


# The names each font has inside a PDF Google Docs exports. A font belongs here only when the local layout check can reproduce its
# width (the metric-compatible family LibreOffice uses in its place), or a page break seen here is not the one the reader gets.
PDF_FONTS = {
    "Arial": r"Arial(MT|-BoldMT|-ItalicMT|-BoldItalicMT)?$",
    "Calibri": r"Calibri(-Bold|-Italic|-BoldItalic)?$",
    "Times New Roman": r"TimesNewRomanPS(MT|-BoldMT|-ItalicMT|-BoldItalicMT)$",
}
FONT = _preference("resume_font", "Arial", list(PDF_FONTS))
# How long a resume is. Two pages unless the client chose one; every check reads this number.
PAGES = _preference("resume_pages", 2, [1, 2])
LENGTH_HINT = " (if one page is what they want: node engine/customize.mjs set resume_pages 1)" if PAGES == 2 else " (if two pages are what they want: node engine/customize.mjs set resume_pages 2)"

# THE LOOKS a client chooses between when they bring no layout of their own (engine/resume-tools/resume-templates.py draws the rounds).
# All are one column of real text with the same sections in the same order, because that is what an applicant system reads without
# mistakes; a look changes type, spacing, colour and where the name sits, never the words. `classic` is empty: it is the numbers below.
# Google Docs draws a rule in whole points, so 1pt is the thickest one that comes back as asked.
# engine/lib/settings.mjs RESUME_TEMPLATES names the same looks with the font and accent each one starts with; a test holds the two equal.
TEMPLATES = {
    "classic": {},
    "executive": {"HEADER_ALIGN": "center", "NAME_PT": 22, "RULE_EIGHTHS": 8, "HEAD_BEFORE_PT": 11},
    "modern": {"NAME_PT": 26, "HEADING_PT": 13, "RULE_EIGHTHS": 8, "HEAD_BEFORE_PT": 12, "HEAD_AFTER_PT": 4},
    "compact": {"NAME_PT": 18, "BODY_PT": 10, "HEADING_PT": 11, "META_PT": 9, "HEAD_BEFORE_PT": 8, "ROLE_BEFORE_PT": 7,
                "BODY_AFTER_PT": 2, "BULLET_AFTER_PT": 1.5, "RULE_EIGHTHS": 4},
}
TEMPLATE = _preference("resume_template", "classic", list(TEMPLATES))
# Dark enough on white to read in print and in a photocopy (contrast 7 to 1 or better).
ACCENTS = {"navy": "1F3864", "black": "000000", "teal": "0B4F55", "burgundy": "6B1F2A", "forest": "1F4D3A", "slate": "37474F"}
ACCENT = _preference("resume_accent", "navy", list(ACCENTS))

# ARIAL by rule, 2026-10-07. Calibri was the layout of
# record until then. It is also the face Google Docs' HTML importer falls back to, so the
# HTML delivery path, the RTF path and the .docx now all agree on the typeface.
# NO fallback stack, and this is load-bearing rather than a style preference. Google Docs'
# HTML importer resolves `font-family` by taking the family it recognises from the stack,
# so "Calibri, Arial, sans-serif" imports as ARIAL and the delivered document silently
# stops being in her typeface. Measured 2026-08-28 with a three-paragraph probe: bare
# `font-family:Calibri` round-trips as "Calibri", the stacked form round-trips as "Arial".
FONT_FALLBACK = ""

# Type sizes. NAME_PT is carried in the ops themselves (resume.mjs emits size 20 on that
# run) and is repeated here only so the gate can check the two against each other.
BODY_PT = 11
HEADING_PT = 12
META_PT = 10
NAME_PT = 20
# The name, the tagline and the contact line: the first three paragraphs of every resume.
HEADER_LINES = 3
HEADER_ALIGN = "left"

# Colours, as bare hex so both a docx RGBColor and a CSS value can be built from them.
# NAVY is the accent: the name is from when there was one. Every renderer and check reads this, so a chosen accent reaches them all.
NAVY = ACCENTS[ACCENT]
GREY = "595959"
DARKGREY = "404040"

# Vertical rhythm. Never zero a space_after: pressing Enter in a Google Doc creates a
# paragraph that inherits the current one's spacing, so a zeroed value silently jams her
# lines together the moment she edits the document (resume_layout.py's docstring).
LINE_SPACING = 1.0
BODY_AFTER_PT = 3
BODY_BEFORE_PT = 0

HEAD_BEFORE_PT = 10
HEAD_AFTER_PT = 3

ROLE_BEFORE_PT = 10
# The first role directly under a section heading takes NO space above it: the heading's own
# space-after already separates them. The candidate's own edit of a delivered doc, 2026-10-08, made standard.
FIRST_ROLE_BEFORE_PT = 0
ROLE_AFTER_PT = 1
ROLE_META_AFTER_PT = 2

BULLET_AFTER_PT = 2
BULLET_BEFORE_PT = 0
BULLET_INDENT_IN = 0.25
BULLET_HANGING_IN = 0.14

# The rule under each section heading. The .docx writes w:sz in eighths of a point, so
# RULE_EIGHTHS 6 is 0.75pt; RULE_PT is that same width for CSS.
RULE_EIGHTHS = 6
RULE_SPACE_PT = 2

# Page. Margins are FLEXIBLE by rule, 2026-10-07. The preferred margin is 18mm (51.02pt) on all
# four sides, measured from a delivered document the candidate approved. When a resume does not fit two pages at that margin without a
# block straddling a page, `render-resume.py --fit` walks MARGIN_LADDER and takes the first rung
# the layout gate passes. Never fix a fit problem with blank paragraphs: keep blocks together.
MARGIN_PREFERRED_IN = 18 / 25.4
MARGIN_TOP_IN = MARGIN_PREFERRED_IN
MARGIN_BOTTOM_IN = MARGIN_PREFERRED_IN
MARGIN_LEFT_IN = MARGIN_PREFERRED_IN
MARGIN_RIGHT_IN = MARGIN_PREFERRED_IN

# (top, right, bottom, left) in inches, tried in order. The last rung is the old narrow layout
# (0.5in top and bottom, 0.6in sides) every resume before 2026-10-07 used.
MARGIN_LADDER = [
    (MARGIN_PREFERRED_IN,) * 4,
    (0.6, 0.65, 0.6, 0.65),
    (0.5, 0.6, 0.5, 0.6),
]

PAGE_WIDTH_IN = 8.5
CONTENT_WIDTH_PT = (PAGE_WIDTH_IN - MARGIN_LEFT_IN - MARGIN_RIGHT_IN) * 72

# The chosen look, applied last, over the numbers above. A name a look sets that is not a number above is a mistake, so it stops.
for _k, _v in TEMPLATES[TEMPLATE].items():
    if _k not in globals():
        raise ValueError(f"template {TEMPLATE} sets {_k}, which resume_style.py does not define")
    globals()[_k] = _v
RULE_PT = RULE_EIGHTHS / 8.0


def header_size(index, size):
    """The size of paragraph `index`: the name takes the look's size, everything else keeps the size its own record states."""
    return NAME_PT if index == 0 and "NAME_PT" in TEMPLATES[TEMPLATE] else size


def centered(index):
    return index < HEADER_LINES and HEADER_ALIGN == "center"
