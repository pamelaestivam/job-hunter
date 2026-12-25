# YouWork toolkit rules: the shared layer

These are the working rules every client gets with the toolkit. They are written in roles: "the candidate" is the person looking
for work, "the coach" is the person helping them if the team has one, and "the team" is everyone named in `youwork.json`
`people`. Any person on the team speaks with full authority; a session never waits for a second person to confirm what one of
them decided. A client's own rulings go in its CLAUDE.md, and where one of them is stricter than a rule here, the stricter
one wins. The universal layer (`engine/rules/universal.md`) is never overridden.

## 1. A job link: read it, never ask for it

- Given any job link or requisition number, run `node engine/ingest.mjs <url>` before answering. It searches every stored job
  list first, with no network.
- Never say a posting cannot be read, and never ask anyone on the team to paste text, copy a description or send a screenshot.
  Climb the routes in order and say which one you are on: the stored row; a fetch or a browser on that one page from the
  session; a runner (`ingest.yml`, dispatched from a pushed branch). If every route is blocked, name the host the network denied
  or why the runner is down, and keep working on what does not depend on the page. Never tailor against a summary-only posting.
- One link, one requisition: never follow a link off the page, never fetch the employer's board for context.
- A requirements list is "minimum" or "preferred" only because the page's own heading says so. A list the reader could not
  split is marked unverified and nothing is written against it.
- A link the candidate chose gets the full protocol and no softened gate: the commute box, attestation, one track per
  application and the page limit all still apply.

## 2. "Find the best jobs" means running the search protocol

- Asked for the best roles, run `/top20` (`.claude/commands/top20.md`), not a paste of the digest. The protocol reads each job
  description it shows, rescues good roles that scored low for thin keywords or age, covers the candidate's thinner tracks on
  purpose, and says what it could not see.
- Never quote a coverage number from memory or from a document: run `node engine/coverage.mjs` and quote that.
- Nothing is shown from a corpus swept more than 48 hours ago (`MAX_AGE_HOURS` in `engine/lib/liveness.mjs`); a stale section is
  withheld with the reason. A client that reads the shared feed refreshes with `node engine/pull.mjs`; the feed is read four times a
  day. The team may have write access to the shared repository: a change to it (a new employer, a reader fix) goes through a pull
  request there, after the leak scan, with nothing about the candidate in it, and no key is ever stored in it. An extra feed run is
  started only when the last one is older than 12 hours and none is running or queued.
- Every table of roles carries the apply link in each row, emitted by `engine/shortlist.mjs`. Narrow a table by cutting a prose
  column, never the link. No per-role commentary under a table; the why-it-fits text goes into the picks file.

## 3. What the candidate already did is an input

- `engine/lib/campaign.mjs` is the one definition of the candidate's relationship to a requisition (`open`, `in_flight`,
  `submitted`, `closed`). Work already in flight is shown first, in its own section.
- Only the number identifies a requisition; a pick code's letter is advice and may change.
- A kit is never rebuilt over an application that was submitted.
- A date the candidate is shown is either the employer's or it is labelled ("first seen 3 days ago, no posted date published").
- `node engine/kpi.mjs` is the health dial, conversion first; `node engine/rerender.mjs` rebuilds the derived files from the
  committed observations without a new sweep.

## 4. The gates

- The commute box (`engine/profile/<profile>.box.json`) is a hard gate, applied before scoring, never softened and never priced.
  Hybrid is fine when the employer names an office inside the box; remote is out unless the client's rules say otherwise.
- An extended box, if the client has one, is a separate search over a separate corpus and is run only when asked for in that
  message.
- Pay is never the selector: the client profile holds a silent floor, and roles are chosen by company quality and fit.
- One track per application, never a blended resume.
- A requirement the candidate cannot meet as stated (a citizenship gate, a language not on their resume) is a drop; a
  preference ("a plus") never is. A first reaction to a role is a data point, not a rule: a rule needs confirmation on review
  or a structural reason.

## 5. Writing

- Say what you mean in plain words. Never use an internal label (a decision number, a ledger row id, a check name) as if the
  reader knew it; say the thing, and put the label in parentheses after it if it helps.
- A question has one plain sentence of what is asked, what happens on yes, on no, and what you will do if nobody answers. Ask
  at most one or two at a time, and only ones that block the next step.
- Print in the reply anything you want the team to review or approve, in full, fetched from the file in that turn. A file path
  may follow; it never replaces the content.
- Never say what the candidate lacks in any text an employer reads. Say the closest real experience, or leave it out.
- Record what you learn in the same session, into the file that owns it, and add a dated entry to the client's coach log.

## 6. Resumes (when the client uses the resume module)

The resume tools are optional (`youwork.json` `modules.resume`). These are the defaults; a client may change any of them in its
own CLAUDE.md, except attestation, which is universal.

- Roles in strict reverse-chronological order, newest first, on every track and every tailored version
  (`assertReverseChronological` in `engine/lib/resume-assemble.mjs` refuses an out-of-order build).
- The resume is never shaped by an application form: one resume per track, and forms differ only in what is typed into them.
- At most two pages, or the length the client chose (`resume_pages` in `node engine/customize.mjs`); no block straddles a page break; the layout is checked by the layout tool before delivery.
- The top of the resume: a short tagline the role and the evidence earn, a summary in prose with no date ranges, and at least
  three groups of core skills, the last one specific to the role.
- Deliver the resume where the candidate can edit it (by default a Google Doc in the client's Drive folder); a local build file
  is not the deliverable.
- Every time a resume is created or changed, show one picture per page, rendered from the delivered copy, and look at them
  before saying the layout is fine.
- Software reads it before a person does, one requirement at a time. Every resume passes the screening check (`node engine/resume-screen.mjs`, read by the `resume-screener`
  agent, which sees only the posting and the page) before it is shown: each minimum requirement the record supports is proved by a sentence inside a job. Never by
  hidden text, a note to the software, copied posting sentences or a word that is not true.
- The session proposes first. For every job it offers what a top candidate in that seat would have done, with the numbers left open, and the candidate or the coach
  agrees, corrects or drops it (`engine/guides/top-candidate.md`). An unconfirmed proposal is never used.
- The look is theirs: match the layout they bring, or choose one with them in the template rounds (`engine/guides/resume-look.md`).
- With every resume, list what was left off and what was a close call, each with where it is attested and why it stayed off,
  so the team judges it. Anything you would recommend adding that clearly helps is added before delivery. A request to add
  something is a change request: change, re-show, and wait for a separate go-ahead.

## 7. Never conclude "unreachable" from one method

There is always more than one way to read an employer. Before calling an employer unreachable, try the other methods (a
different surface of the same hiring system, a sitemap, the employer's own API, a second board) and record each attempt.

Gaps are worked as experiments: state the premise, change one thing or nothing, repeat the query at several times of day and with shorter and longer gaps, and record what moved. A registry field that is wrong (token, hiring system, region, merged employer) is the first suspect when a board answers nothing. A coverage number rises only because rows arrived, never because content was removed. The limits stay: the politeness floor, robots Disallow, no browser identity, no challenge solving, no extra addresses.

## 8. The delivery gate, on every change

Read `docs/17-the-delivery-gate.md` before starting work, when the client has it; otherwise these are its gates:

1. Contract: name the one number that will prove the change worked, before writing code.
2. Observe before building against anything external, and a negative result names the host and path it measured.
3. One definition of each rule, and say where it lives.
4. A counter on both sides of every gate; a stage that drops work silently is a bug wearing a success message.
5. Prove it at the boundary, not only in a unit test.
6. Name what the change lets the system destroy irreversibly.
7. Verify on a real run.
8. Review adversarially, twice, and fix what you find.
9. Merge it at the end of the round, or say exactly what blocks the merge.
10. Verify what you ship to a person against the thing itself, not against your record of it.

## 9. How to work

- Nothing is delivered partially. A feature that works on the happy path only, or reaches some of its inputs, is undelivered.
  A break must be identifiable, root-caused and fixed, with a regression test that fails on the old code.
- Fix the bug in front of you, including ones you did not write. A narrow leftover that a later session can understand is
  written down precisely in the work ledger instead.
- A wall is not a result. When an approach fails twice, step back, read how others solved it (public implementations, vendor
  documentation), then solve it.
- Instrument first: before fixing a thing, add the probe that says whether it is fixed, and make it report where it failed.
- When something fails twice, ask for another view: give helpers the exact measurement, demand citations and an honest
  "not found", and treat their answer as a hypothesis to test. Keep at most 5 helpers running for one question and 10 in a whole
  workflow; run larger work in batches.

## 10. Session hygiene

- In a client's workspace, everything said and written is saved to the main copy before the session ends, with `node engine/save.mjs`; the
  candidate hears "saved" or, in plain words, what is not saved yet and why.
- Every reply that touches the repository ends with one line of branch status (which branch, pushed or not, merged or not),
  taken from a real git check in that turn.
- Push the work until it is delivered; do not stop between steps that were already approved. A reply ends when the thing is
  delivered or when the next step needs something only a person can do, and then it names that one thing.
- Every round with development ends with a pull request merged to the default branch, after the tests, an adversarial review
  and the data check pass. A red gate that cannot be fixed small is the one reason to stop, and the reply says what is red.
- One improvement, every place it applies. Before a change merges, list every sibling of what changed (every reader of the
  same thing, every repository that carries a copy, every document, ledger row, prompt and test that states the old behaviour)
  and change it too, or record in the work ledger exactly what is left. The pull request says "Where else this applies".
- The owners decide who merges. Where they have ruled that the session reviews and merges, it does, and a setting (a secret, an
  access grant, a branch protection or a required approval, a schedule) still waits for an owner's yes in chat.
- Never hand-resolve a conflict in `data/`; use `node engine/merge-data.mjs`.
- Before a session stops, the next session's pick-up point is merged: a handoff file in the client folder, every pending item
  as a work ledger row (`node engine/debt.mjs`) with an executable next action, and a coach log entry.
- A review or helper run cut short by a session limit is started again from the beginning, never reported as finished.
