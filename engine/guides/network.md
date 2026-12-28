# The people you know: how a referral starts

A referral is the best chance into a company: the person's name travels with the resume, and a human reads it first. A cold application competes with hundreds of
others. So before an application goes out, the question is: who do I know there?

This tool answers it from the people you give it. It never reads LinkedIn or any other network, never sends a message, and keeps the contacts in your private
workspace. You send every message yourself, from your own account, to one person at a time.

## 1. Bring your connections in (5 minutes, once, then again every few months)

LinkedIn: **Settings, Data privacy, Get a copy of your data, pick "Connections", Request archive.** LinkedIn emails a link in about ten minutes; download the file
(`Connections.csv`) anywhere. Then:

```
node engine/network.mjs import <the file>
```

A phone or webmail address book exported as a table works too. Someone who is not on the list is added by hand:
`node engine/network.mjs add "Name" --company=... --title=... --relation="worked together at ..."`.

Import again after a new export: nobody is duplicated, nothing you wrote is lost, and people who changed jobs are named. **A new job is the best reason to write to someone.**

## 2. Say how well you know the people who matter

Most of a connection list is names you met once. Rate the ones you would write to:

```
node engine/network.mjs rate "<name>" strong     # would answer today, knows my work
node engine/network.mjs rate "<name>" good       # would answer, a real connection
node engine/network.mjs rate "<name>" faint      # a name on a list
```

The order of every path below follows the rating, so ten minutes here is worth more than anything else in the tool.

## 3. See where you know someone

```
node engine/network.mjs paths                    # open roles at employers where you know someone, best first, with the apply link
node engine/network.mjs match <code>             # who, and why they are first
node engine/network.mjs employers                # where the network is dense, even with no role open today
```

The daily screen (`/today`) puts "ask a person first" ahead of "apply cold" whenever a role on your list is at an employer where you know someone.

## 4. Ask well

`node engine/network.mjs brief <code>` writes the facts and the session drafts the message from them. What a good ask is:

- **One request, easy to say no to.** Ten minutes to ask about the team, or to pass your resume to the hiring manager. Never "can you get me a job".
- **Specific.** The role, a sentence on why it fits you, the link. A forwardable blurb they can paste without editing.
- **Honest.** Only shared history that is real. If you were not close, say how you know them.
- **Short.** A message that fits on a phone screen without scrolling.
- **After, not before, you apply:** when you have already applied, the ask is "would you pass my resume to the team?".

You send it. Then record it, so the follow-up is not forgotten:

```
node engine/network.mjs log "<name>" --code=<code> --status=sent
```

## 5. Follow up once

A week after, if there is no answer, one short line. Record that line with the same command (`log "<name>" --code=<code> --status=sent` again): it marks the first ask as
followed up and the person is never listed as waiting again for that role. After that leave it: `node engine/network.mjs due` lists who is waiting. When they answer:
`--status=replied`, `referred` (they passed it on) or `declined` (then they are left alone for that role). With no `--code` the answer goes on the latest ask.

The tool only works in your own workspace: it refuses in the shared public repository, because a contact list must never be committed there. The roles it matches people to are
the ones whose pages were opened in the last day and a half, the same as every other list.

## 6. Where there is no one

Most roles will not have a contact. That is normal. The other routes into a company are in the inbound-sourcing skill: a recruiter message, the employer's own alumni,
and a person on the team you ask for a conversation (not a job). `node engine/network.mjs employers` shows which employers are worth that first message because
you already know someone nearby.
