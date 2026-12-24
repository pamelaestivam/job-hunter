#!/usr/bin/env python3
"""
ops-to-docs-requests.py <resume.json> --layout=<layout.json> --out-dir=<dir> [--check-text=<resume.txt>] [--reset-from=<read_doc.json>] [--max-chars=6500]
ops-to-docs-requests.py <resume.json> --layout=<layout.json> --verify=<read_doc.json>
ops-to-docs-requests.py <resume.json> --layout=<layout.json> --repair=<read_doc.json> --out-dir=<dir>
ops-to-docs-requests.py <resume.json> --layout=<layout.json> --selftest

Builds a resume as a native Google Doc through the Docs API alone, from the SAME ops resume.mjs emitted.
No file is uploaded, so there is nothing to transcribe but readable JSON.

## Why this exists

Every other delivery path hands Drive a FILE: the .docx as base64 (`/jd` step 7), or the HTML from
ops-to-html.py. The base64 route needs a session to reproduce about 9,000 random characters inside one tool
call. On 2026-10-30 one resume failed five uploads in a row for that reason alone
(`drive-docx-base64-transcription` in the work ledger); the file itself was fine. The HTML route turns each
heading's rule into a separate gray line floating below it (TECH-DEBT.md `html-importer-floats-heading-rules`).

This path avoids both: `create_file` makes an EMPTY native Google Doc (no content, nothing to convert), then
`update_doc` (documents.batchUpdate) writes the text and sets every style, with a real paragraph border under
each heading, which is the property only the Docs API can set.

The whole ladder (this route, its recovery steps, and what to do when it is unavailable) is
engine/resume-tools/DELIVERY.md. `--out-dir` also writes PLAN.md there: the exact steps for THIS resume.

## How to use (a session)

    1. create_file(title, parentId=<drive.folder_id>, mimeType application/vnd.google-apps.document)   -> docId
    2. python3 ops-to-docs-requests.py applications/<dir>/resume.json --layout=applications/<dir>/layout.json \\
           --check-text=applications/<dir>/resume.txt --out-dir=<scratch>/req
       writes PLAN.md and chunk-01.json ... chunk-NN.json. Each chunk is one update_doc call, sent IN ORDER.
    3. update_doc(docId, requests=<chunk-01.json requests>), then chunk-02 ... (cat the file, send it verbatim).
    4. read_doc(docId) -> saved JSON; then
       python3 ops-to-docs-requests.py applications/<dir>/resume.json --layout=... --verify=<saved read_doc json>
       Exit 0 means the paragraph text, every run's bold/italic/size/colour/font, the spacing, the bullets, the
       heading rules and the margins in the REAL document equal what the ops asked for.
    5. Then the usual checks: export PDF -> verify-drive-rules.py, verify-resume-pdf.py, resume-shots.py.

## Recovery, so a half-built or mistyped document never ends the job

    --verify names the paragraph and the property that is wrong, and exits 1.
    --repair=<read_doc.json>  re-emits ONLY the style requests for the paragraphs that came out wrong
        (chunk-repair.json, clipped to those paragraphs). Exit 0 = nothing to repair or a repair file written.
        Exit 3 = the TEXT differs (a mistyped insertText, a missing paragraph): a style repair cannot fix that.
    --reset-from=<read_doc.json>  adds chunk-00-reset.json: it empties the Doc (and clears the leftover paragraph's
        borders, bullets, indents and keep flags), so the Doc is again exactly what create_file made and
        chunk-01 ... chunk-NN can be sent again from the start. Reset + replay is the universal repair, and it is
        also how an EXISTING Doc is updated when the resume text changes.

## What is reused and what is not

The heading rules, keep-with-next / keep-lines-together on role blocks and bullets, the first-role spacing and
the meta-line spacing are NOT re-implemented: they are produced by `docs-fixup.py`'s own `build()`, fed a model
of the document this file creates. So the layout rules her docs follow live in one place. This file only adds
what docs-fixup assumes already exists (the text, the run styles, the bullets, the paragraph rhythm), and drops
docs-fixup's own "font over the whole body, then re-assert bold" pair, because here the font is set FIRST and
bold afterwards, which makes the reset irrelevant.

Every number comes from resume_style.py. No literal size, colour or spacing is written in this file.

`--selftest` applies the generated requests to an in-memory model of the Docs API (insertText, deleteContentRange,
updateTextStyle, updateParagraphStyle, createParagraphBullets, deleteParagraphBullets, updateDocumentStyle) and runs
--verify on the result, so an index that drifts, a field that is never set or an ordering mistake (bullet indents
before the bullets exist) fails offline, before any session sends anything. The same model proves reset + replay
and --repair.
"""
import copy
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import resume_style as S  # noqa: E402

COLORS = {"navy": S.NAVY, "grey": S.GREY, "darkgrey": S.DARKGREY}
BLACK = "000000"
PAGE_HEIGHT_IN = 11.0  # US Letter; resume_style.py carries only the width.
BULLET_PRESET = "BULLET_DISC_CIRCLE_SQUARE"
FIRST_TAB_ID = "t.0"  # the id the API gives the first tab of every document
LADDER_DOC = "engine/resume-tools/DELIVERY.md"


def doc_naming(root=None):
    """How the client names a delivered resume: data/config.json drive.naming, else a neutral form. Never a name typed in here."""
    path = os.path.join(root or os.path.join(HERE, "..", ".."), "data", "config.json")
    try:
        with open(path, encoding="utf-8") as fh:
            naming = (json.load(fh).get("drive") or {}).get("naming")
    except (OSError, ValueError):
        naming = None
    return naming or "<Candidate> - <Role> - <Company> - <YYYY-MM-DD>"


def _rgb(hex6):
    return {"red": int(hex6[0:2], 16) / 255, "green": int(hex6[2:4], 16) / 255, "blue": int(hex6[4:6], 16) / 255}


def _pt(x):
    return {"magnitude": x, "unit": "PT"}


# ---------------------------------------------------------------------------------------------------------
# The model: the paragraphs the ops draw, with their runs and rhythm. One definition for build, verify, test.
# ---------------------------------------------------------------------------------------------------------

def _run(text, bold=False, italic=False, size=None, color=None):
    return {"text": text, "bold": bool(bold), "italic": bool(italic),
            "size": S.BODY_PT if size is None else size, "color": color}


def _para(kind, runs, before, after, **extra):
    p = {"kind": kind, "runs": runs, "before": before, "after": after, "keep_next": False,
         "justify": False, "center": False, "indent": None}
    p.update(extra)
    p["text"] = "".join(r["text"] for r in runs)
    return p


def model(ops):
    """Mirror of render-resume.py's emit(): one entry per paragraph the .docx would hold."""
    paras, prev = [], None
    for i, op in enumerate(ops):
        kind = op.get("op")
        first_under_heading = prev == "heading"
        prev = kind
        if kind == "heading":
            paras.append(_para("heading", [_run(op["text"], bold=True, size=S.HEADING_PT, color=S.NAVY)],
                               S.HEAD_BEFORE_PT, S.HEAD_AFTER_PT))
        elif kind == "role":
            before = S.FIRST_ROLE_BEFORE_PT if first_under_heading else S.ROLE_BEFORE_PT
            paras.append(_para("role", [_run(op["company"], bold=True), _run(" | " + op["title"])],
                               before, S.ROLE_AFTER_PT))
            paras.append(_para("meta", [_run(op["meta"], italic=True, size=S.META_PT, color=S.GREY)],
                               S.BODY_BEFORE_PT, S.ROLE_META_AFTER_PT))
        elif kind == "bullet":
            paras.append(_para("bullet", [_run(t, bold=b) for t, b in op["parts"]],
                               S.BULLET_BEFORE_PT, S.BULLET_AFTER_PT))
        elif kind == "para":
            runs = [_run(r["text"], bold=r.get("bold"), italic=r.get("italic"),
                         size=S.header_size(i, r.get("size", S.BODY_PT)), color=COLORS.get(r.get("color")))
                    for r in op["runs"]]
            paras.append(_para("para", runs, op.get("space_before", S.BODY_BEFORE_PT),
                               op.get("space_after", S.BODY_AFTER_PT),
                               keep_next=bool(op.get("keep_next")), justify=bool(op.get("justify")),
                               center=S.centered(i), indent=op.get("indent")))
        else:
            raise SystemExit(f"ops-to-docs-requests.py does not know the op {kind!r}; "
                             f"teach this file (and render-resume.py, ops-to-html.py) to draw it.")
    pos = 1
    for p in paras:
        if not p["text"].strip():
            raise SystemExit("an empty paragraph in the ops: blank paragraphs are never allowed (resume standard)")
        if any(ord(c) > 0xFFFF for c in p["text"]):
            raise SystemExit("this tool counts one index per character, and this resume has a character outside the "
                             "Basic Multilingual Plane (an emoji or a rare symbol), which Docs counts as two. Take rung 2 of "
                             f"{LADDER_DOC} (the .docx upload), or add UTF-16 counting here first")
        p["start"], p["end"] = pos, pos + len(p["text"]) + 1  # end includes the paragraph's newline
        off = 0
        for r in p["runs"]:
            r["start"], r["end"] = p["start"] + off, p["start"] + off + len(r["text"])
            off += len(r["text"])
        pos = p["end"]
    return paras


def joined_text(paras):
    return "\n".join(p["text"] for p in paras)


# ---------------------------------------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------------------------------------

def _docs_fixup():
    spec = importlib.util.spec_from_file_location("docs_fixup", os.path.join(HERE, "docs-fixup.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def tab_id_of(doc):
    """The first tab's real id (a Doc someone added a tab in front of does not start at t.0); t.0 for a new Doc."""
    doc = doc.get("content", doc)
    return doc["tabs"][0].get("tabProperties", {}).get("tabId") or FIRST_TAB_ID


def _synthetic_doc(paras, tab_id=FIRST_TAB_ID):
    """The document this file creates, in the shape read_doc returns, so docs-fixup.build() can read it."""
    content = [{"endIndex": 1, "sectionBreak": {}}]
    for p in paras:
        elems = []
        for i, r in enumerate(p["runs"]):
            text = r["text"] + ("\n" if i == len(p["runs"]) - 1 else "")
            style = {}
            if r["bold"]:
                style["bold"] = True
            if r["italic"]:
                style["italic"] = True
            elems.append({"startIndex": r["start"], "endIndex": r["start"] + len(text), "textRun": {"content": text, "textStyle": style}})
        para = {"elements": elems}
        if p["kind"] == "bullet":
            para["bullet"] = {}
        content.append({"startIndex": p["start"], "endIndex": p["end"], "paragraph": para})
    return {"revisionId": "synthetic", "tabs": [{"tabProperties": {"tabId": tab_id},
                                                  "documentTab": {"body": {"content": content}}}]}


def build(paras, layout, tab_id=FIRST_TAB_ID):
    rng = lambda a, b: {"startIndex": a, "endIndex": b, "tabId": tab_id}
    total = len(joined_text(paras))
    end = 1 + total  # first index past the last character of the last paragraph's text
    reqs = []

    # 1. Page, then the text.
    reqs.append({"updateDocumentStyle": {"tabId": tab_id, "documentStyle": {
        "pageSize": {"width": _pt(round(S.PAGE_WIDTH_IN * 72, 4)), "height": _pt(round(PAGE_HEIGHT_IN * 72, 4))}},
        "fields": "pageSize"}})
    reqs.append({"insertText": {"location": {"index": 1, "tabId": tab_id}, "text": joined_text(paras)}})

    # 2. The base text and paragraph style over everything (Arial, body size, black, plain, single spacing,
    #    no spacing). Set BEFORE any bold: weightedFontFamily clears bold on a range it covers.
    reqs.append({"updateTextStyle": {"range": rng(1, end), "textStyle": {
        "weightedFontFamily": {"fontFamily": S.FONT}, "fontSize": _pt(S.BODY_PT), "bold": False, "italic": False,
        "foregroundColor": {"color": {"rgbColor": _rgb(BLACK)}}},
        "fields": "weightedFontFamily,fontSize,bold,italic,foregroundColor"}})
    reqs.append({"updateParagraphStyle": {"range": rng(1, end + 1), "paragraphStyle": {
        "namedStyleType": "NORMAL_TEXT", "lineSpacing": S.LINE_SPACING * 100, "alignment": "START",
        "spaceAbove": _pt(0), "spaceBelow": _pt(0)},
        "fields": "namedStyleType,lineSpacing,alignment,spaceAbove,spaceBelow"}})

    # 3. Each paragraph's rhythm.
    for p in paras:
        ps, fields = {"spaceAbove": _pt(p["before"]), "spaceBelow": _pt(p["after"])}, ["spaceAbove", "spaceBelow"]
        if p["justify"]:
            ps["alignment"] = "JUSTIFIED"
            fields.append("alignment")
        elif p["center"]:
            ps["alignment"] = "CENTER"
            fields.append("alignment")
        if p["indent"]:
            ps["indentStart"] = _pt(round(p["indent"] * 72, 4))
            fields.append("indentStart")
        if p["keep_next"]:
            ps["keepWithNext"] = True
            fields.append("keepWithNext")
        reqs.append({"updateParagraphStyle": {"range": rng(p["start"], p["end"]), "paragraphStyle": ps,
                                              "fields": ",".join(fields)}})

    # 4. Each run's deviation from the base (bold, italic, size, colour).
    for p in paras:
        for r in p["runs"]:
            ts, fields = {}, []
            if r["bold"]:
                ts["bold"] = True
                fields.append("bold")
            if r["italic"]:
                ts["italic"] = True
                fields.append("italic")
            if r["size"] != S.BODY_PT:
                ts["fontSize"] = _pt(r["size"])
                fields.append("fontSize")
            if r["color"]:
                ts["foregroundColor"] = {"color": {"rgbColor": _rgb(r["color"])}}
                fields.append("foregroundColor")
            if fields:
                reqs.append({"updateTextStyle": {"range": rng(r["start"], r["end"]), "textStyle": ts,
                                                 "fields": ",".join(fields)}})

    # 5. Bullets (one list per consecutive run of bullet paragraphs), THEN their hanging indent: the bullet
    #    request sets its own nesting indent, so the indent must come after it.
    i = 0
    groups = []
    while i < len(paras):
        if paras[i]["kind"] == "bullet":
            j = i
            while j + 1 < len(paras) and paras[j + 1]["kind"] == "bullet":
                j += 1
            groups.append((paras[i]["start"], paras[j]["end"]))
            i = j + 1
        else:
            i += 1
    for a, b in groups:
        reqs.append({"createParagraphBullets": {"range": rng(a, b), "bulletPreset": BULLET_PRESET}})
    for a, b in groups:
        reqs.append({"updateParagraphStyle": {"range": rng(a, b), "paragraphStyle": {
            "indentStart": _pt(round(S.BULLET_INDENT_IN * 72, 4)),
            "indentFirstLine": _pt(round((S.BULLET_INDENT_IN - S.BULLET_HANGING_IN) * 72, 4))},
            "fields": "indentStart,indentFirstLine"}})

    # 6. docs-fixup's layout rules, produced by docs-fixup itself from a model of this document.
    #    Its font reset and bold re-assert are dropped (see the module docstring); its margins, heading rules,
    #    keep-with-next and spacing are kept. It must find nothing to delete: there are no importer artifacts.
    fix = _docs_fixup().build(_synthetic_doc(paras, tab_id), layout)
    if fix["summary"]["deletions"]:
        raise SystemExit(f"docs-fixup wants to delete content from a document we just wrote: {fix['summary']}")
    for r in fix["requests"]:
        u = r.get("updateTextStyle")
        if u and u["fields"] in ("weightedFontFamily", "bold"):
            continue
        reqs.append(r)
    return reqs


def chunk(reqs, max_chars):
    """Split into update_doc calls. Order is preserved; styles never move text, only the first call inserts."""
    out, cur, size = [], [], 0
    for r in reqs:
        n = len(json.dumps(r, separators=(",", ":"), ensure_ascii=False))
        if cur and size + n > max_chars and "insertText" not in r:
            out.append(cur)
            cur, size = [], 0
        cur.append(r)
        size += n
    if cur:
        out.append(cur)
    return out


# ---------------------------------------------------------------------------------------------------------
# Verify: the real document (read_doc JSON) against the model
# ---------------------------------------------------------------------------------------------------------

def _hex(c):
    rgb = (c or {}).get("color", {}).get("rgbColor", {})
    if not rgb:
        return None
    return "".join(f"{round(rgb.get(k, 0) * 255):02X}" for k in ("red", "green", "blue"))


def _mag(d):
    return (d or {}).get("magnitude", 0)


def verify_detail(doc, paras, layout):
    """Every difference between the real document and the ops, as {idx, kind, msg}.

    idx is the 0-based paragraph (None for the whole document). kind is one of: count, text, bullet-missing,
    bullet-unexpected, style, doc. --repair can fix style, bullet-* and doc; count and text need reset + replay.
    """
    doc = doc.get("content", doc)
    tab = doc["tabs"][0]["documentTab"]
    body = tab["body"]["content"]
    dparas = [el for el in body if "paragraph" in el]
    out = []

    def bad(msg, idx=None, kind="style"):
        out.append({"idx": idx, "kind": kind, "msg": msg})

    # Docs OMITS a run's style when it equals the document's NORMAL_TEXT style (a plain Arial 11 black run reads
    # back as {}), so a run's effective style is that default overlaid with what the run states. Measured on the
    # first real document built this way (2026-10-30): every run read back with no font, and all of them were Arial.
    default_ts = {}
    for st in tab.get("namedStyles", {}).get("styles", []):
        if st.get("namedStyleType") == "NORMAL_TEXT":
            default_ts = st.get("textStyle", {})

    if len(dparas) != len(paras):
        bad(f"the document has {len(dparas)} paragraphs, the ops draw {len(paras)}", None, "count")
    for i, (mp, dp) in enumerate(zip(paras, dparas)):
        label = f"paragraph {i + 1} ({mp['text'][:40]!r})"
        p = dp["paragraph"]
        text = "".join(e.get("textRun", {}).get("content", "") for e in p["elements"])
        if text.rstrip("\n") != mp["text"]:
            bad(f"{label}: text differs; document has {text.rstrip(chr(10))[:80]!r}", i, "text")
            continue
        ps = p.get("paragraphStyle", {})
        if abs(_mag(ps.get("spaceAbove")) - mp["before"]) > 0.01:
            bad(f"{label}: space above {_mag(ps.get('spaceAbove'))}pt, expected {mp['before']}pt", i)
        if abs(_mag(ps.get("spaceBelow")) - mp["after"]) > 0.01:
            bad(f"{label}: space below {_mag(ps.get('spaceBelow'))}pt, expected {mp['after']}pt", i)
        if abs(ps.get("lineSpacing", S.LINE_SPACING * 100) - S.LINE_SPACING * 100) > 0.01:
            bad(f"{label}: line spacing {ps.get('lineSpacing')}, expected {S.LINE_SPACING * 100}", i)
        if mp["justify"] != (ps.get("alignment") == "JUSTIFIED"):
            bad(f"{label}: justification does not match the ops", i)
        if mp["center"] != (ps.get("alignment") == "CENTER"):
            bad(f"{label}: {'not centred' if mp['center'] else 'centred'}, which is not the chosen look", i)
        if mp["kind"] == "bullet" and "bullet" not in p:
            bad(f"{label}: bullet missing", i, "bullet-missing")
        elif mp["kind"] != "bullet" and "bullet" in p:
            bad(f"{label}: bullet unexpected", i, "bullet-unexpected")
        if mp["kind"] == "bullet":
            want_left, want_first = round(S.BULLET_INDENT_IN * 72, 2), round((S.BULLET_INDENT_IN - S.BULLET_HANGING_IN) * 72, 2)
            if abs(_mag(ps.get("indentStart")) - want_left) > 0.05 or abs(_mag(ps.get("indentFirstLine")) - want_first) > 0.05:
                bad(f"{label}: bullet indent {_mag(ps.get('indentStart'))}/{_mag(ps.get('indentFirstLine'))}pt, "
                    f"expected {want_left}/{want_first}pt", i)
        if mp["kind"] == "heading":
            bb = ps.get("borderBottom") or {}
            if (_hex(bb.get("color")) != S.NAVY.upper() or abs(_mag(bb.get("width")) - S.RULE_PT) > 0.05
                    or abs(_mag(bb.get("padding")) - S.RULE_SPACE_PT) > 0.05):
                bad(f"{label}: heading rule is {bb or 'missing'}, expected {S.ACCENT} {S.RULE_PT}pt padding {S.RULE_SPACE_PT}pt", i)
            if not ps.get("keepWithNext"):
                bad(f"{label}: heading does not keep with next", i)
        if mp["kind"] != "heading" and _mag((ps.get("borderBottom") or {}).get("width")) > 0:
            bad(f"{label}: unexpected border", i, "border-unexpected")
        if mp["kind"] != "bullet":
            want_left = round(mp["indent"] * 72, 2) if mp["indent"] else 0
            if abs(_mag(ps.get("indentStart")) - want_left) > 0.05 or abs(_mag(ps.get("indentFirstLine"))) > 0.05:
                bad(f"{label}: indent {_mag(ps.get('indentStart'))}/{_mag(ps.get('indentFirstLine'))}pt, expected {want_left}/0pt", i, "indent-unexpected")
        # Runs: every document element overlapping a model run must carry that run's style.
        for r in mp["runs"]:
            for e in p["elements"]:
                tr = e.get("textRun")
                if not tr or e["endIndex"] <= r["start"] or e["startIndex"] >= r["end"]:
                    continue
                ts = {**default_ts, **tr.get("textStyle", {})}
                what = f"{label} run {r['text'][:30]!r}"
                if bool(ts.get("bold")) != r["bold"]:
                    bad(f"{what}: bold is {bool(ts.get('bold'))}, expected {r['bold']}", i)
                if bool(ts.get("italic")) != r["italic"]:
                    bad(f"{what}: italic is {bool(ts.get('italic'))}, expected {r['italic']}", i)
                size = _mag(ts.get("fontSize")) or S.BODY_PT
                if abs(size - r["size"]) > 0.01:
                    bad(f"{what}: size {size}pt, expected {r['size']}pt", i)
                fam = (ts.get("weightedFontFamily") or {}).get("fontFamily")
                if fam != S.FONT:
                    bad(f"{what}: font {fam!r}, expected {S.FONT!r}", i)
                col = _hex(ts.get("foregroundColor")) or BLACK
                if col.upper() != (r["color"] or BLACK).upper():
                    bad(f"{what}: colour #{col}, expected #{(r['color'] or BLACK)}", i)
    ds = tab.get("documentStyle", {})
    m = layout.get("margins_in", {}) if layout else {}
    for side, key in (("top", "marginTop"), ("right", "marginRight"), ("bottom", "marginBottom"), ("left", "marginLeft")):
        if side in m and abs(_mag(ds.get(key)) - m[side] * 72) > 0.5:
            bad(f"margin {side} is {_mag(ds.get(key))}pt, expected {round(m[side] * 72, 2)}pt", None, "doc")
    return out


def verify(doc, paras, layout):
    """The messages only (the original interface)."""
    return [d["msg"] for d in verify_detail(doc, paras, layout)]


# ---------------------------------------------------------------------------------------------------------
# Recovery: reset (empty the Doc so the chunks can be replayed) and repair (only the paragraphs that are wrong)
# ---------------------------------------------------------------------------------------------------------

def reset_requests(doc):
    """Requests that return a built Doc to exactly what create_file made: one empty paragraph, no leftovers."""
    doc = doc.get("content", doc)
    body = doc["tabs"][0]["documentTab"]["body"]["content"]
    end = body[-1]["endIndex"]
    last = next((el for el in reversed(body) if "paragraph" in el), None)
    tab_id = tab_id_of(doc)
    rng = lambda a, b: {"startIndex": a, "endIndex": b, "tabId": tab_id}
    reqs = []
    if end - 1 > 1:
        reqs.append({"deleteContentRange": {"range": rng(1, end - 1)}})
    if last is not None and "bullet" in last["paragraph"]:
        reqs.append({"deleteParagraphBullets": {"range": rng(1, 2)}})
    # Whatever paragraph survives the delete keeps its old paragraph style; clear everything this tool sets.
    reqs.append({"updateParagraphStyle": {"range": rng(1, 2), "paragraphStyle": {},
                                          "fields": "borderBottom,keepWithNext,keepLinesTogether,indentStart,"
                                                    "indentFirstLine,alignment,spaceAbove,spaceBelow"}})
    return reqs


def repair_requests(doc, paras, reqs, layout):
    """Style requests for ONLY the paragraphs that differ from the ops, clipped to those paragraphs.

    Returns (requests, advice). requests is None when the text itself differs: a style repair cannot fix that,
    and advice says to reset and replay.
    """
    details = verify_detail(doc, paras, layout)
    tab_id = tab_id_of(doc)
    if any(d["kind"] in ("count", "text") for d in details):
        first = next(d for d in details if d["kind"] in ("count", "text"))
        return None, f"the text differs ({first['msg']}); run --reset-from and send every chunk again"
    bad = {d["idx"] for d in details if d["idx"] is not None}
    need_bullets = {d["idx"] for d in details if d["kind"] == "bullet-missing"}
    drop_bullets = {d["idx"] for d in details if d["kind"] == "bullet-unexpected"}
    clear_border = {d["idx"] for d in details if d["kind"] == "border-unexpected"}
    clear_indent = {d["idx"] for d in details if d["kind"] in ("bullet-unexpected", "indent-unexpected")}
    doc_level = any(d["kind"] == "doc" for d in details)
    if not bad and not doc_level:
        return [], "nothing to repair"
    out = []
    para_range = lambda i: {"startIndex": paras[i]["start"], "endIndex": paras[i]["end"], "tabId": tab_id}
    for i in sorted(drop_bullets):
        out.append({"deleteParagraphBullets": {"range": para_range(i)}})
    # deleteParagraphBullets keeps the list's indentation on the paragraph, and a paragraph that should have no border or
    # indent never gets one from the build requests, so clear them explicitly.
    for i in sorted(clear_indent):
        out.append({"updateParagraphStyle": {"range": para_range(i), "paragraphStyle": {}, "fields": "indentStart,indentFirstLine"}})
    for i in sorted(clear_border):
        out.append({"updateParagraphStyle": {"range": para_range(i), "paragraphStyle": {}, "fields": "borderBottom"}})
    for rq in reqs:
        (name, body), = rq.items()
        if name == "updateDocumentStyle":
            if doc_level and "marginTop" in body["fields"]:
                fixed = copy.deepcopy(rq)
                fixed[name]["tabId"] = tab_id
                out.append(fixed)
            continue
        if name == "insertText":
            continue
        a, b = body["range"]["startIndex"], body["range"]["endIndex"]
        for i in sorted(bad):
            p = paras[i]
            if name == "createParagraphBullets" and i not in need_bullets:
                continue
            lo = max(a, p["start"])
            hi = min(b, p["end"] - 1 if name == "updateTextStyle" else p["end"])
            if lo >= hi:
                continue
            clipped = copy.deepcopy(rq)
            clipped[name]["range"]["startIndex"], clipped[name]["range"]["endIndex"] = lo, hi
            clipped[name]["range"]["tabId"] = tab_id
            out.append(clipped)
    return out, f"{len(bad)} paragraph(s) repaired: {', '.join(str(i + 1) for i in sorted(bad))}" + ("; margins" if doc_level else "")


# ---------------------------------------------------------------------------------------------------------
# An in-memory model of the Docs API, for --selftest and the suite
# ---------------------------------------------------------------------------------------------------------

class Sim:
    """The part of the Docs API semantics this tool relies on. Strict about ranges, so an index error fails."""

    def __init__(self):
        self.text = "\n"  # an empty document: one empty paragraph
        self.cs = [{}]    # character style per character
        self.ps = [{}]    # paragraph style, kept on the paragraph's newline character
        self.bul = [False]
        self.docstyle = {}

    def spans(self):
        out, s = [], 0
        for part in self.text.split("\n")[:-1]:
            out.append((s + 1, s + len(part) + 2))  # [start, end) in document indexes; end is past the newline
            s += len(part) + 1
        return out

    @staticmethod
    def _set(style, fields, new):
        for f in fields.split(","):
            if f in new:
                style[f] = copy.deepcopy(new[f])
            else:
                style.pop(f, None)

    def apply(self, reqs):
        for rq in reqs:
            (name, body), = rq.items()
            if name == "insertText":
                idx = body["location"]["index"]
                if not (1 <= idx <= len(self.text)):
                    raise AssertionError(f"insertText at {idx} outside the document (1..{len(self.text)})")
                t = body["text"]
                pos = idx - 1
                ref = self.ps[pos], self.bul[pos]
                self.text = self.text[:pos] + t + self.text[pos:]
                self.cs[pos:pos] = [{} for _ in t]
                self.ps[pos:pos] = [copy.deepcopy(ref[0]) if c == "\n" else {} for c in t]
                self.bul[pos:pos] = [ref[1] if c == "\n" else False for c in t]
            elif name == "deleteContentRange":
                a, b = body["range"]["startIndex"], body["range"]["endIndex"]
                if not (1 <= a < b <= len(self.text)):
                    raise AssertionError(f"deleteContentRange {a}-{b} outside the document (1..{len(self.text) - 1}); the final newline cannot be deleted")
                self.text = self.text[:a - 1] + self.text[b - 1:]
                for arr in (self.cs, self.ps, self.bul):
                    del arr[a - 1:b - 1]
            elif name == "updateTextStyle":
                a, b = body["range"]["startIndex"], body["range"]["endIndex"]
                if not (1 <= a < b <= len(self.text)):
                    raise AssertionError(f"updateTextStyle range {a}-{b} outside the text (1..{len(self.text)})")
                for k in range(a - 1, b - 1):
                    self._set(self.cs[k], body["fields"], body["textStyle"])
            elif name == "updateParagraphStyle":
                a, b = body["range"]["startIndex"], body["range"]["endIndex"]
                if not (1 <= a < b <= len(self.text) + 1):
                    raise AssertionError(f"updateParagraphStyle range {a}-{b} outside the text")
                hit = [e for s, e in self.spans() if s < b and e > a]
                if not hit:
                    raise AssertionError(f"updateParagraphStyle range {a}-{b} touches no paragraph")
                for e in hit:
                    self._set(self.ps[e - 2], body["fields"], body["paragraphStyle"])
            elif name == "createParagraphBullets":
                a, b = body["range"]["startIndex"], body["range"]["endIndex"]
                for s, e in self.spans():
                    if s < b and e > a:
                        self.bul[e - 2] = True
                        self.ps[e - 2]["indentStart"], self.ps[e - 2]["indentFirstLine"] = _pt(36), _pt(18)  # the API's own nesting indent
            elif name == "deleteParagraphBullets":
                a, b = body["range"]["startIndex"], body["range"]["endIndex"]
                for s, e in self.spans():
                    if s < b and e > a:
                        self.bul[e - 2] = False  # the real API keeps the list's visual indent on the paragraph
                        self.ps[e - 2]["indentStart"], self.ps[e - 2]["indentFirstLine"] = _pt(36), _pt(18)
            elif name == "updateDocumentStyle":
                self._set(self.docstyle, body["fields"], body["documentStyle"])
            else:
                raise AssertionError(f"selftest does not model the request {name!r}")

    def read(self):
        content = [{"endIndex": 1, "sectionBreak": {}}]
        for s, e in self.spans():
            elems, k = [], s
            while k < e:
                # one element per run of identical character style, as the API returns them
                j = k
                while j < e and self.cs[j - 1] == self.cs[k - 1]:
                    j += 1
                elems.append({"startIndex": k, "endIndex": j,
                              "textRun": {"content": self.text[k - 1:j - 1], "textStyle": copy.deepcopy(self.cs[k - 1])}})
                k = j
            para = {"elements": elems, "paragraphStyle": copy.deepcopy(self.ps[e - 2])}
            if self.bul[e - 2]:
                para["bullet"] = {"listId": "kix.simulated"}
            content.append({"startIndex": s, "endIndex": e, "paragraph": para})
        return {"tabs": [{"tabProperties": {"tabId": FIRST_TAB_ID},
                          "documentTab": {"body": {"content": content}, "documentStyle": copy.deepcopy(self.docstyle)}}]}


def simulate(reqs):
    s = Sim()
    s.apply(reqs)
    return s.read()


# ---------------------------------------------------------------------------------------------------------
# The plan a session with no memory can follow
# ---------------------------------------------------------------------------------------------------------

def plan_text(argv0, opts, chunks, has_reset):
    resume = argv0
    layout = opts.get("layout", "<layout.json>")
    lines = [
        "# Build this resume as a Google Doc (generated by ops-to-docs-requests.py)",
        "",
        f"Ladder of record: {LADDER_DOC}. Do the steps in order. Do not repeat a step that failed more than TWICE: go to the next rung.",
        "",
    ]
    if has_reset:
        lines.append("1. Use the EXISTING Doc: DOC_ID is the id you ran `read_doc` on. Do NOT `create_file`: the reset's indexes belong to that Doc, "
                     "and a second Doc would be a duplicate in the folder.")
    else:
        lines.append("1. `create_file` with `parentId` = the Drive folder id (data/config.json -> drive.folder_id), `mimeType` = "
                     f"`application/vnd.google-apps.document`, NO content, `title` = `{doc_naming()}`. Keep the returned `id` as DOC_ID.")
    n = 2
    if has_reset:
        lines.append(f"{n}. Send `chunk-00-reset.json` first (`update_doc`, DOC_ID, its `requests` verbatim). It empties the Doc.")
        n += 1
    for c in range(1, chunks + 1):
        lines.append(f"{n}. `update_doc` DOC_ID with the `requests` of `chunk-{c:02d}.json`, verbatim (`cat` the file, copy it character for character). "
                     "A reply with an `errors` entry means nothing in that call was applied: fix the copy and send it again.")
        n += 1
    lines += [
        f"{n}. `read_doc` DOC_ID (the connector saves the result to a file), then "
        f"`python3 engine/resume-tools/ops-to-docs-requests.py {resume} --layout={layout} --verify=<that file>`. Exit 0 = the real Doc equals the ops.",
        "",
        "## If --verify prints problems",
        "",
        f"- Style problems only (bold, size, colour, spacing, bullets, rules, margins): `... --repair=<read_doc file> --out-dir=<dir>` writes `chunk-repair.json` "
        "(only the broken paragraphs). Send it, `read_doc`, `--verify` again.",
        f"- Text problems (a line differs, a paragraph is missing) or `--repair` exits 3: `... --reset-from=<read_doc file> --out-dir=<dir>` writes `chunk-00-reset.json` "
        "plus every chunk again. Send the reset, then every chunk, then verify. This always works and is how an existing Doc is updated when the resume text changes.",
        "- Two rounds of repair or reset that still fail: stop and take the next rung of the ladder (the .docx upload route, then the report).",
        "",
        "## Then",
        "",
        "Export the PDF (`download_file_content`, `exportMimeType=application/pdf`; it is saved to a file, decode its base64 `content`), and run "
        "`verify-drive-rules.py`, `verify-resume-pdf.py`, `resume-shots.py`. Record the Doc in the kit's `drive.json` (file_id, resume_sha256, name, history note naming this route). "
        "After an in-place reset or replay, rewrite `resume_sha256` in `drive.json` and ignore a REPLACE line for this kit in `resume-delivery-status.mjs`.",
        "",
    ]
    return "\n".join(lines)


# ---------------------------------------------------------------------------------------------------------

def main(argv):
    if not argv:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    opts = {"max-chars": "6500"}
    flags = set()
    for a in argv[1:]:
        if a.startswith("--") and "=" in a:
            k, v = a[2:].split("=", 1)
            opts[k] = v
        elif a.startswith("--"):
            flags.add(a[2:])
    with open(argv[0], encoding="utf-8") as fh:
        payload = json.load(fh)
    layout = None
    if "layout" in opts:
        with open(opts["layout"], encoding="utf-8") as fh:
            layout = json.load(fh)
    paras = model(payload["ops"])

    if "check-text" in opts:
        with open(opts["check-text"], encoding="utf-8") as fh:
            want = fh.read().rstrip("\n")
        if joined_text(paras) != want:
            a, b = joined_text(paras).split("\n"), want.split("\n")
            for i in range(max(len(a), len(b))):
                x = a[i] if i < len(a) else "(ended)"
                y = b[i] if i < len(b) else "(ended)"
                if x != y:
                    print(f"TEXT MISMATCH at line {i + 1}:\n  ops:  {x}\n  file: {y}", file=sys.stderr)
                    break
            return 1

    if "verify" in opts:
        with open(opts["verify"], encoding="utf-8") as fh:
            problems = verify(json.load(fh), paras, layout)
        if problems:
            print(f"THE DOCUMENT DOES NOT MATCH THE OPS ({len(problems)} problem(s)):")
            for p in problems[:40]:
                print("  - " + p)
            print(f"Next: --repair=<this read_doc file> (style problems only) or --reset-from=<this file> (any problem). See {LADDER_DOC}.")
            return 1
        print(f"verified: {len(paras)} paragraphs, every run's style, spacing, bullets, heading rules and margins match the ops")
        return 0

    tab_id = FIRST_TAB_ID
    for key in ("reset-from", "repair"):
        if key in opts:
            with open(opts[key], encoding="utf-8") as fh:
                tab_id = tab_id_of(json.load(fh))
    reqs = build(paras, layout, tab_id)

    if "selftest" in flags:
        problems = verify(simulate(reqs), paras, layout)
        if problems:
            print("SELFTEST FAILED:")
            for p in problems[:40]:
                print("  - " + p)
            return 1
        print(f"selftest ok: {len(reqs)} requests applied to the in-memory Docs model, {len(paras)} paragraphs verified")
        return 0

    if "repair" in opts:
        if "out-dir" not in opts:
            print("--repair needs --out-dir", file=sys.stderr)
            return 2
        with open(opts["repair"], encoding="utf-8") as fh:
            fixes, advice = repair_requests(json.load(fh), paras, reqs, layout)
        if fixes is None:
            print(f"CANNOT REPAIR: {advice}")
            return 3
        if not fixes:
            print(advice)
            return 0
        os.makedirs(opts["out-dir"], exist_ok=True)
        path = os.path.join(opts["out-dir"], "chunk-repair.json")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(json.dumps({"requests": fixes}, separators=(",", ":"), ensure_ascii=False))
        print(f"wrote {path}: {len(fixes)} requests ({advice}); send it with update_doc, then read_doc and --verify again")
        return 0

    chunks = chunk(reqs, int(opts["max-chars"]))
    if "out-dir" not in opts:
        print(json.dumps({"requests": reqs}, ensure_ascii=False))
        return 0
    os.makedirs(opts["out-dir"], exist_ok=True)
    has_reset = "reset-from" in opts
    if has_reset:
        with open(opts["reset-from"], encoding="utf-8") as fh:
            rs = reset_requests(json.load(fh))
        path = os.path.join(opts["out-dir"], "chunk-00-reset.json")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(json.dumps({"requests": rs}, separators=(",", ":"), ensure_ascii=False))
        print(f"wrote {path}: {len(rs)} requests (send this FIRST: it empties the Doc)")
    for n, c in enumerate(chunks, 1):
        path = os.path.join(opts["out-dir"], f"chunk-{n:02d}.json")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(json.dumps({"requests": c}, separators=(",", ":"), ensure_ascii=False))
        print(f"wrote {path}: {len(c)} requests, {os.path.getsize(path)} bytes")
    with open(os.path.join(opts["out-dir"], "PLAN.md"), "w", encoding="utf-8") as fh:
        fh.write(plan_text(argv[0], opts, len(chunks), has_reset))
    print(f"wrote {os.path.join(opts['out-dir'], 'PLAN.md')}")
    print(f"{len(reqs)} requests in {len(chunks)} update_doc calls; follow PLAN.md")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
