# Contributing to job-hunter

This repository reads employers' own public job boards and publishes what it read. It is shared by several people's job searches, so two
rules come before everything else:

1. **Nothing about a person goes in here.** No name, resume, contact, employer shortlist, pay figure or note about a candidate, in a file, a pull
   request, an issue, a comment or a commit message. This repository is public: anyone can read all of it, for ever.
2. **No stored key, and no workflow that reaches another repository.** Anyone with write access can use every key stored here. A pull request that adds one is closed.

## Who can change what

- **Everyone on the team** may open a pull request and merge it once the list under "Before you merge" below is true. Work through a pull request, never a
  push straight to `main`, and never a force push. (The owners are switching on a repository rule that enforces this: until it is on, it is a promise you keep, not
  a lock. Ask them whether it is on yet.)
- **Most files here are generated** from the maintainers' private repository and are overwritten by the next rebuild of this one. A fix to the
  engine, a reader or a workflow is accepted here only together with the same change there: say in the pull request which maintainer is bringing it across, or
  open it as an issue. The maintainers' rebuild tool (`engine/release/sync-feed-workspace.mjs`) keeps a record of what it last wrote, lists any file changed since,
  and refuses to overwrite it unannounced. A file that exists only here (for example a note you wrote) is kept by every rebuild.
- **Changes to `.github/` (the workflows) and to anything that decides who may do what** are read by an owner before they are merged, whoever wrote them: a
  workflow runs with this repository's permissions.
- **One thing is yours alone: the employer list.** Employers a team member adds with `node engine/employer.mjs` are marked `team_added` and every rebuild keeps them.

## Add an employer

```
node engine/employer.mjs check <address of the board, or of any one job on the employer's careers page> --name "Acme"
node engine/employer.mjs add   <the same address> --name "Acme"
```

`check` finds the hiring system, reads that one board once and says how many jobs it holds; it writes nothing. `add` does the same and then writes the row. It refuses
an employer or a board the sweep already reads, a board that does not answer, and an empty board. It handles the five hiring systems whose whole board
comes back from a name alone (Greenhouse, Lever, Ashby, Workable, SmartRecruiters). For any other, open an issue with the careers address; do not hand-write
a row, because a wrong place filter either hides every job or shows the whole world.

Then open a pull request. Paste into it the line that shows the board answered. The sweep reads robots.txt on every run, so a row added here is read as politely as every other.

## Before you merge

- You ran the check that fits the change, and its output is pasted in the pull request: `node engine/employer.mjs check ...` for an employer; for anything else, say
  what you ran. (No automatic check runs on a pull request here yet, so nobody else has run it for you.)
- A change to a generated file is also being made in the maintainers' repository, and the pull request says who is bringing it across.
- The diff holds no personal detail and no key (read it once more for this).
- A new employer's row came from `employer.mjs add`, not typed by hand.
- Em dashes (the long dash) appear nowhere; use a comma, a colon or parentheses.
