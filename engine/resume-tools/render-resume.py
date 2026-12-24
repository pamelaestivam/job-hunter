#!/usr/bin/env python3
"""
render-resume.py: draw resume.json, and refuse to save anything else.

    python3 render-resume.py applications/2026-08-18-acme-growth-marketing-manager
    python3 render-resume.py <dir>/resume.json --out /tmp/preview.docx

THIS FILE HOLDS NO CONTENT AND NO JUDGMENT. It walks the ops that `engine/resume.mjs` emitted
and turns each into a call on `resume_layout.py`. There is no track logic here, no company
special-case, and there never should be: the moment a `if company == "Acme"` appears
in a renderer, the content of record has stopped being the content of record.

## The identity check, which is the entire reason this file is not just a for-loop

`attest.mjs` runs on TEXT. The artifact that reaches an employer is a `.docx`. Between them sits
a renderer, and `TECH-DEBT.md` -> `shipped-resumes-are-not-gated` records exactly what lived in
that gap: both resumes that actually shipped were built by hand-written Python that nothing
attested, uploaded to Drive, and the only record of what shipped was a script since edited by a
merge.

So this renderer re-derives the plain text FROM THE RUNS IT ACTUALLY EMITTED into the document,
hashes it, and compares that to the `plain_text_sha256` that `resume.mjs` published after
attestation passed. On a mismatch it writes nothing and prints the first differing line. That is
what turns "attest ran" into a claim about the bytes in the .docx rather than about a text file
sitting next to it.

It is deliberately a re-derivation and not a copy of `resume.txt`. Copying would only prove that
two files agree; re-deriving proves that what was DRAWN is what was CHECKED.

## Dependencies, named rather than raised as an ImportError

Needs `python-docx` to build the file, and `check-resume-layout.py` afterwards needs
`libreoffice-writer` and `poppler-utils`. TECH-DEBT recorded these as unavailable in a Claude
session; measured on 2026-08-18 they install and work. `libreoffice-core` alone is NOT enough
and fails every .docx with "source file could not be loaded", which points nowhere near the
cause, so the message below names the writer package specifically.
"""
import hashlib
import json
import os
import sys

MISSING = """
render-resume.py needs python-docx, and the layout gate afterwards needs LibreOffice Writer
and poppler-utils. None of them ship in a fresh container. Install all three:

    pip install python-docx
    apt-get update && apt-get install -y libreoffice-writer poppler-utils

libreoffice-core on its own is not enough: it loads no .docx filter and every conversion fails
with "source file could not be loaded", which does not point at the cause.
"""

try:
    sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
    from resume_layout import ResumeBuilder, NAVY, GREY, DARKGREY
    import resume_style as S
except ImportError as e:  # pragma: no cover - environment shape, not logic
    print(f"{MISSING}\n(the import that failed: {e})", file=sys.stderr)
    sys.exit(3)

HERE = os.path.dirname(os.path.realpath(__file__))

COLORS = {"navy": NAVY, "grey": GREY, "darkgrey": DARKGREY, None: None}


def emit(builder, ops):
    """
    Walk the ops and record the text of every run actually written to the document.

    The returned lines are what gets hashed. They are built HERE, from the arguments handed to
    the layout module, rather than read back from resume.txt, so the check answers "does the
    drawing match the attested text" instead of "do two files on disk agree".
    """
    lines = []
    prev = None

    for i, op in enumerate(ops):
        kind = op.get("op")
        first_under_heading = prev == "heading"
        prev = kind

        if kind == "heading":
            builder.heading(op["text"])
            lines.append(op["text"])

        elif kind == "role":
            builder.role(op["company"], op["title"], op["meta"], first=first_under_heading)
            # resume_layout.role() writes two paragraphs: "company | title", then the meta line.
            lines.append(f"{op['company']} | {op['title']}")
            lines.append(op["meta"])

        elif kind == "bullet":
            parts = [(t, bool(b)) for t, b in op["parts"]]
            builder.bullet(parts, last=bool(op.get("last")))
            lines.append("".join(t for t, _ in parts))

        elif kind == "para":
            p = builder.para(
                space_after=op.get("space_after", S.BODY_AFTER_PT),
                space_before=op.get("space_before", S.BODY_BEFORE_PT),
                keep_next=bool(op.get("keep_next")),
                justify=bool(op.get("justify")),
                indent=op.get("indent"),
                center=S.centered(i),
            )
            for r in op["runs"]:
                builder.run(
                    p, r["text"],
                    bold=bool(r.get("bold")),
                    italic=bool(r.get("italic")),
                    size=S.header_size(i, r.get("size", S.BODY_PT)),
                    color=COLORS.get(r.get("color")),
                )
            lines.append("".join(r["text"] for r in op["runs"]))

        else:
            raise SystemExit(f"render-resume.py does not know the op {kind!r}. "
                             f"engine/lib/resume-assemble.mjs emitted it; teach this file to draw it.")

    return lines


def first_difference(drawn, attested):
    """Which line diverged. A bare hash mismatch is unactionable; the line is the whole message."""
    a, b = drawn.split("\n"), attested.split("\n")
    for i in range(max(len(a), len(b))):
        x = a[i] if i < len(a) else "(nothing: the drawing ended here)"
        y = b[i] if i < len(b) else "(nothing: the attested text ended here)"
        if x != y:
            return i + 1, x, y
    return None


def main(argv):
    if not argv:
        print(__doc__.strip(), file=sys.stderr)
        return 2

    target = argv[0]
    payload_path = target if target.endswith(".json") else os.path.join(target, "resume.json")
    if not os.path.exists(payload_path):
        print(f"no resume.json at {payload_path}. Run: node engine/resume.mjs {target}", file=sys.stderr)
        return 1

    out = None
    fit = False
    forced = None
    for a in argv[1:]:
        if a.startswith("--out="):
            out = a[len("--out="):]
        elif a == "--fit":
            fit = True
        elif a.startswith("--margins="):
            forced = tuple(float(x) for x in a[len("--margins="):].split(","))
            if len(forced) != 4:
                print("--margins takes four inch values: top,right,bottom,left", file=sys.stderr)
                return 2
    if out is None:
        out = os.path.join(os.path.dirname(payload_path), "resume.docx")

    with open(payload_path, encoding="utf-8") as fh:
        payload = json.load(fh)

    builder = ResumeBuilder(margins=forced)
    lines = emit(builder, payload["ops"])
    drawn = "\n".join(lines) + "\n"
    digest = hashlib.sha256(drawn.encode("utf-8")).hexdigest()

    expected = payload.get("plain_text_sha256")
    if not expected:
        print("resume.json carries no plain_text_sha256, so nothing here can be verified. "
              "Rebuild with node engine/resume.mjs.", file=sys.stderr)
        return 1

    if digest != expected:
        print("REFUSING TO SAVE: what this renderer drew is not what was attested.", file=sys.stderr)
        print(f"  attested sha256 {expected}", file=sys.stderr)
        print(f"  drawn    sha256 {digest}", file=sys.stderr)
        diff = first_difference(drawn, open(os.path.join(os.path.dirname(payload_path), "resume.txt"),
                                            encoding="utf-8").read()
                                if os.path.exists(os.path.join(os.path.dirname(payload_path), "resume.txt"))
                                else drawn)
        if diff:
            n, got, want = diff
            print(f"  first difference at line {n}:", file=sys.stderr)
            print(f"    drawn:    {got}", file=sys.stderr)
            print(f"    attested: {want}", file=sys.stderr)
        print("\nThis means the ops and the attested text disagree, which is a bug in the "
              "assembler or in this renderer. Do not work around it by editing the hash.",
              file=sys.stderr)
        return 1

    builder.save(out)
    print(f"identity check passed: the drawn text hashes to the attested text ({digest[:12]})")

    # Margins are flexible by her rule (resume_style.MARGIN_LADDER): with --fit, walk the ladder
    # and keep the first rung the layout gate passes. The drawn text is identical on every rung
    # (only page geometry changes), so the identity check above holds for all of them. The
    # chosen margins go to layout.json beside the resume, which the HTML and RTF delivery
    # renderers read, so the Google Doc gets the same page geometry the gate approved.
    chosen = builder.margins
    if fit and forced is None:
        import subprocess
        gate = os.path.join(HERE, "check-resume-layout.py")
        chosen = None
        for rung in S.MARGIN_LADDER:
            b = ResumeBuilder(margins=rung)
            emit(b, payload["ops"])
            b.save(out)
            r = subprocess.run([sys.executable, gate, out], capture_output=True, text=True)
            label = ", ".join(f"{x:.2f}" for x in rung)
            print(f"  margins (top, right, bottom, left) {label} in: "
                  + ("layout gate PASSES" if r.returncode == 0 else "layout gate fails: "
                     + " ".join(l.strip() for l in r.stdout.splitlines() if l.strip().startswith("- "))))
            if r.returncode == 0:
                chosen = rung
                break
        if chosen is None:
            print("no rung of MARGIN_LADDER passes the layout gate. Shorten the content (fewer "
                  "bullets via tailor.json); do not add blank paragraphs or shrink type.", file=sys.stderr)
            return 1
    with open(os.path.join(os.path.dirname(payload_path), "layout.json"), "w", encoding="utf-8") as fh:
        json.dump({"margins_in": {"top": chosen[0], "right": chosen[1], "bottom": chosen[2], "left": chosen[3]},
                   "font": S.FONT, "template": S.TEMPLATE, "accent": S.ACCENT, "fit": bool(fit)}, fh, indent=2)
        fh.write("\n")
    print(f"\nNext: python3 engine/resume-tools/check-resume-layout.py {out}")
    print("Then build it as a native Google Doc in the client's Drive folder (data/config.json -> drive).")
    print("This .docx is the layout gate's input, not the deliverable: the candidate edits the Google Doc.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
