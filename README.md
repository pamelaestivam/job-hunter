# job-hunter

A shared job search engine and a daily feed of public job postings in the San Francisco Bay Area.

## What is here

- `engine/`: the search engine. It reads employers' own public job boards and careers pages, never a job marketplace, and
  honours every employer's robots.txt.
- `engine/registry/companies.json`: the employers it reads and how. It holds no ranking and no personal notes.
- `engine/profile/feed.json` and `feed.box.json`: the broad job families and the Bay Area box the shared feed keeps.
- `.github/workflows/feed.yml`: reads every employer and publishes `postings.json.gz` on the release `feed-latest`.
  It uses no secret and opens no other repository.
- `.github/workflows/harvest.yml`: once a day reads every posting on tens of thousands of employers' own public job boards and
  publishes them as one SQLite file, `lake-merged-<run>.sqlite.gz` on the release `market-lake`, with `market-health.json` and
  `market-integrity.md` beside it.

No workflow here uses a stored key, and none may: anyone with write access to a repository can use every key stored in it.

## How a person uses it

Each person keeps their own private repository with their own profile, commute box and resume. Their Claude session
downloads the latest feed and scores it privately:

```
node engine/feed-pull.mjs              # downloads postings.json.gz into data/feed/ and the employer list
YOUWORK_FEED=data/feed/postings.json.gz node engine/scout.mjs
```

Nothing personal is ever sent here.

## Contributing

Everyone on the team may open a pull request and merge it once the list in [`CONTRIBUTING.md`](CONTRIBUTING.md) is true; work through pull requests, not pushes to `main`. Read
[`CONTRIBUTING.md`](CONTRIBUTING.md) first: nothing about a person goes in this public repository, and no key is ever stored here.

The one part that is yours alone is the employer list: `node engine/employer.mjs add <board address> --name "Acme"` checks that the board answers and adds
a row that every rebuild keeps. The rest of the files are generated from the maintainers' private repository and overwritten from it, so a change to the
engine, a reader or a workflow is made there too (the pull request says who is bringing it across).
