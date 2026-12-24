# What a top candidate would have done: proposals they agree with, correct or drop

Nobody writes well about themselves from a blank page. So the session goes first. For **every** job on the record it proposes what the best
person in that seat would have done, told as a short story with the number left open, and the candidate or the coach answers: yes, close, or
no. Always offer this; never wait to be asked.

A proposal is a question. It says what usually makes this seat great, not what happened. It becomes a fact only when a person who knows says
so, with the detail that makes it theirs. Until then no tool will use it: the claim check, the resume build and the intake check all stop on
an entry marked `PROPOSED` or with an open blank such as `[number]`.

## Preparing the proposals (before they arrive, when the record already has something to read)

1. **Read** what is known about the job: their resume, a public profile capture, their notes. Then read what the postings they want keep
   asking for: `node engine/top20-pool.mjs` and the requirement lines of ten good ones.
2. **Think about the seat, not the title.** At this kind of company, this size, this level, what does the person everybody wants to keep do that the
   average one does not? They usually: found the problem before it was assigned; changed how something works and it stayed changed; changed a
   senior person's mind with evidence; made other people faster; were trusted with something above the title.
3. **Write four to six per recent job, two or three per older one**, in `clients/<profile>/03-experience-proposals.md`. Start from what they already
   say they did and take it to the level a top person would tell it; then add one or two they have not mentioned and the seat usually has.
4. **Check the set** against the postings they want: each thing those postings ask for again and again has a proposal somewhere, if the job could have held it.

## One proposal

```
### 2. The forecast people started to trust                                   PROPOSED
Say it like this: Rebuilt the quarterly forecast around [what drove it], which cut the miss from [number]% to [number]% in [how long],
and gave [who] the confidence to [the decision].
The story: what was wrong, what you noticed that others had not, what you changed, who resisted, what they decided because of it.
From: their profile says accuracy improved 15% over a year. The rest is what usually sits behind a result like that.
Settle it: what was the miss before you started, and how was it measured? Who used the forecast for a decision?
Answers a posting that asks for: forecasting, executive audience, process improvement
```

- `From` says plainly which part is theirs already and which part is only the usual shape of such work.
- The blanks are the numbers and the names. **Never put a figure in a blank, and never offer a range to choose from**: an offered number gets accepted.
- `Settle it` is a question only somebody who was there can answer.

## Going through them, two at a time

1. Read it aloud and ask: **"Did something like this happen? Yes, close, or not at all?"**
2. **Yes or close:** ask the `Settle it` question before moving on. A quick "yes, sounds good" with no detail is not a fact yet; ask what it was called,
   who read it, what changed. Their words replace yours.
3. **Fill the blanks from what they know.** The number is always theirs. If they do not have one, they may work it out from facts they state (reports a month, hours each, people
   using it): do the sum with them, write "about", and keep how it was worked out in the entry. You never supply a figure or one of its parts. If it cannot be worked out,
   the sentence goes without a number.
4. **No:** mark it `NO` and never propose it again. A "no" is worth asking once: "what was it instead?" That is often the best story.
5. **The candidate and the coach have the same authority.** Either one can agree, correct or drop. Write who said it and when. If they disagree about
   what happened, the smaller version stands until they settle it.

The bar for every line that passes: **could the candidate tell this story for two minutes, with somebody asking why after every sentence?** They read the finished ones aloud
once, because the interview will be with them.

## Writing down what was agreed

- In the proposals file: `PROPOSED` becomes `CONFIRMED <date> by <name>`, with the wording they agreed to, or `NO <date> by <name>`.
- In `engine/kit/answer-bank.json` `evidence_bank`: one entry each, plain sentences, with the number, compared with what, over what period, and their part.
- In `engine/kit/resume-source.json`: a bullet that opens with what was done and carries the result, its `evidence` naming the entry.
- For interviews: the story stays in the proposals file, and `/practice` and `/interview` use it.

## What usually makes the seat great

| Seat | What the best people in it did | How it is measured |
|---|---|---|
| Planning and analysis | built the model leaders actually use; explained the miss before being asked; replaced a manual report | forecast error, days to close or report, hours saved, decisions made from it |
| Finance partner to a function | said no with a better option; tied spend to a result; got invited to the planning, not only the review | margin or savings, spend moved, plans changed |
| Accounting and control | closed faster with fewer errors; fixed the cause, not the entry; got through an audit with nothing found | days to close, adjustments, audit findings |
| Systems and automation | removed a whole step; others adopted it; it still runs | hours, error rate, people using it |
| Marketing | found the message or the channel that moved the number; stopped what did not work | pipeline, cost per result, conversion |
| Product | cut the scope to the thing that mattered; changed direction on evidence | adoption, retention, time to ship |
| Operations | took out the bottleneck; made the process survive without them | cycle time, cost per unit, errors |
| Sales and customer work | opened an account nobody could; saved one that was leaving | revenue, renewal, time to close |
| Engineering and data | made it simpler and it scaled; prevented the outage | latency, cost, incidents, users |
| Leading people | somebody they developed was promoted; the team kept its best | promotions, retention, delivery |

A `*-competency-model` skill for the kind of role, when there is one, says more about what that seat rewards.
