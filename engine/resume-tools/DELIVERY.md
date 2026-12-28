# Getting a resume into Drive: the ladder, so a resume is never left incomplete

*The one place that says which route to take, how many tries it gets, how each is verified and what to say when none works. The rule
behind it: do not retry something that already failed; use the Docs connector; and always have a backup route.*

**The rules that do not move:** the deliverable is a native Google Doc in the client's Drive folder (`data/config.json` ->
`drive.folder_id`), named the way `drive.naming` says. Never hand over a `.docx`, never commit one. Never an HTML, RTF or plain-text
import (the importer floats each heading's rule below it). The Doc is shown to the candidate as one page image per page, taken from
the Drive copy. **No folder id yet?** Search Drive for `drive.folder_name`; if it is not there, create it with `create_file`
(`mimeType` `application/vnd.google-apps.folder`) and write the id into `data/config.json`.

## Step 0. Before anything: the toolchain and the connectors

1. `python3 engine/resume-tools/resume-preflight.py` (exit 0 = complete; otherwise it prints the exact install line).
2. Look at your own tool list. Rung 1 needs a Google Drive `create_file` AND the Google Docs `update_doc` and `read_doc`.
   Rungs 0 and 2 need only Drive `create_file`. A connector missing from your list is "not connected", not "does not exist":
   say which one, so the candidate can connect it (`ToolSearch` first, because deferred tools only appear after a search).

## The rungs, in order. A rung gets TWO tries, then you move down. Never a third.

| Rung | Needs | What you do | How it is proven |
|---|---|---|---|
| **0. Upload the `.docx` by file reference, one call** (first when offered, proven 2026-12-24) | Drive `create_file` whose own description offers FILE REFERENCES (a `sha256:` reference in place of the bytes). Load it with `ToolSearch` and read it; not every session has it | `create_file` with `contentMimeType` `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `base64Content` = `sha256:<sha256 of the file>:<its absolute path>`, the folder id and the title. Nothing is typed by hand, so nothing can be mistyped. If you have the Docs connector, then `docs-fixup.py` | the same PDF export checks as rung 1 |
| **1. Build the Doc through the Docs connector** (preferred when rung 0 is not offered, proven 2026-10-30) | Drive `create_file` + Docs `update_doc`, `read_doc` | `create_file` with `mimeType` `application/vnd.google-apps.document` and no content; `python3 engine/resume-tools/ops-to-docs-requests.py applications/<dir>/resume.json --layout=applications/<dir>/layout.json --check-text=applications/<dir>/resume.txt --out-dir=<scratch>/req`; follow the generated `PLAN.md` (send each `chunk-NN.json` verbatim with `update_doc`) | `read_doc`, then the same tool with `--verify=<saved read_doc>` (exit 0 = text, every run's style, spacing, bullets, navy heading borders and margins equal the ops); PDF export: `verify-drive-rules.py`, `verify-resume-pdf.py`, `resume-shots.py`, and the parser check: `node engine/resume-parse.mjs applications/<dir> --pdf=<the export>` (exit 0) |
| **2. Upload the `.docx` as base64** | Drive `create_file` | `base64 -w0 <docx> \| fold -w 100`, then `create_file` with `contentMimeType` the OOXML docx type and the lines joined into `base64Content`. If you have the Docs connector, then `docs-fixup.py` | PDF export checks, `verify-drive-delivery.py` on a text export, `verify-drive-formatting.py` on an html export (when the connector returns an export inline instead of saving it, say so: those two could not be run) |
| **3. Neither can be completed** | nothing | Stop trying to put it in Drive. The resume is still COMPLETE in the repository (`resume.txt`, `resume.json`, `tailor.json`, attested, layout-gated). Say plainly what failed (the tool, the error text, how many tries) and what would fix it; open a ledger row (`node engine/debt.mjs --open drive-delivery-<kit> ...`) as the note for the next session; commit and merge the kit with NO `drive.json`, because `node engine/resume-delivery-status.mjs` reads `drive.json` (not the ledger) and lists a kit without one as not delivered. You may send the candidate the PDF rendered from the layout-gated build as a **read-only preview, labelled as exactly that**, never as the Drive copy | `node engine/resume-delivery-status.mjs` lists the kit as not delivered until a later session completes rung 1 or 2 |

## Recovery inside rung 1 (this is how a half-built Doc is never a dead end)

| What you see | Meaning | Do |
|---|---|---|
| `update_doc` reply has an `errors` entry | nothing in that call was applied (atomic) | copy the chunk again exactly, send it again (this is one try) |
| `--verify` prints style problems (bold, size, colour, spacing, bullets, rules, margins) | a chunk was mistyped or partly sent | `--repair=<read_doc file> --out-dir=<dir>` writes `chunk-repair.json`: only the broken paragraphs. Send it, `read_doc`, `--verify` |
| `--verify` prints a text problem, or `--repair` exits 3 | the text itself differs | `--reset-from=<read_doc file> --out-dir=<dir>` writes `chunk-00-reset.json` (empties the Doc) plus every chunk again. Send the reset, then every chunk, then verify |
| the resume text changed after the Doc was built (a review fix, a new fact) | the Doc is stale | the same reset + replay: it updates the SAME Doc, so the link and any sharing stay; use that Doc's id and never `create_file` again; then rewrite `resume_sha256` in the kit's `drive.json` (and ignore a REPLACE line for that kit in `resume-delivery-status.mjs`, which would otherwise invite a duplicate Doc) |
| two repair or reset rounds still fail | stop | take rung 2, then rung 3 |

Reuse the Doc you already created when you reset; do not create a second one per attempt. If you did create extras,
trash only the ones this session made.

## Reading the errors, so a failure is identified instead of guessed at

| Message | Where | What it means | Do |
|---|---|---|---|
| `The file content is not a valid base64 string` | `create_file`, rung 2 | the string you sent is not valid base64: you mis-copied it | do not retype it a third time; rung 1 |
| `Invalid conversion requested` | `create_file`, rung 2 | the bytes reached Drive but are not a valid .docx (a copy error changed some) | same |
| `Request contains an invalid argument` | `create_file` with `content` | the old `content` parameter does not convert a docx; `base64Content` does | use `base64Content` |
| `errors: [...]` inside `update_doc` | rung 1 | one request in that chunk is invalid; none applied | fix the chunk, resend |
| `result exceeds maximum allowed tokens ... saved to <file>` | `read_doc`, PDF export | normal: the connector saved the result to a file | read it from that file with the tools, never by pasting |
| a text or html export arrives inline with no file | `download_file_content` text/html | it cannot be saved to run the file-based verifiers | rely on `--verify` (rung 1); say which verifier could not run |
| `--verify`: `font None` on every run | an old copy of the tool | Docs omits a style equal to the document default; the tool now resolves it | update the tool from master |

## What to tell the candidate when you stop

One plain paragraph, in this order: what is done (the resume is attested and committed), what failed (the tool, the exact
error, how many tries), what you will do or what the candidate can do, and what the next session must run (`node engine/resume-delivery-status.mjs`).
Never ask anyone to paste a description or send a screenshot, and never present a local render as the Drive copy.

## Where each piece lives

- `engine/resume-tools/resume-preflight.py` (toolchain), `engine/resume-tools/ops-to-docs-requests.py` (rung 1 build, verify, repair, reset, PLAN.md),
  `engine/resume-tools/docs-fixup.py` (the layout rules rung 1 reuses; rung 2 follow-up), `verify-drive-rules.py`, `verify-resume-pdf.py`, `resume-shots.py`.
- That rung 1 reproduces the ops, that its verifier fails on each defect, and that reset, repair and replay converge is proved offline by the
  toolkit's own test suite before every release.
- Proven live (2026-10-30): 180 requests in 7 calls, `--verify` clean, PDF 2 pages, Arial only, six identical navy rules; then the
  same Doc updated in place with reset + replay when a new attested bullet was added.
