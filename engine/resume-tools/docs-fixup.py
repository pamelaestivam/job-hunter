#!/usr/bin/env python3
"""
docs-fixup.py <read_doc.json> [--layout=applications/<dir>/layout.json] [--out=requests.json]

Turns the Google Doc that Drive's importer made from a resume upload into the layout of record,
by producing the exact `update_doc` (Docs connector, documents.batchUpdate) requests to send.

## Why this exists

Measured 2026-10-06 and 2026-10-07 against the candidate's own hand-corrected docs:

1. **Heading rules.** Drive's HTML and RTF importers both turn the navy bottom border on each
   section heading into a separate default-gray horizontal-rule object at the start of the next
   paragraph, inset and floating below a gap. Hers is a real paragraph border: navy 1F3864,
   0.75pt, solid, 2pt padding. Only the Docs API (or the Docs editor) can set that.
2. **Font.** Arial, by her rule of 2026-10-07. An RTF import keeps whatever the font table names;
   an HTML import falls back to Arial. Setting it explicitly removes the dependency on either.
3. **Margins.** Flexible, by her rule. The ones the layout gate approved are in layout.json.
4. **Keeping blocks together.** She once pushed a block to the next page with blank paragraphs;
   the standard is keep-with-next on every line of a role block but the last, keep-lines-together on every bullet, and no blank
   paragraphs anywhere.

## How to use

    read_doc(documentId)                       -> saved JSON file (it is large)
    python3 docs-fixup.py <that file> --layout=applications/<dir>/layout.json --out=req.json
    update_doc(documentId, requests=<req.json requests>, writeControl=<req.json writeControl>)

Then export the PDF and verify: `pdffonts` shows only Arial (plus the bullet glyph's face), the
rules measure navy and full text width, two pages, nothing straddles a page.

Requests are ordered so that no index goes stale: every style update first (they never move
text), then every deletion from the highest index to the lowest.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import resume_style as S  # noqa: E402

HEADINGS = {"SUMMARY", "CORE SKILLS", "PROFESSIONAL EXPERIENCE", "EXPERIENCE", "ADDITIONAL EXPERIENCE",
            "EDUCATION", "CONTINUING EDUCATION", "CERTIFICATIONS", "LANGUAGES"}


def _rgb(hex6):
    return {"red": int(hex6[0:2], 16) / 255, "green": int(hex6[2:4], 16) / 255, "blue": int(hex6[4:6], 16) / 255}


def _pt(x):
    return {"magnitude": x, "unit": "PT"}


def _text(p):
    return "".join(e.get("textRun", {}).get("content", "") for e in p["elements"])


def _is_meta(p):
    """The italic grey location-and-dates line under a role."""
    runs = [e["textRun"] for e in p["elements"] if "textRun" in e and e["textRun"]["content"].strip()]
    return bool(runs) and all(r.get("textStyle", {}).get("italic") for r in runs)


def build(doc, layout=None):
    tab = doc["tabs"][0]
    tab_id = tab["tabProperties"]["tabId"]
    body = tab["documentTab"]["body"]["content"]
    paras = [el for el in body if "paragraph" in el]
    end = body[-1]["endIndex"]

    styles, deletes, rules = [], [], 0
    rng = lambda a, b: {"startIndex": a, "endIndex": b, "tabId": tab_id}

    # 1. Font, over the whole body.
    styles.append({"updateTextStyle": {"range": rng(1, end - 1),
                                       "textStyle": {"weightedFontFamily": {"fontFamily": S.FONT}},
                                       "fields": "weightedFontFamily"}})
    # Setting weightedFontFamily over a range CLEARS `bold` on every run in it (measured
    # 2026-10-07: every bold run in one delivered document read bold=None after this request,
    # bold=True before). So every run that was bold is re-asserted right after.
    for el in body:
        for e in el.get("paragraph", {}).get("elements", []):
            tr = e.get("textRun")
            if tr and tr.get("textStyle", {}).get("bold") and tr["content"].strip():
                styles.append({"updateTextStyle": {"range": rng(e["startIndex"], e["endIndex"]),
                                                   "textStyle": {"bold": True}, "fields": "bold"}})

    # 2. Margins, from the layout the gate approved.
    if layout:
        m = layout.get("margins_in", {})
        doc_style, fields = {}, []
        for side, key in (("top", "marginTop"), ("right", "marginRight"), ("bottom", "marginBottom"),
                          ("left", "marginLeft")):
            if side in m:
                doc_style[key] = _pt(round(m[side] * 72, 4))
                fields.append(key)
        if fields:
            styles.append({"updateDocumentStyle": {"tabId": tab_id, "documentStyle": doc_style,
                                                   "fields": ",".join(fields)}})

    border = {"color": {"color": {"rgbColor": _rgb(S.NAVY)}}, "width": _pt(S.RULE_PT),
              "padding": _pt(S.RULE_SPACE_PT), "dashStyle": "SOLID"}

    for i, el in enumerate(paras):
        p = el["paragraph"]
        txt = _text(p).strip()
        nxt = paras[i + 1]["paragraph"] if i + 1 < len(paras) else None

        # Drive's horizontal-rule objects: delete each one (it is one index wide).
        for e in p["elements"]:
            if "horizontalRule" in e:
                deletes.append((e["startIndex"], e["endIndex"]))
                rules += 1

        # Blank paragraphs, never the last one in the body (Docs keeps that one).
        only_text = all("textRun" in e or "horizontalRule" in e for e in p["elements"])
        if not txt and only_text and i + 1 < len(paras) and not any("horizontalRule" in e for e in p["elements"]):
            deletes.append((el["startIndex"], el["endIndex"]))
            continue

        if txt in HEADINGS:
            styles.append({"updateParagraphStyle": {"range": rng(el["startIndex"], el["endIndex"]),
                                                    "paragraphStyle": {"borderBottom": border,
                                                                       "keepWithNext": True,
                                                                       "keepLinesTogether": True},
                                                    "fields": "borderBottom,keepWithNext,keepLinesTogether"}})
            continue

        # Role blocks: the role line and its meta line glue to what follows; every bullet but
        # the last in a run of bullets glues to the next bullet.
        is_role = nxt is not None and _is_meta(nxt) and " | " in txt
        prev_txt = _text(paras[i - 1]["paragraph"]).strip() if i > 0 else ""
        if is_role and prev_txt in HEADINGS:
            # Her standard, 2026-10-08: the first role under a heading takes no space above it.
            styles.append({"updateParagraphStyle": {"range": rng(el["startIndex"], el["endIndex"]),
                                                    "paragraphStyle": {"spaceAbove": _pt(S.FIRST_ROLE_BEFORE_PT)},
                                                    "fields": "spaceAbove"}})
        is_meta = _is_meta(p) and nxt is not None and "bullet" in nxt
        is_inner_bullet = "bullet" in p and nxt is not None and "bullet" in nxt
        if is_role or is_meta or is_inner_bullet:
            styles.append({"updateParagraphStyle": {"range": rng(el["startIndex"], el["endIndex"]),
                                                    "paragraphStyle": {"keepWithNext": True,
                                                                       "keepLinesTogether": True},
                                                    "fields": "keepWithNext,keepLinesTogether"}})
        elif "bullet" in p:
            # The last bullet of a run does not glue to the next role, but it is still an
            # atomic block: without this a two-line last bullet split across a page break
            # (measured 2026-10-10 on the last bullet of a role).
            styles.append({"updateParagraphStyle": {"range": rng(el["startIndex"], el["endIndex"]),
                                                    "paragraphStyle": {"keepLinesTogether": True},
                                                    "fields": "keepLinesTogether"}})
        if is_meta:
            styles.append({"updateParagraphStyle": {"range": rng(el["startIndex"], el["endIndex"]),
                                                    "paragraphStyle": {"spaceBelow": _pt(S.ROLE_META_AFTER_PT)},
                                                    "fields": "spaceBelow"}})

    deletes = sorted(set(deletes), reverse=True)
    reqs = styles + [{"deleteContentRange": {"range": rng(a, b)}} for a, b in deletes]
    return {"requests": reqs, "writeControl": {"requiredRevisionId": doc["revisionId"]},
            "summary": {"style_updates": len(styles), "deletions": len(deletes),
                        "rules_removed": rules, "blank_paragraphs_removed": len(deletes) - rules}}


def main(argv):
    if not argv:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    with open(argv[0], encoding="utf-8") as fh:
        raw = json.load(fh)
    doc = raw.get("content", raw)
    layout, out = None, None
    for a in argv[1:]:
        if a.startswith("--layout="):
            with open(a[len("--layout="):], encoding="utf-8") as fh:
                layout = json.load(fh)
        elif a.startswith("--out="):
            out = a[len("--out="):]
    result = build(doc, layout)
    text = json.dumps(result, indent=1, ensure_ascii=False)
    if out:
        with open(out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
        print(f"wrote {out}: {result['summary']}")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
