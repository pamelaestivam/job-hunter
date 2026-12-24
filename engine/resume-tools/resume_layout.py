#!/usr/bin/env python3
"""
Shared resume layout machinery. THIS IS THE LAYOUT OF RECORD (protocol item 16).

Extracted verbatim from the first resume generator (2026-08-03) so that per-req variants
share one hard-won layout implementation instead of each carrying a copy that drifts.
That generator was re-run against check-resume-layout.py after the
extraction and produced the same 2 pages with all gates passing.

Why .docx and not HTML: Google Docs' HTML import discards inline font/size CSS and
normalizes everything to Normal text (Arial 11pt), which is what blew an earlier build
to three pages. It also mishandles `page-break-inside: avoid` on a div, orphaning the
section heading on the previous page. A .docx carries explicit fonts AND the two
Word-native paragraph flags Google Docs actually honours:
    w:keepNext  -> "Keep with next"      (paragraph_format.keep_with_next)
    w:keepLines -> "Keep lines together" (paragraph_format.keep_together)
Every block below sets both, so a block can only move whole.

The keep flags are the BACKSTOP, not the mechanism. LibreOffice (and on the evidence
Google Docs) stop honouring a keepNext chain once it is several paragraphs long, so a
four-bullet role block will still strand its heading at the foot of a page with every
flag correctly set. What actually moves a block whole is ROLE_BEFORE / HEAD_BEFORE
space_before. Change those only with a re-render.

Never set space_after=0 on a body paragraph: pressing Enter in a Google Doc creates a
new paragraph that INHERITS the current one's spacing, so a zeroed paragraph silently
produces jammed-together lines the moment she edits the document.
"""
import re as _re
import sys as _sys
import zipfile as _zip
from os.path import dirname as _dirname

from docx import Document
from docx.shared import Pt, Inches, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

# The numbers live in resume_style.py, imported by BOTH this renderer and ops-to-html.py
# so a change reaches the .docx and the Google Doc together. See that module's docstring
# for the 2026-08-27 delivery this split exists to prevent repeating.
_sys.path.insert(0, _dirname(__file__))
import resume_style as S  # noqa: E402


def _rgb(hexstr):
    return RGBColor(int(hexstr[0:2], 16), int(hexstr[2:4], 16), int(hexstr[4:6], 16))


BODY = S.BODY_PT
NAVY = _rgb(S.NAVY)
GREY = _rgb(S.GREY)
DARKGREY = _rgb(S.DARKGREY)
FONT = S.FONT

BODY_AFTER = S.BODY_AFTER_PT
ROLE_BEFORE = S.ROLE_BEFORE_PT
HEAD_BEFORE = S.HEAD_BEFORE_PT


class ResumeBuilder:
    """Accumulates paragraphs into a .docx with the protocol item 16 layout rules."""

    def __init__(self, margins=None):
        self.doc = Document()

        # (top, right, bottom, left) in inches; defaults to her preferred margin. Flexible by her
        # rule (resume_style.MARGIN_LADDER), never adjusted with blank paragraphs.
        top, right, bottom, left = margins or (S.MARGIN_TOP_IN, S.MARGIN_RIGHT_IN,
                                               S.MARGIN_BOTTOM_IN, S.MARGIN_LEFT_IN)
        self.margins = (top, right, bottom, left)
        for s in self.doc.sections:
            s.top_margin = Inches(top)
            s.bottom_margin = Inches(bottom)
            s.left_margin = Inches(left)
            s.right_margin = Inches(right)

        # Normal is the style Google Docs snaps to; set it correctly at the source.
        normal = self.doc.styles["Normal"]
        normal.font.name = FONT
        normal.font.size = Pt(BODY)
        normal.paragraph_format.space_before = Pt(S.BODY_BEFORE_PT)
        normal.paragraph_format.space_after = Pt(BODY_AFTER)
        normal.paragraph_format.line_spacing = S.LINE_SPACING
        normal._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)

    # ------------------------------------------------------------ primitives

    def para(self, space_after=BODY_AFTER, space_before=S.BODY_BEFORE_PT, keep_next=False,
             justify=False, indent=None, center=False):
        p = self.doc.add_paragraph()
        pf = p.paragraph_format
        pf.space_after = Pt(space_after)
        pf.space_before = Pt(space_before)
        pf.line_spacing = S.LINE_SPACING
        pf.keep_together = True          # never split this paragraph across pages
        pf.keep_with_next = keep_next    # glue it to whatever follows
        if justify:
            p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        if center:
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        if indent is not None:
            pf.left_indent = Inches(indent)
        return p

    def run(self, p, text, bold=False, italic=False, size=BODY, color=None):
        r = p.add_run(text)
        r.bold = bold
        r.italic = italic
        r.font.name = FONT
        r.font.size = Pt(size)
        r._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
        if color is not None:
            r.font.color.rgb = color
        return r

    def rich(self, p, parts, size=BODY, color=None):
        """parts: list of (text, bold) tuples."""
        for text, bold in parts:
            self.run(p, text, bold=bold, size=size, color=color)

    # ------------------------------------------------------------ blocks

    @staticmethod
    def _bottom_border(p):
        pPr = p._p.get_or_add_pPr()
        borders = OxmlElement("w:pBdr")
        bottom = OxmlElement("w:bottom")
        bottom.set(qn("w:val"), "single")
        bottom.set(qn("w:sz"), str(S.RULE_EIGHTHS))
        bottom.set(qn("w:space"), str(S.RULE_SPACE_PT))
        bottom.set(qn("w:color"), S.NAVY)
        borders.append(bottom)
        # w:pBdr has a fixed position in the CT_PPr sequence; appending at the end
        # produces schema-invalid XML that LibreOffice (and Word) refuse to open.
        pPr.insert_element_before(
            borders,
            "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:kinsoku", "w:wordWrap",
            "w:overflowPunct", "w:topLinePunct", "w:autoSpaceDE", "w:autoSpaceDN",
            "w:bidi", "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind",
            "w:contextualSpacing", "w:mirrorIndents", "w:suppressOverlap", "w:jc",
            "w:textDirection", "w:textAlignment", "w:textboxTightWrap",
            "w:outlineLvl", "w:divId", "w:cnfStyle", "w:rPr", "w:sectPr",
            "w:pPrChange",
        )

    def heading(self, text):
        # keep_with_next is what stops a heading being orphaned at the foot of a page.
        p = self.para(space_before=HEAD_BEFORE, space_after=S.HEAD_AFTER_PT, keep_next=True)
        self.run(p, text, bold=True, size=S.HEADING_PT, color=NAVY)
        self._bottom_border(p)
        return p

    def bullet(self, parts, last=False):
        # `last` controls keep_with_next only. Spacing stays uniform so a bullet created
        # by pressing Enter inherits the same rhythm as every other bullet.
        p = self.para(indent=S.BULLET_INDENT_IN)
        p.style = self.doc.styles["List Bullet"]
        pf = p.paragraph_format
        pf.space_after = Pt(S.BULLET_AFTER_PT)
        pf.space_before = Pt(S.BULLET_BEFORE_PT)
        pf.line_spacing = S.LINE_SPACING
        pf.keep_together = True
        pf.keep_with_next = not last   # every bullet glued to the next; only the last is free
        pf.left_indent = Inches(S.BULLET_INDENT_IN)
        pf.first_line_indent = Inches(-S.BULLET_HANGING_IN)
        self.rich(p, parts)
        return p

    def role(self, company, title, meta, first=False):
        # The role title and its location line are the one place a tight gap is wanted,
        # but even here space_after stays non-zero so an Enter press does not collapse.
        p = self.para(space_before=S.FIRST_ROLE_BEFORE_PT if first else ROLE_BEFORE,
                      space_after=S.ROLE_AFTER_PT, keep_next=True)
        self.run(p, company, bold=True)
        self.run(p, " | " + title)
        m = self.para(space_after=S.ROLE_META_AFTER_PT, keep_next=True)
        self.run(m, meta, italic=True, size=S.META_PT, color=GREY)

    def line(self, parts, **kw):
        """One body paragraph built from (text, bold) parts."""
        p = self.para(**kw)
        self.rich(p, parts)
        return p

    # ------------------------------------------------------------ output

    def save(self, out):
        self.doc.save(out)
        print("saved", out)
        slim_docx(out)
        print("slimmed", out)


def _prune_styles(items):
    """
    Keep only the styles the document actually uses, plus their dependency closure.

    python-docx ships a default template carrying 164 style definitions in a 336KB
    styles.xml, of which this resume references exactly six (ListBullet, ListBullet2,
    ListBullet3, ListNumber, ListNumber2, ListNumber3, the last five only because
    numbering.xml points at them). **That bulk is what made Drive refuse the upload**
    with "Request contains an invalid argument": measured 2026-08-28, a minimal .docx
    converts to a native Google Doc fine, and so does this one once styles.xml is pruned
    from 336KB to 2.8KB, which takes the whole package from 22KB to 6.4KB.

    The closure matters and is computed, not guessed: a kept style's `basedOn`, `next` and
    `link` targets must survive too, or the package acquires exactly the dangling
    references `_assert_styles_resolve` exists to catch. That guard still runs afterwards.
    """
    st = items['word/styles.xml'].decode()
    by_id = {}
    for block in _re.findall(r'<w:style\b[^>]*>.*?</w:style>', st, _re.S):
        m = _re.search(r'w:styleId="([^"]+)"', block)
        if m:
            by_id[m.group(1)] = block

    referenced = set()
    for part in ('word/document.xml', 'word/numbering.xml'):
        if part in items:
            referenced |= set(_re.findall(
                r'w:(?:pStyle|rStyle|tblStyle|numStyleLink|styleLink) w:val="([^"]+)"',
                items[part].decode()))
    # Normal is what Google Docs snaps unstyled text to, so it is never optional.
    referenced |= {'Normal', 'DefaultParagraphFont'}

    resolved = set()
    while referenced - resolved:
        current = (referenced - resolved).pop()
        resolved.add(current)
        for dep in _re.findall(
                r'w:(?:basedOn|next|link) w:val="([^"]+)"', by_id.get(current, '')):
            if dep in by_id:
                referenced.add(dep)
    keep = referenced & set(by_id)

    def drop_unused(m):
        sid = _re.search(r'w:styleId="([^"]+)"', m.group(0))
        return m.group(0) if sid and sid.group(1) in keep else ''

    items['word/styles.xml'] = _re.sub(
        r'<w:style\b[^>]*>.*?</w:style>', drop_unused, st, flags=_re.S).encode()


_OPTIONAL_PARTS = (
    'word/theme/theme1.xml', 'word/fontTable.xml', 'word/webSettings.xml',
    'word/settings.xml', 'docProps/app.xml', 'docProps/core.xml',
    'customXml/itemProps1.xml', 'customXml/_rels/item1.xml.rels', 'customXml/item1.xml',
)
_OPTIONAL_TOKENS = ('theme', 'fontTable', 'webSettings', 'settings', 'customXml',
                    'itemProps', 'extended-properties', 'core-properties')


def _drop_optional_parts(items):
    """
    Remove the parts the document does not need, and the references to them.

    Every font, size, colour and spacing value in this resume is written explicitly on the
    run or the paragraph (that is what `resume_style.py` is for), so the theme, font table
    and settings parts carry nothing the rendering depends on: LibreOffice still lays the
    result out at two pages and Drive still converts it.

    This halves the package again, 12.6KB to 6.4KB, and that size is not cosmetic. The only
    way a .docx reaches Drive is base64 through an agent's context, and a transcription slip
    inside a deflate stream does NOT reliably fail the zip: on 2026-08-28 exactly that
    turned "market research, and quotations" into "market research operaquotations" in a
    document that unzipped cleanly and passed its CRC. Fewer bytes is fewer chances, and
    `verify-drive-delivery.py` is what actually catches it.
    """
    for part in _OPTIONAL_PARTS:
        items.pop(part, None)
    pattern = '|'.join(_OPTIONAL_TOKENS)
    for rel in ('_rels/.rels', 'word/_rels/document.xml.rels'):
        if rel in items:
            items[rel] = _re.sub(
                r'<Relationship[^>]*(?:%s)[^>]*/>' % pattern, '',
                items[rel].decode()).encode()
    ct = items['[Content_Types].xml'].decode()
    ct = _re.sub(r'<Override[^>]*(?:%s)[^>]*/>' % pattern, '', ct)
    items['[Content_Types].xml'] = ct.encode()


def slim_docx(path):
    """
    Shrink the package so Drive's importer will convert it to a native Google Doc.

    History, because this function has been wrong twice in opposite directions. It first
    stripped docProps, fontTable, webSettings, theme and customXml, and Drive answered
    "Request contains an invalid argument"; the comment then said to keep them, and it was
    right that stripping them was not the fix. It also once pruned <w:style> elements
    carelessly and left dangling references, same error message, which is why
    `_assert_styles_resolve` exists.

    What was never tried until 2026-08-28 was pruning styles CORRECTLY, over the dependency
    closure. That is the actual fix: a minimal .docx converts fine, and so does this one
    once the 336KB default style table is cut to the six styles the document uses.
    """
    zin = _zip.ZipFile(path)
    items = {n: zin.read(n) for n in zin.namelist()}
    zin.close()
    for d in ('word/stylesWithEffects.xml', 'docProps/thumbnail.jpeg'):
        items.pop(d, None)
    _prune_styles(items)
    _drop_optional_parts(items)
    # Never prune <w:style> elements. numbering.xml references ListBullet2,
    # ListBullet3, ListNumber, ListNumber2 and ListNumber3, so dropping the style
    # definitions leaves dangling w:pStyle references. Word and LibreOffice tolerate
    # that; Drive's importer does not, and answers "Request contains an invalid
    # argument" with no hint at which part is wrong. Measured 2026-08-18.
    st = items['word/styles.xml'].decode()
    st = _re.sub(r'<w:latentStyles.*?</w:latentStyles>', '', st, flags=_re.S)
    st = _re.sub(r'<w:latentStyles[^>]*/>', '', st)
    items['word/styles.xml'] = st.encode()
    for rel in ('_rels/.rels', 'word/_rels/document.xml.rels'):
        r = items[rel].decode()
        items[rel] = _re.sub(
            r'<Relationship[^>]*(stylesWithEffects|thumbnail)[^>]*/>', '', r).encode()
    ct = items['[Content_Types].xml'].decode()
    ct = _re.sub(r'<Override[^>]*stylesWithEffects[^>]*/>', '', ct)
    ct = _re.sub(r'<Default[^>]*Extension="jpeg"[^>]*/>', '', ct)
    items['[Content_Types].xml'] = ct.encode()
    _assert_styles_resolve(items)
    zo = _zip.ZipFile(path, 'w', _zip.ZIP_DEFLATED, compresslevel=9)
    for n, d in items.items():
        zo.writestr(n, d)
    zo.close()


def _assert_styles_resolve(items):
    """
    The probe for the failure above: every style the document and the numbering
    definitions reference must still be defined in styles.xml. Drive answers a
    dangling reference with "Request contains an invalid argument" and names
    nothing, so the package has to be checked here, where the cause is visible.
    """
    defined = set(_re.findall(
        r'w:styleId="([^"]+)"', items['word/styles.xml'].decode()))
    referenced = set()
    for part in ('word/document.xml', 'word/numbering.xml'):
        if part not in items:
            continue
        referenced |= set(_re.findall(
            r'w:(?:pStyle|rStyle|tblStyle|numStyleLink|styleLink) w:val="([^"]+)"',
            items[part].decode()))
    missing = sorted(referenced - defined)
    if missing:
        raise ValueError(
            'slim_docx left %d dangling style reference(s): %s. '
            'Drive rejects the package with "Request contains an invalid '
            'argument". Keep the <w:style> definitions.'
            % (len(missing), ', '.join(missing)))
