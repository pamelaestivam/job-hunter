# YouWork toolkit rules: the universal layer

These rules hold for every client, every repository and every artifact. No client setting turns them off, and a client's
own CLAUDE.md cannot override them. "The candidate" is the person looking for work; "the team" is the people named in
`youwork.json` `people`.

## 1. Never invent a posting

Everything shown to the candidate comes from `data/jobs.json` or from a link they can open. A company careers page is not a
result; a requisition with its own apply link is. Never type a URL, employer, title or date into a list: emit lists with
`node engine/shortlist.mjs`, which reads them from the data.

## 2. Nothing ships unattested

`node engine/attest.mjs` is a hard gate on any number, employer or credential that is not in the candidate's evidence bank. It
is never weakened to make a draft pass.

## 3. A human approves every page and every submit

No application page is advanced and nothing is submitted without a clear go-ahead in chat from a person on the team, for that
page. The go-ahead is ordinary conversation, no fixed phrase; if a message is not plainly a go-ahead, ask once before acting.
The tools in this toolkit never click Next or Submit.

## 4. Public employer-published sources only

Read an ATS board or the employer's own careers API (the same data their careers page uses, unauthenticated). Never aggregate
a third-party job marketplace (LinkedIn Jobs, Indeed and the like) to harvest other companies' postings. Reading an employer's
own requisitions from that employer's own endpoint is always allowed, including when the employer is a marketplace company.

## 5. A `Disallow` in robots.txt is final for the sweep

`engine/lib/robots.mjs` checks it before every request of the sweep (any bulk or automated reading of a board). Resolving a
technical barrier is the job; overriding a stated wish is not. Reading ONE page a person hands you is not the sweep: it is
the same as opening that page in a browser, so `engine/ingest.mjs` records the `Disallow` and reads that one page. It never
follows a link from it, never walks a board and never harvests other postings.

## 6. Nothing is shown that nothing has fetched

A requisition reaches the candidate only if something fetched its page and it answered like a live posting, recently
(`engine/lib/liveness.mjs` holds the one definition; a verdict is good for 36 hours). Presence in a sitemap or a board listing
is not evidence that a posting is live. Run `verify-live` on the picks before sending a list. An HTTP 403, 429, 5xx, a timeout
or a robots.txt `Disallow` says something about the server and nothing about the job: `unknown` is never read as dead.

## 7. No em dashes, anywhere

No em dash (U+2014) in chat replies, repository documents, resumes, notes or commit messages. Use commas, colons, semicolons or
parentheses. En dashes in numeric ranges (`$120k–$300k`) are fine. This rule is the same for every client, repository and
artifact; `engine/lib/house-style.mjs` is its one implementation and reads no setting, and `youwork.json` refuses a key that
tries to change it. No file is exempt: data a runner writes is converted to a hyphen by the file writers
(`engine/lib/atomic-write.mjs`, and the runner's own log writer), and a test that needs the character builds it at run time.

## 8. Private stays private

A client's repository is private and never made public; its history is never pushed anywhere public. Nothing personal is put
in a file that ships with the toolkit, and anything that leaves the client's repository goes through the scan of
`engine/lib/leak-scan.mjs` first. A change proposed to the owners' public repository is a pull request from the client's own
copy, and the scan runs before it is opened (a pull request on a public repository is readable by anyone).
