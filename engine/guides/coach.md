# The coach's guide

For the person helping the candidate: someone who can open this repository, start a session and decide, with the same authority as the candidate. Nothing here needs
programming. You talk to Claude in plain words; it runs the tools. This page is what to ask for, and when.

## Your first ten minutes

1. Open this repository in Claude Code and type `/today`. It says where the search stands and the next three things to do.
2. Type `/page`. It builds one page with the whole search: today's steps, the roles with a filter by employer and kind of role, every application by step, and the people the candidate
   knows at employers with an open role. If this session can publish a private page, it gives a link that opens on a phone.
3. Read `clients/<name>/HANDOFF.md`: where the last session stopped, and what is still blank (`node engine/intake-status.mjs` lists each blank and what it stops).

## A good week

| When | Ask for | What it does |
|---|---|---|
| Every day, 5 minutes | `/today` | A fresh list, what is waiting, the next three steps. Start here every time. |
| Monday | `/top20` | The best open roles, read in full, with a list of what could not be seen. Pick three to five. |
| Monday | `/network paths` | Which of those roles are at an employer where the candidate knows someone. Ask a person before applying cold. |
| Tuesday to Thursday | `/pick <code>` or `/jd <link>` | Builds the application: a resume tailored to that posting, the answers, and the checks below. |
| After each application | `/log <code> applied` | Records it. The page and the daily step count it from then on. |
| A week after applying | `/network due` and `/today` | Who is due one short follow-up (once, never a third time). |
| When an employer replies | `/interview <code>` | Prepares for the real interview, rehearses it, and writes down what happened afterwards. |
| Friday | `/status` | The whole campaign: sent, waiting, stalled, what to change. |

A role the candidate finds herself: paste the link into the session (`/jd <link>`). Never ask her to copy the description; the tools read the posting themselves.

## Getting past the screening software

Most employers run the resume through software before a person sees it. Every resume this toolkit builds has to pass three checks, and none of them can be skipped:

1. **The content check** (`node engine/resume-screen.mjs`, read by a reviewer that sees only the posting and the page): every minimum requirement the candidate's record supports is proved by a sentence inside a job.
2. **The file check** (`node engine/resume-parse.mjs <the application folder>`): it opens the finished file the way the software does and reports what the software would get wrong: columns that
   read across, a table or text box it skips, a heading it cannot name, a date it cannot read, a picture of text it cannot read at all, a font that turns into symbols. A "fix before it is sent"
   line stops the resume; a "better if fixed" line is a choice.
3. **The layout check**: at most the agreed number of pages, no block cut by a page break.

Keep the resume plain: one column, standard headings (Experience, Education, Skills), each job as employer, title, dates, then bullets. A pretty template that the software cannot read costs more
than it gains. What was left off the resume is listed with each one, so you can decide what to add.

## Referrals are the strongest move

A person inside the employer is worth more than any resume tweak. `/network` holds the candidate's own contacts (an export of their LinkedIn connections that they import once; it never reaches out to anyone
for you and never reads anyone's account). It matches them to the open roles, ranks the people (someone she worked with beats a name on a list), writes a short ask for you to edit and send yourselves, and
reminds you to follow up. Rate the contacts with the candidate (`/network rate`): a strong contact for the right employer is worth an hour of conversation.

## What is yours to decide

You and the candidate have the same authority: either one can agree, correct, choose and approve, and a session never waits for the other to confirm. Nobody but a person advances an application page or
submits it. The tools stop at every page; you click Next and Submit.

## Saving

End every session with `node engine/save.mjs "<what changed>"` (Claude does it when you say "save"). It must answer "Saved in the main copy." Anything said and written in a session is lost if it is not saved.

## The shared repository (write access)

The jobs come from a shared public repository that reads employers' own job boards every few hours. If you have been given write access to it, you can:

- **Add an employer** the shared list does not read: `node engine/employer.mjs check <board address> --name "Acme"` first (it reads that one board once and says how many jobs it holds),
  then `add`, then open a pull request there. The employer shows up for everyone in the next shared run. A note in the pull request says how you found it.
- **Report or fix a reader** that gets an employer wrong, as an issue or a pull request.

Three things never go in it, because it is public and anyone can read it for ever: **a person's details** (the candidate's name, resume, contacts or pay), **a key or password**, **a workflow that
reaches this private repository**. A pull request is how every change goes in; nobody pushes straight to the main branch. The shared repository's own `CONTRIBUTING.md` has the rules and the checks.

To work in it from a session: ask Claude to "attach the shared repository with push access" (a cloud session can), or clone it next to this one and open the second folder in Claude Code. Make the change on a new branch.

Two settings only an owner of that repository can change, and you need them before you can push: that you are added as a collaborator with Write access, and (for safety, so nobody can force a change onto its main branch)
a rule on the main branch that asks for a pull request, blocks force pushes and blocks deletion. If a push is refused, say so to Claude; it names which one is missing.

## If something looks wrong

- Run `node engine/release/smoke.mjs`: it checks that everything an application goes through loads, and says what does not.
- A list that looks old: `NODE_USE_ENV_PROXY=1 node engine/pull.mjs` refreshes it (about a minute). Nothing older than two days is ever shown as current.
- A role that will not open or is closed: tell Claude. A closed role is taken off the list; do not apply to one the page check has not opened in the last day and a half.
- Anything else: tell the session what you expected and what you saw; it records the fix where the next session finds it.
