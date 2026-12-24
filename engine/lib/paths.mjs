/**
 * THE one place that knows where a client's files live and what the repositories are called (docs/33, DR-2; phase 1a, 2026-12-11).
 *
 * Every value comes from `youwork.json` at the repository root, found from this file's own location, or from YOUWORK_ROOT when a
 * test or a second client's checkout points somewhere else. In the first client's repository the file holds that client's values, so nothing moved: the
 * point of this module is that the next client's repository changes ONE file instead of forty.
 *
 * Phase 1a (2026-12-11) routed the profile path (and the profile id a command defaults to) and the owner and repository names.
 * Phase 1b (same day) routed the four client folders: the client's working folder (`dirs.client`), her application kits
 * (`dirs.applications`), the Hark folder (`dirs.hark`) and the personal kit files (`dirs.kit`: answer bank, resume source,
 * practice bank). engine/gate.mjs (checkNoClientLiterals) fails a NEW literal of any of these kinds outside this module.
 *
 * The data directory stays in lib/store.mjs (DATA_DIR, YOUWORK_DATA_DIR), whose seam already works; DATA_DIR here is the same
 * definition, imported, never recomputed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The checkout this module belongs to. YOUWORK_ROOT wins, so a synthetic client in a scratch folder can be run with today's code. */
export const ROOT = process.env.YOUWORK_ROOT ? resolve(process.env.YOUWORK_ROOT) : resolve(HERE, '..', '..');

/**
 * Neutral values, used only when no youwork.json exists (a fixture folder, a fresh toolkit checkout before setup). They name no
 * client: every real checkout carries its own youwork.json, and this file ships in the toolkit, so it cannot hold any client's
 * values (the owners, 2026-12-12: "Why would we have our names there in the first place?").
 */
export const LAYOUT_DEFAULTS = Object.freeze({
  layout_version: 1,
  profile: 'candidate',
  github: Object.freeze({
    owner: 'owner',
    private_repo: 'owner/private',
    runner_repo: 'owner/runner',
  }),
  user_agent_contact: 'https://example.invalid/youwork-client',
  dirs: Object.freeze({
    client: 'clients/candidate',
    applications: 'applications',
    hark: 'hark',
    kit: 'engine/kit',
  }),
  people: Object.freeze([
    Object.freeze({ id: 'candidate', name: 'Candidate', role: 'candidate', default_payer: true, ledger_approver: true }),
  ]),
});

/**
 * NO EM DASHES is universal (the coach, 2026-12-11: "this must be a rule for all clients and repos and artifacts and all").
 * engine/lib/house-style.mjs is its one implementation and reads no setting; a layout that tries to carry one is refused here,
 * so a client cannot switch the rule off by configuration.
 */
const STYLE_KEY = /em[_-]?dash|house[_-]?style|punctuation/i;
const settingKeys = v => (v && typeof v === 'object')
  ? Object.entries(v).flatMap(([k, x]) => [k, ...settingKeys(x)])
  : [];

function readLayout(root) {
  const file = join(root, 'youwork.json');
  if (!existsSync(file)) return { ...LAYOUT_DEFAULTS, source: 'defaults' };
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  for (const k of ['profile', 'github']) {
    if (raw[k] === undefined) throw new Error(`${file} has no "${k}"; every client layout names its profile and its repositories`);
  }
  for (const k of ['owner', 'private_repo', 'runner_repo']) {
    if (typeof raw.github[k] !== 'string' || !raw.github[k]) throw new Error(`${file}: github.${k} must be a non-empty string`);
  }
  if (raw.github.feed_repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(raw.github.feed_repo)) throw new Error(`${file}: github.feed_repo must be owner/name`);
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(raw.profile)) throw new Error(`${file}: profile "${raw.profile}" is not a plain id`);
  const styleKey = settingKeys(raw).find(k => STYLE_KEY.test(k));
  if (styleKey) throw new Error(`${file}: "${styleKey}" looks like a writing-style setting. The no-em-dash rule is the same for every client, repository and artifact (owners, 2026-12-11) and is not a setting; remove the key`);
  // A layout file states every value; nothing silently falls back to the first client's (review 2026-12-11: a client whose file
  // left out `people` got the candidate and the coach as approvers, and one without `user_agent_contact` sent an owner's address).
  for (const k of ['user_agent_contact', 'dirs', 'people']) {
    if (raw[k] === undefined) throw new Error(`${file} has no "${k}"; a layout file states every value, none is borrowed from another client`);
  }
  for (const k of Object.keys(LAYOUT_DEFAULTS.dirs)) {
    if (raw.dirs[k] === undefined) throw new Error(`${file}: dirs.${k} is missing; a layout file states every folder`);
  }
  const dirs = { ...raw.dirs };
  for (const [k, v] of Object.entries(dirs)) {
    if (typeof v !== 'string' || !/^[a-z0-9][a-z0-9_.-]*(\/[a-z0-9][a-z0-9_.-]*)*$/i.test(v)) throw new Error(`${file}: dirs.${k} "${v}" must be a plain relative path`);
  }
  const people = raw.people;
  if (!Array.isArray(people) || !people.length || people.some(p => !/^[a-z0-9][a-z0-9_-]*$/.test(p?.id ?? '') || typeof p.name !== 'string')) {
    throw new Error(`${file}: people must be a list of {id, name} with plain lowercase ids`);
  }
  // Review 2026-12-11: a string "false" read as true, a repeated id could add an approver under another name, and `cto` is
  // already the ledger's own signer. Flags are booleans, ids are unique, and `cto` is reserved.
  for (const p of people) for (const f of ['default_payer', 'ledger_approver', 'mailbox']) {
    if (p[f] !== undefined && typeof p[f] !== 'boolean') throw new Error(`${file}: people "${p.id}" ${f} must be true or false`);
  }
  if (new Set(people.map(p => p.id)).size !== people.length) throw new Error(`${file}: people ids must be unique`);
  if (people.some(p => p.id === 'cto')) throw new Error(`${file}: the id "cto" is reserved for the work ledger's own signer`);
  if (people.filter(p => p.default_payer).length !== 1) throw new Error(`${file}: exactly one person is the default_payer`);
  if (!people.some(p => p.ledger_approver)) throw new Error(`${file}: at least one person is a ledger_approver`);
  return { ...LAYOUT_DEFAULTS, ...raw, github: { ...raw.github }, dirs, people, source: file };
}

/** The parsed layout, read once per process. */
export const LAYOUT = Object.freeze(readLayout(ROOT));

/**
 * The ONE client this process serves (2026-12-13, the one-process-one-client rule). Several modules read the client's files when
 * they are imported (lib/lanes.mjs, lib/years-floor.mjs, lib/geo.mjs, engine/kit.mjs, lib/language-seat.mjs), so the client
 * must be fixed before any of them loads, and this module loads first. A `--profile=<id>` (or `--profile <id>`) on the command
 * line, or YOUWORK_PROFILE, is read HERE; before this, scout's --profile changed only the profile scout read while every
 * import-time reader went on reading the layout's profile, so one run could judge with two clients' values.
 */
function profileFromArgs(argv = process.argv) {
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i].startsWith('--profile=') ? argv[i].slice('--profile='.length)
      : argv[i] === '--profile' && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
    // A plain id names a client; a path (the Market tools take --profile <file>) is that command's own input, not a client.
    if (v !== null && /^[a-z0-9][a-z0-9_-]*$/i.test(v)) return v;
  }
  return null;
}
const envProfile = /^[a-z0-9][a-z0-9_-]*$/i.test(process.env.YOUWORK_PROFILE ?? '') ? process.env.YOUWORK_PROFILE : null;
export const PROFILE_ID = profileFromArgs() ?? envProfile ?? LAYOUT.profile;

/** The directory that holds profile files. */
export const PROFILE_DIR = join(ROOT, 'engine', 'profile');

/** The path of a profile file; the default profile when no id is given. */
export function profilePath(id = PROFILE_ID) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(String(id))) throw new Error(`profile id "${id}" is not a plain id`);
  return join(PROFILE_DIR, `${id}.json`);
}

/** The profile's commute box (engine/profile/<id>.box.json): the place lists lib/geo.mjs reads. */
export function profileBoxPath(id = PROFILE_ID) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(String(id))) throw new Error(`profile id "${id}" is not a plain id`);
  return join(PROFILE_DIR, `${id}.box.json`);
}

/** The same path relative to ROOT, with forward slashes, for records that name a file rather than open it. */
export function profileRelPath(id = PROFILE_ID) {
  return `engine/profile/${id}.json`;
}

/** Repository identity: who owns the repositories, the private one that holds the data, the public one that runs the sweeps. */
export const GITHUB_OWNER = LAYOUT.github.owner;
export const PRIVATE_REPO = LAYOUT.github.private_repo;
export const RUNNER_REPO = LAYOUT.github.runner_repo;
/**
 * The public repository that publishes the shared postings feed. It is the runner repository unless the layout names its own
 * (`github.feed_repo`, 2026-12-24): people outside the owners may be given a role on the feed repository, and nobody but the owners
 * may ever have one on a repository that stores a key to a private one, so the two must be able to be different.
 */
export const FEED_REPO = LAYOUT.github.feed_repo ?? RUNNER_REPO;

/** The contact address the sweep's user agent carries to employer servers. */
export const USER_AGENT_CONTACT = LAYOUT.user_agent_contact;

/**
 * The four client folders, each relative to ROOT (`*_REL`, for records and messages that name a file) and absolute (for code
 * that opens one). A function that takes its own `root` (a test fixture, a scratch checkout) joins that root with the `*_REL`
 * value, never with the absolute one.
 */
export const CLIENT_DIR_REL = LAYOUT.dirs.client;
export const APPLICATIONS_DIR_REL = LAYOUT.dirs.applications;
export const HARK_DIR_REL = LAYOUT.dirs.hark;
export const KIT_DIR_REL = LAYOUT.dirs.kit;
export const CLIENT_DIR = join(ROOT, CLIENT_DIR_REL);
export const APPLICATIONS_DIR = join(ROOT, APPLICATIONS_DIR_REL);
export const HARK_DIR = join(ROOT, HARK_DIR_REL);
export const KIT_DIR = join(ROOT, KIT_DIR_REL);

/** A file in the client's working folder (COACH-LOG.md, the work ledger, the tracker), absolute. */
export const clientPath = (...parts) => join(CLIENT_DIR, ...parts);
/** The same, relative to ROOT with forward slashes. */
export const clientRelPath = (...parts) => [CLIENT_DIR_REL, ...parts].join('/');
/** A path under the Hark folder, relative to ROOT with forward slashes (join it with your own root to open it). */
export const harkRelPath = (...parts) => [HARK_DIR_REL, ...parts].join('/');
/** The personal kit files: the answer bank, the resume source and the practice bank. */
export const KIT_FILES = Object.freeze({ answerBank: 'answer-bank.json', resumeSource: 'resume-source.json', practiceBank: 'practice-bank.json', claimRules: 'claim-rules.json', tailorNotes: 'tailor-notes.json' });
/** A personal kit file relative to ROOT with forward slashes, e.g. kitRelPath(KIT_FILES.answerBank). */
export const kitRelPath = name => `${KIT_DIR_REL}/${name}`;
/** The same, absolute. */
export const kitPath = name => join(KIT_DIR, name);

/**
 * The team (youwork.json `people`): who shares the funnel page, whose Claude account pays for a role by default, who works
 * through the mailbox, and who approves a concession or deferral in the work ledger. Ids are what records store; names are what
 * a message says.
 */
export const PEOPLE = Object.freeze(LAYOUT.people.map(p => p.id));
export const personName = id => LAYOUT.people.find(p => p.id === id)?.name ?? String(id);
/** The id of the first person with this role (`candidate`, `coach`), or null. Code names a role, never a person. */
export const roleId = role => LAYOUT.people.find(p => p.role === role)?.id ?? null;
/** The name of the first person with this role, or `the <role>` when the team has nobody in it. */
export const roleName = role => LAYOUT.people.find(p => p.role === role)?.name ?? `the ${role}`;
export const DEFAULT_PAYER = LAYOUT.people.find(p => p.default_payer).id;
export const MAILBOX_PEOPLE = Object.freeze(LAYOUT.people.filter(p => p.mailbox).map(p => p.id));
/** Who may approve a concession or deferral in the work ledger. Both owners since 2026-12-11 (one-team authority). */
export const LEDGER_APPROVERS = Object.freeze(LAYOUT.people.filter(p => p.ledger_approver === true).map(p => p.id));
