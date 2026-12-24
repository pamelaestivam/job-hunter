# Choosing how the resume looks

Ask first: **"Do you have a resume layout you like?"**

## They bring one

Open it and say what it is made of: font, name placement, colour, spacing, length. Pick the closest of the looks here, draw their own resume in
it, and show the two side by side. What carries over: font family, colour, centred or left name, density, page count, section order that puts
experience before education. What does not, and why, said once and plainly: two columns, tables, text boxes, icons, skill bars, a photograph, and
contact details in the page header. The software that reads resumes loses or scrambles those, and a resume that arrives scrambled is judged on what is left.

## They do not: three short rounds

Draw their own words when the base resume can be built, so they judge a real page:

```
node engine/resume.mjs applications/base --base=<resume id>        # the key of the resume in resume-source.json; checks every claim
python3 engine/resume-tools/resume-templates.py --resume=applications/base --out=<scratch folder>/round1
```

Before that, leave `--resume` out: the same looks with a made-up person, marked SAMPLE. The words are identical in every picture; only the look changes.

| Round | Ask | Draw |
|---|---|---|
| 1. The look | "Which one looks like you on your best day, and which one is a clear no?" | every template |
| 2. The colour | "Same page, three colours." | `--template=<theirs> --accents=<three that suit the field>` |
| 3. The type and the length | "Last one: the font, and one page or two." | `--template=<theirs> --accent=<theirs> --fonts=<two>` |

Show the picture in the reply (`round.png`, and the full pages of the one they lean to). Give your own recommendation first, with one reason: for
large traditional employers and finance, `classic` or `executive`; for technology and growth companies, `modern` or `classic`; when a strong record will not fit, `compact`.
"I like B but in the colour of C" is a normal answer. Stop as soon as they are happy: one round is enough when the first answer is sure.

Then record it, look first, because a look sets the font and colour it starts with:

```
node engine/customize.mjs set resume_template <name>
node engine/customize.mjs set resume_accent <colour>       # only if they changed it
node engine/customize.mjs set resume_font "<font>"         # only if they changed it
node engine/customize.mjs set resume_pages <1 or 2>
```

A look that says "does not fit cleanly" for their text is offered only with that said. Every resume after this uses the choice, in the document and in
every check, and it can be changed any day with `/customize`. A Doc already delivered keeps the look it was made with.
