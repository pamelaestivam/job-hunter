#!/usr/bin/env python3
"""
resume-templates.py: the same resume in several looks, side by side, so a client chooses one by seeing it.

    python3 engine/resume-tools/resume-templates.py --out=<dir> [--resume=<folder with resume.json>]            round 1: every template
    python3 engine/resume-tools/resume-templates.py --out=<dir> --template=modern --accents=teal,navy,black     round 2: the colours of one
    python3 engine/resume-tools/resume-templates.py --out=<dir> --template=modern --accent=navy --fonts=Calibri,Arial    round 3: the type

Writes one picture per page of each look, and round.png with the first pages together, each labelled with a letter, its name and its page
count. The words are identical in every one: each is drawn from the same checked resume and passes the same identity check, and a look whose
page count or layout fails is labelled so. Nothing is chosen here: engine/customize.mjs records the choice.

--resume is a folder engine/resume.mjs wrote: an application, or the base resume (`--base=<resume id>`). Without it, a made-up person is
drawn and every picture says SAMPLE. The rounds, and what to do with a layout of their own: engine/guides/resume-look.md.
"""
import importlib
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import resume_style as S  # noqa: E402
from pdf_rules import page_rules  # noqa: E402
shots = importlib.import_module("resume-shots")

# 4 pixels a point: a 0.75pt rule is 3 pixels and a 1pt rule 4, wherever on the page it falls. At any resolution where a rule is not a whole
# number of pixels, identical rules come out thinner and thicker, and the picture shows a fault the document does not have.
DPI = 288


def looks(opts):
    """The looks to draw: one list varies, the others stay. Pure, so the test can pin it."""
    pick = lambda name, all_of: [x.strip() for x in opts[name].split(",")] if opts.get(name) else all_of
    template, accent, font = opts.get("template"), opts.get("accent"), opts.get("font")
    starts = json.loads(opts["starts"])
    if opts.get("accents") or opts.get("fonts"):
        t = template or S.TEMPLATE
        base = {"resume_template": t, "resume_font": font or starts[t]["font"], "resume_accent": accent or starts[t]["accent"]}
        if opts.get("accents"):
            return [{**base, "resume_accent": a} for a in pick("accents", list(S.ACCENTS))]
        return [{**base, "resume_font": f} for f in pick("fonts", list(S.PDF_FONTS))]
    return [{"resume_template": t, "resume_font": starts[t]["font"], "resume_accent": starts[t]["accent"]}
            for t in pick("templates", list(S.TEMPLATES))]


def name_of(look):
    return f"{look['resume_template']}, {look['resume_font']}, {look['resume_accent']}"


def node(code, *args):
    r = subprocess.run(["node", "--input-type=module", "-e", code, *args], capture_output=True, text=True, cwd=os.path.join(HERE, "..", ".."))
    if r.returncode:
        raise SystemExit(f"the sample could not be prepared: {r.stderr.strip()}")
    return r.stdout


STARTS = "const s = await import('./engine/lib/settings.mjs'); console.log(JSON.stringify(s.RESUME_TEMPLATES));"
SAMPLE = """
const { assemble } = await import('./engine/lib/resume-assemble.mjs');
const { readFileSync, writeFileSync } = await import('node:fs');
const { createHash } = await import('node:crypto');
const g = f => JSON.parse(readFileSync('engine/guides/' + f, 'utf8'));
const r = assemble({ source: g('resume-source.example.json'), bank: g('answer-bank.example.json'), tailor: {}, variant: 'example-track' });
writeFileSync(process.argv[1] + '/resume.json', JSON.stringify({ ops: r.ops, plain_text_sha256: createHash('sha256').update(r.plainText, 'utf8').digest('hex') }));
writeFileSync(process.argv[1] + '/resume.txt', r.plainText);
"""


def draw(look, src, out):
    """One look: the .docx, its layout check, its PDF and its page pictures. Returns (pages, problem or None)."""
    os.makedirs(out, exist_ok=True)
    # What an earlier round drew here is not this look.
    for f in os.listdir(out):
        if f in ("resume.docx", "resume.pdf") or (f.startswith("page") and f.endswith(".png")):
            os.remove(os.path.join(out, f))
    for f in ("resume.json", "resume.txt"):
        shutil.copyfile(os.path.join(src, f), os.path.join(out, f))
    env = {**os.environ, "YOUWORK_RESUME_LOOK": json.dumps(look), "HOME": out}
    r = subprocess.run([sys.executable, os.path.join(HERE, "render-resume.py"), out, "--fit"], capture_output=True, text=True, env=env)
    if "identity check passed" not in r.stdout:
        raise SystemExit(f"{name_of(look)} could not be drawn: {r.stderr.strip() or r.stdout.strip()}")
    problem = None if r.returncode == 0 else f"does not fit {S.PAGES} page(s) cleanly"
    docx = os.path.join(out, "resume.docx")
    p = subprocess.run(["soffice", "--headless", "--norestore", "--convert-to", "pdf", docx, "--outdir", out], capture_output=True, text=True, env=env)
    pdf = os.path.join(out, "resume.pdf")
    if not os.path.exists(pdf):
        raise SystemExit(f"LibreOffice drew nothing for {name_of(look)}: {p.stderr.strip()}")
    subprocess.run(["pdftoppm", "-r", str(DPI), "-png", pdf, os.path.join(out, "page")], check=True)
    pages = sorted(os.path.join(out, f) for f in os.listdir(out) if f.startswith("page") and f.endswith(".png"))
    thick = {t for i, p in enumerate(pages) for t in shots.rendered_thickness(p, page_rules(pdf, i + 1), DPI)}
    if len(thick) > 1:
        raise SystemExit(f"{name_of(look)}: the heading rules are drawn {sorted(thick)} pixels thick; they must be the same, so nothing is shown")
    return pages, problem


def sheet(rows, path, sample):
    """The first pages together, two in a row, each under its letter and name."""
    from PIL import Image, ImageDraw, ImageFont
    pad, head = 38, 74
    # Half size, by whole pixels, so that every rule keeps the same weight.
    first = [Image.open(pages[0]).convert("RGB").reduce(2) for _, _, pages, _ in rows]
    w, h = first[0].size
    cols = 2 if len(rows) > 1 else 1
    lines = (len(rows) + cols - 1) // cols
    im = Image.new("RGB", (cols * (w + pad) + pad, lines * (h + head + pad) + pad), "#d9dce1")
    d = ImageDraw.Draw(im)
    big = ImageFont.load_default(34)
    for i, ((letter, look, pages, problem), page) in enumerate(zip(rows, first)):
        x, y = pad + (i % cols) * (w + pad), pad + (i // cols) * (h + head + pad)
        label = f"{letter}. {name_of(look)} ({len(pages)} page{'s' if len(pages) > 1 else ''})" + (f": {problem}" if problem else "")
        d.text((x, y + 10), label, fill="#111111", font=big)
        im.paste(page, (x, y + head))
        if sample:
            d.text((x + w - 170, y + head + 14), "SAMPLE", fill="#b00020", font=big)
    im.save(path)


def main(argv):
    opts = dict(a[2:].split("=", 1) for a in argv if a.startswith("--") and "=" in a)
    known = {"out", "resume", "templates", "template", "accents", "accent", "fonts", "font"}
    if "out" not in opts or set(opts) - known or len(opts) != len(argv):
        print(__doc__)
        return 2
    opts["starts"] = node(STARTS)
    for key, allowed in (("templates", S.TEMPLATES), ("template", S.TEMPLATES), ("accents", S.ACCENTS), ("accent", S.ACCENTS), ("fonts", S.PDF_FONTS), ("font", S.PDF_FONTS)):
        bad = [x.strip() for x in opts.get(key, "").split(",") if x.strip() and x.strip() not in allowed]
        if bad:
            print(f"{key}: {', '.join(bad)} is not one of {', '.join(allowed)}", file=sys.stderr)
            return 2
    out = os.path.abspath(opts["out"])
    os.makedirs(out, exist_ok=True)
    src, sample = opts.get("resume"), not opts.get("resume")
    if sample:
        src = os.path.join(out, "sample")
        os.makedirs(src, exist_ok=True)
        node(SAMPLE, src)
    elif not os.path.exists(os.path.join(src, "resume.json")):
        print(f"{src} has no resume.json. Build one first: node engine/resume.mjs <folder> --base=<resume id>", file=sys.stderr)
        return 1
    rows = []
    for i, look in enumerate(looks(opts)):
        letter = "ABCDEFGH"[i]
        pages, problem = draw(look, src, os.path.join(out, letter))
        rows.append((letter, look, pages, problem))
        print(f"{letter}. {name_of(look)}: {len(pages)} page(s){f', {problem}' if problem else ''}")
        for p in pages:
            print(f"   {p}")
    path = os.path.join(out, "round.png")
    sheet(rows, path, sample)
    print(f"\nShow them: {path}")
    print('Record the choice: node engine/customize.mjs set resume_template <name>, then resume_accent or resume_font if they changed one.')
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
