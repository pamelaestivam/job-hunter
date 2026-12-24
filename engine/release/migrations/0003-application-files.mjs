/**
 * 0003-application-files: what a workspace needs before its first application, added to a client created before 2026-12-24.
 *
 * Found preparing the second client: a workspace had no .gitignore, so the 27 MB shared feed and any locally built resume would
 * have been committed; no data/config.json, so a finished resume had no folder and no name; no session settings, so every
 * read-only command asked for permission; and a resume source without the sections the current layout needs, so the first build
 * stopped. This adds only what is MISSING, blank where only the client can answer, and never changes a value that is there.
 * The starter (engine/release/starter) gives a new client the same content; a test holds the two equal.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stripEmDashes } from '../../lib/house-style.mjs';

export const id = '0003-application-files';
export const describe = 'adds .gitignore, data/config.json, session settings and the resume source sections a workspace lacks';

export function up(layout) { return { ...layout }; }

export const GITIGNORE = `# Tools and editors
node_modules/
.DS_Store
__pycache__/
*.pyc
.claude/worktrees/
.claude/settings.local.json

# The shared feed: downloaded again by every engine/pull.mjs, about 27 MB each time. Never commit it.
data/feed/
data/*/feed/

# Private answers kept out of git, and secrets
engine/kit/answers.local.json
*.token
*.secret
.env
.env.*

# Resumes are delivered to the candidate's own Drive folder; a file built here is only a step on the way.
applications/**/*.docx
applications/**/*.pdf
applications/**/*.png
`;

export const SETTINGS = {
  $comment: 'Shared with everyone who opens this repository, so it only pre-approves this toolkit\'s own search and reading commands. Anything that sends something out asks first. Personal choices belong in .claude/settings.local.json.',
  permissions: {
    allow: [
      ...['intake-status', 'pull', 'top20-pool', 'shortlist', 'box', 'coverage', 'kpi', 'verify-data', 'verify-live', 'ingest', 'kit', 'attest', 'resume', 'resume-delivery-status', 'rerender', 'apply']
        .map(x => `Bash(node engine/${x}.mjs:*)`),
      ...['pull', 'verify-live', 'ingest'].map(x => `Bash(NODE_USE_ENV_PROXY=1 node engine/${x}.mjs:*)`),
      'Bash(node engine/release/smoke.mjs:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)',
    ],
  },
};

export const driveConfig = (profile, name) => ({
  $comment: 'Where finished resumes go. folder_id is filled in the first time one is delivered; a folder id is a place, not a password.',
  candidate: profile,
  drive: { folder_name: 'Job search resumes', folder_id: '', folder_url: '', naming: `${name} - <Role> - <Company> - <YYYY-MM-DD>`, format: 'Google Doc, so the candidate can edit it and export a PDF.' },
});

const HEADER = {
  name: '', name_size: 20, tagline_size: 11, contact_size: 10, taglines: {},
  contact: [{ bank: 'identity.location_line' }, { bank: 'identity.phone' }, { bank: 'identity.email' }, { bank: 'links.linkedin', transform: 'url_display' }],
  contact_separator: ' · ',
};
const SECTIONS = {
  education: { heading: 'EDUCATION', lines: [] },
  continuing_education: { heading: 'CONTINUING EDUCATION', lines: [] },
  certifications: { heading: 'CERTIFICATIONS', items: [], lines_default: [], item_separator: '  |  ' },
  languages: { heading: 'LANGUAGES', lines: [] },
};
const GATES = { $comment: 'unbacked_nouns: words postings use that this record does not back; a tagline or skills heading may not borrow one. tagline_needs_language_demand: words the tagline may carry only when the posting asks for the languages.', unbacked_nouns: [], tagline_needs_language_demand: [] };

/** Pure: the resume source with every missing part added. Returns { source, added }. */
export function upSource(source) {
  const next = structuredClone(source);
  const added = [];
  const fill = (obj, defaults, prefix) => {
    for (const [k, v] of Object.entries(defaults)) if (!(k in obj)) { obj[k] = structuredClone(v); added.push(prefix + k); }
  };
  next.header ??= {};
  fill(next.header, HEADER, 'header.');
  fill(next, { standing_sections_v2: SECTIONS, gates: GATES }, '');
  return { source: next, added };
}

/** Pure: the ignore file with every missing line added at the end. A line the client removed on purpose stays removed by commenting it out. */
export function upIgnore(text) {
  const have = new Set(text.split('\n').map(l => l.replace(/^#\s*/, '').trim()));
  const missing = GITIGNORE.split('\n').filter(l => l && !l.startsWith('#') && !have.has(l));
  return { text: missing.length ? `${text.replace(/\n*$/, '\n')}\n# Added by toolkit update ${id}\n${missing.join('\n')}\n` : text, missing };
}

/** Apply to the client's files on disk. */
export function upFiles(root, layout) {
  const out = [];
  const put = (rel, text, what) => {
    const f = join(root, rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, stripEmDashes(text));
    out.push(`${rel}: ${what}`);
  };
  const json = v => JSON.stringify(v, null, 2) + '\n';
  const ignore = join(root, '.gitignore');
  if (!existsSync(ignore)) put('.gitignore', GITIGNORE, 'new');
  else {
    const { text, missing } = upIgnore(readFileSync(ignore, 'utf8'));
    if (missing.length) put('.gitignore', text, missing.join(', '));
  }
  const name = layout.people?.find(p => p.role === 'candidate')?.name ?? '<Candidate>';
  if (!existsSync(join(root, 'data/config.json'))) put('data/config.json', json(driveConfig(layout.profile, name)), 'new, with no Drive folder yet');
  if (!existsSync(join(root, '.claude/settings.json'))) put('.claude/settings.json', json(SETTINGS), 'new');
  const src = `${layout.dirs?.kit ?? 'engine/kit'}/resume-source.json`;
  if (existsSync(join(root, src))) {
    const { source, added } = upSource(JSON.parse(readFileSync(join(root, src), 'utf8')));
    if (added.length) put(src, json(source), added.join(', '));
  }
  return out;
}
