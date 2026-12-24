#!/usr/bin/env python3
"""
resume-preflight.py [--json]

Run this BEFORE building a resume. It checks everything a resume build needs that is not in the repository, and prints
the exact install line for anything missing, so a session learns on the first minute that a piece is absent instead
of on the last step.

What it checks
  - python3 and the `docx` module (python-docx): render-resume.py writes the .docx the layout gate reads
  - soffice / libreoffice: converts the .docx to PDF for the page count and the layout gate
  - pdftoppm, pdfinfo, pdffonts, pdftotext (poppler): page images, page count, fonts, text
  - node: the engine
  - the repository's own resume tools, by name, so a partial checkout is noticed

What it cannot check: which connectors this session has. That is visible only to the session (its tool list),
and engine/resume-tools/DELIVERY.md says how to choose a delivery route from it.

Exit 0 when everything is present, 1 when something is missing. `--json` prints the same facts as JSON.
"""
import importlib.util
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import resume_style as S  # noqa: E402

HERE = os.path.dirname(os.path.realpath(__file__))

INSTALL_PIP = "pip install python-docx"
INSTALL_APT = "apt-get update && apt-get install -y libreoffice-writer poppler-utils"
NOTE_LIBREOFFICE = ("`libreoffice-core` alone is not enough: it loads no .docx filter and every conversion fails with "
                    "'source file could not be loaded'. Install `libreoffice-writer`.")

REPO_TOOLS = [
    "render-resume.py", "check-resume-layout.py", "resume_layout.py", "resume_style.py", "docs-fixup.py",
    "ops-to-docs-requests.py", "verify-drive-rules.py", "verify-resume-pdf.py",
    "verify-drive-delivery.py", "verify-drive-formatting.py", "resume-shots.py", "pdf_rules.py",
]


def check():
    items = []

    def add(name, ok, detail="", fix=""):
        items.append({"name": name, "ok": bool(ok), "detail": detail, "fix": "" if ok else fix})

    add("python3", True, sys.version.split()[0])
    add("python-docx (module docx)", importlib.util.find_spec("docx") is not None, "", INSTALL_PIP)
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    add("soffice / libreoffice", soffice, soffice or "", INSTALL_APT + "   (" + NOTE_LIBREOFFICE + ")")
    for exe in ("pdftoppm", "pdfinfo", "pdffonts", "pdftotext"):
        add(exe, shutil.which(exe), shutil.which(exe) or "", INSTALL_APT)
    # The local check is only worth running with a font of the same width as the one Google Docs will use.
    family = subprocess.run(["fc-match", "-f", "%{family}", S.FONT], capture_output=True, text=True).stdout if shutil.which("fc-match") else ""
    same = {"Arial": "Liberation Sans", "Calibri": "Carlito", "Times New Roman": "Liberation Serif"}[S.FONT]
    add(f"resume font {S.FONT} (or {same}, the same width)", S.FONT in family or same in family, family,
        "apt-get install -y fonts-liberation fonts-crosextra-carlito")
    add("node", shutil.which("node"), shutil.which("node") or "", "install Node.js 20 or newer")
    missing_tools = [t for t in REPO_TOOLS if not os.path.exists(os.path.join(HERE, t))]
    add("repository resume tools", not missing_tools,
        "all %d present" % len(REPO_TOOLS) if not missing_tools else "missing: " + ", ".join(missing_tools),
        "git fetch origin master and merge it: the checkout is missing resume tools")
    return items


def main(argv):
    items = check()
    ok = all(i["ok"] for i in items)
    if "--json" in argv:
        print(json.dumps({"ok": ok, "items": items}, indent=1))
        return 0 if ok else 1
    for i in items:
        mark = "ok  " if i["ok"] else "MISSING"
        extra = f"  {i['detail']}" if i["detail"] else ""
        print(f"{mark:7} {i['name']}{extra}")
        if not i["ok"]:
            print(f"        fix: {i['fix']}")
    fixes = sorted({i["fix"] for i in items if not i["ok"] and i["fix"]})
    print()
    if ok:
        print("resume toolchain complete. Next: the Drive delivery ladder, engine/resume-tools/DELIVERY.md")
    else:
        print("resume toolchain INCOMPLETE. Run, then run this again:")
        for f in fixes:
            print("  " + f.split("   (")[0])
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
