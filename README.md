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

Anyone may open a pull request (a new employer, a reader fix); people with write access may merge one. The files here are generated from the
maintainers' private repository and overwritten from it, so an accepted change is made there too.
