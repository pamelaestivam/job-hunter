# The resume source: how a tailored resume is built, and how to fill it in

`engine/kit/resume-source.json` holds every sentence a tailored resume may use. `engine/resume.mjs` picks from it for one application,
checks every number, employer and school against the answer bank, and only then writes anything. A filled example for a made-up person
is beside this file: `resume-source.example.json`, with the `answer-bank.example.json` it is checked against. Copy the shape, never a value.

`node engine/intake-status.mjs` lists what is still missing.

## Fill it in this order

1. **The facts first.** Each result goes into `engine/kit/answer-bank.json` `evidence_bank` as one entry, in plain sentences, after the
   candidate confirms it. The resume can only say what is there.
2. **`header`**: the name as it should print, and one tagline per resume (three or four short phrases the record earns). The contact line
   names answers in the bank by their path; it never holds the phone number itself.
3. **`blocks`**: one per job. `display` has the company, the title, and `display.meta` ("City, ST · Mar 2021 – Present"; the dates are read from it,
   with three-letter months and an en dash). `tracks` says which resumes show the job and how many bullets it gets.
4. **`bullets`** inside a block: `text` lives in `variants.default` as pairs, `["words", true]` for bold. `evidence` is the key of the fact in the
   evidence bank it states; the build stops if that key does not exist. `tracks` lists the resumes it may appear on; `rank` 1 prints first.
5. **`track_rules`**: per resume, the heading and `block_order`, newest job first. An out-of-order list is refused.
6. **`summaries`** and **`core_skills`**, one per resume: a summary in prose with no date ranges, and at least three groups of skills, the last
   one specific to that kind of role.
7. **`standing_sections_v2`**: education, short courses, certifications and languages. A section with nothing in it is left off the page.
8. **`gates.unbacked_nouns`**: words the postings love and this record does not back (for example "people management"). A tagline or a skills
   heading that borrows one stops the build.

The key of each resume (`example-track` in the example) is the `resume` value of a track in the profile. Two tracks may share a resume. Start
with ONE: the track they most want. Add the next only when they apply to it.

## One application

`/pick` or `/jd` creates the kit folder. The application writer adds `tailor.json` there: `{}` builds the standard resume, and any of these change it:

| Key | What it does |
|---|---|
| `tagline`, `summary_parts` | the words at the top for this posting |
| `core_skills_order` | which skill groups, in which order (at least three) |
| `bullet_order` | per job, which bullets and in what order |
| `bullet_promote`, `bullet_drop` | bring a bullet forward, or leave it out |
| `wording_freedom`, `bullet_rewrite` | reword a bullet; the numbers and the claim stay |
| `repeat_ok`, `noun_clearances` | allow a named repeat or noun, each with its reason |

Then: `node engine/resume.mjs <kit folder> --check` (writes nothing), the same without `--check`, and
`engine/resume-tools/DELIVERY.md` for the document itself.
