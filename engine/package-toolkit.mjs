#!/usr/bin/env node
/**
 * package-toolkit.mjs: build the toolkit release (the shared engine a new client starts from) from this repository.
 *
 *   node engine/package-toolkit.mjs --check          build in memory, scan, print counters; exit 1 if anything is refused
 *   node engine/package-toolkit.mjs --out <dir>      write the release into <dir> (an empty folder); nothing is published
 *
 * Where a release goes (the owners, 2026-12-12): the PUBLIC runner repository holds the toolkit, beside the runner shells,
 * and each client has one private repository of their own. So everything this writes is treated as public.
 *
 * What ships is an ALLOWLIST (engine/release/manifest.json `toolkit`). Each listed file must then pass every gate, and one
 * refusal stops the whole release (exit 1, nothing written), because a public file cannot be made private again:
 *
 *   1. no team name and no private string: engine/lib/leak-scan.mjs (the client's private terms, the private repository,
 *      the answer bank's contact and work history) plus every name in youwork.json `people`, whole words, any case;
 *   2. no em dash (universal rule, engine/lib/house-style.mjs);
 *   3. every relative import of a shipped module is shipped too (a release that cannot load is not a release); a dynamic
 *      import may point outside only when the manifest names it in `optional_imports`, with the reason;
 *   4. the rules a client session loads (engine/release/rules/universal.md and shared.md, written in roles and holding no
 *      client's stories) ship as engine/rules/ and pass gates 1 and 2 like any file; a test maps every rule title of the
 *      universal and shared layers of CLAUDE.md to them (sources.json), so a new rule cannot silently miss the toolkit;
 *   5. what a client session can run (commands, agents, skills) ships into .claude/ from engine/release/claude/sources.json, which
 *      names every file of this repository's .claude/ as same, neutral or not shipped with the reason (a test holds it);
 *   6. the client starter (engine/release/starter/) ships as blank templates: it holds placeholders, never a value.
 *
 * Counters on both sides: listed, shipped, refused, scan hits, generated.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leakTerms, readBank, scanForLeaks } from './lib/leak-scan.mjs';
import { DATA_DIR, loadDataOrSync } from './lib/loaders.mjs';
import { LAYOUT, ROOT } from './lib/paths.mjs';
import { stripEmDashesText } from './lib/house-style.mjs';

const DASH = String.fromCharCode(0x2014);
export const MANIFEST = 'engine/release/manifest.json';
export const STARTER_DIR = 'engine/release/starter';
export const RULES_DIR = 'engine/release/rules';
export const SESSION_DIR = 'engine/release/claude';
export const SESSION_TYPES = ['commands', 'agents', 'skills'];

export const readManifest = (root = ROOT) => JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'));

/**
 * What a public file may not hold: term -> why. `prose` adds the employers the client has applied to or built a kit for
 * (data/pipeline.json): an employer's name in adapter code says nothing about the client, the same name in a rule's story
 * says where they applied (docs/33 DR-17). Requisition numbers are refused everywhere.
 */
export function toolkitTerms(root = ROOT, layout = LAYOUT, bank = readBank(root, layout), { prose = false, dataDir = DATA_DIR } = {}) {
  const terms = leakTerms(bank, layout, { places: false });
  for (const p of layout.people ?? []) {
    for (const v of [p.name, p.id]) if (v && v.length >= 3) terms.set(v.toLowerCase(), 'a team name in youwork.json');
  }
  const put = (t, why) => { t = String(t ?? '').trim().toLowerCase(); if (t.length >= 3 && !terms.has(t)) terms.set(t, why); };
  // Her history by the short names a comment uses (the first words of an employer), not only the bank's full strings (review
  // 2026-12-12): the leading two words of every employer, and the first word when it is a name rather than a common word.
  for (const w of bank?.work_history ?? []) {
    const words = String(w?.company ?? '').split(/\s+/).filter(Boolean);
    if (words.length >= 2) put(words.slice(0, 2).join(' '), 'an employer in the client\'s work history');
    if (words[0] && words[0].length >= 5 && !COMMON_WORD.test(words[0])) put(words[0], 'an employer in the client\'s work history');
  }
  // Her schools and courses at any length: a course name says who took it.
  for (const e of bank?.education ?? []) for (const k of ['school', 'form_name', 'field']) put(e?.[k], 'the client\'s education');
  const seen = loadDataOrSync('seen', {}, dataDir) ?? {};
  for (const [key, row] of Object.entries(loadDataOrSync('pipeline', {}, dataDir) ?? {})) {
    const req = String(key).split(':').pop();
    if (/\d{5,}/.test(req) || /^[A-Z]{1,3}\d{5,}$/i.test(req)) put(req, 'a requisition the client worked');
    // Her pick codes (a letter and the requisition's number, e.g. a submitted role's code in a comment).
    const n = (seen.entries ?? seen)[key]?.pick_n;
    if (Number.isInteger(n) && n >= 100) for (const L of PICK_LETTERS) put(`${L}${n}`, 'a pick code of a role the client worked');
    // A long title is specific to the role; a short one ("Growth Marketing Manager") is an ordinary phrase.
    if (row?.title && row.title.length >= 26) put(row.title, 'the title of a role the client worked');
    if (prose && row?.company && row.company.length >= 3) put(row.company, 'an employer the client worked');
  }
  return terms;
}

const PICK_LETTERS = ['A', 'B', 'C', 'D', 'E', 'W'];
const COMMON_WORD = /^(?:the|first|global|united|american|national|international|general|metal|events?|services?|group|solutions?)$/i;
const PICK_CODE = /\b[A-EWU]\d{2,5}\b/;
/** A line of a comment about the client's own work, which is where an employer's name says where they applied. */
const OWN_WORK = /\b(?:kits?|resumes?|cover letters?|interview(?:s|ed)?|applied to)\b/i;

/**
 * In code an employer's name is ordinary (an adapter reads that employer); beside a pick code, or a word for the
 * client's own work (kit, resume, interview), it is a story of where the client applied. Returns the employers named on such a line.
 */
export function applicationStories(text, employers) {
  const out = [];
  String(text).split('\n').forEach((ln, i) => {
    if (!PICK_CODE.test(ln) && !OWN_WORK.test(ln)) return;
    const low = ln.toLowerCase();
    for (const e of employers) if (new RegExp(`(^|[^a-z0-9])${e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(low)) out.push(`line ${i + 1}: ${e}`);
  });
  return out;
}

/** The employers the client has worked (pipeline), lowercase. */
export function workedEmployers(dataDir = DATA_DIR) {
  return [...new Set(Object.values(loadDataOrSync('pipeline', {}, dataDir) ?? {}).map(r => String(r?.company ?? '').toLowerCase()).filter(c => c.length >= 3))];
}

export const relImports = src => {
  const stat = [], dyn = [];
  for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|(?:^|\n)\s*import\s+['"](\.[^'"]+)['"]/g)) stat.push(m[1] || m[2]);
  for (const m of src.matchAll(/import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) dyn.push(m[1]);
  return { stat, dyn };
};

function walk(dir, root) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p, root) : [relative(root, p)];
  });
}

/**
 * What a client session can run: [{ from, to }] for every command, agent and skill that ships (engine/release/claude/sources.json).
 * `same` ships the owners' own file, `neutral` the version in engine/release/claude/, and `toolkit_only` entries come from there too.
 */
export function sessionFiles(root = ROOT, sources = JSON.parse(readFileSync(join(root, SESSION_DIR, 'sources.json'), 'utf8'))) {
  const out = [];
  const add = (type, name, base) => {
    const dir = join(base, type);
    if (type !== 'skills') { out.push({ from: `${dir}/${name}.md`, to: `.claude/${type}/${name}.md` }); return; }
    const files = walk(join(root, dir, name), root);
    // A skill named here with no folder is reported by the caller as a missing file, never skipped in silence.
    if (!files.length) out.push({ from: `${dir}/${name}/SKILL.md`, to: `.claude/${type}/${name}/SKILL.md` });
    for (const f of files) out.push({ from: f, to: `.claude/${type}/${relative(dir, f)}` });
  };
  for (const type of SESSION_TYPES) {
    for (const [name, how] of Object.entries(sources[type] ?? {})) {
      if (how === 'same') add(type, name, '.claude');
      else if (how === 'neutral') add(type, name, SESSION_DIR);
    }
  }
  for (const key of Object.keys(sources.toolkit_only ?? {})) { const [type, name] = key.split('/'); add(type, name, SESSION_DIR); }
  return out;
}

/** Build the release in memory. Returns { files: [{path, content}], counters, problems }. Writes nothing. */
export function buildToolkit({ root = ROOT, layout = LAYOUT, bank = null, manifest = null, extra = [], session = true } = {}) {
  const man = manifest ?? readManifest(root);
  const theBank = bank ?? readBank(root, layout);
  const terms = toolkitTerms(root, layout, theBank);
  const proseTerms = toolkitTerms(root, layout, theBank, { prose: true });
  const employers = workedEmployers();
  const counters = { listed: 0, shipped: 0, refused: 0, scan_hits: 0, generated: 0 };
  const problems = [];
  const files = [];
  const listed = new Set(man.toolkit);
  const optional = man.optional_imports ?? {};
  const gate = (path, content, kind, allow = []) => {
    // A product name that contains an employer's name ("Google Doc") is not that employer; the manifest lists such phrases.
    // `allow` is an extra file's own list of exact public strings (the shared runner repository's name, which is public by
    // definition); they are removed before the scan and nothing else is.
    // A Python tool here is mostly prose: no adapter lives in one, so an employer's name in it is a story (review 2026-12-24: seven
    // comments named resumes she had sent, and passed as code).
    const prose = /\.(?:md|py)$/.test(path);
    const base = allow.reduce((t, ph) => t.split(ph).join(''), content);
    const phrased = (man.prose_allow ?? []).reduce((t, ph) => t.replace(new RegExp(ph, 'gi'), ''), base);
    // In a Python layout tool `meta` is the line under a role; the employer is always written "Meta".
    const text = !prose ? base : path.endsWith('.py') ? phrased.replace(/meta|META/g, '') : phrased;
    const hits = [...scanForLeaks(text, prose ? proseTerms : terms), ...(prose ? [] : applicationStories(phrased, employers).map(() => 'an employer beside a pick code or in a line about her own work'))];
    if (hits.length) { counters.refused++; counters.scan_hits += hits.length; problems.push(`${path}: ${hits.length} protected string(s), from: ${[...new Set(hits)].join(', ')}`); return false; }
    if (content.includes(DASH)) { counters.refused++; problems.push(`${path}: an em dash (the rule is universal)`); return false; }
    files.push({ path, content, kind });
    return true;
  };
  for (const path of man.toolkit) {
    counters.listed++;
    const abs = join(root, path);
    if (!existsSync(abs)) { counters.refused++; problems.push(`${path}: listed and does not exist`); continue; }
    const content = readFileSync(abs, 'utf8');
    if (path.endsWith('.mjs')) {
      const { stat, dyn } = relImports(content);
      const out = p => relative(root, resolve(dirname(abs), p));
      const missing = stat.map(out).filter(p => !listed.has(p));
      const dynMissing = dyn.map(out).filter(p => !listed.has(p) && !optional[p]);
      if (missing.length || dynMissing.length) { counters.refused++; problems.push(`${path}: imports ${[...missing, ...dynMissing].join(', ')}, which does not ship`); continue; }
    }
    if (gate(path, content, 'file')) counters.shipped++;
  }
  // The rules a client session loads: written for the toolkit in roles, with no client's stories
  // (engine/release/rules/; sources.json maps every rule title of CLAUDE.md's universal and shared layers to them).
  for (const layer of ['universal', 'shared']) {
    const src = join(root, RULES_DIR, `${layer}.md`);
    if (!existsSync(src)) { counters.refused++; problems.push(`${RULES_DIR}/${layer}.md: missing`); continue; }
    if (gate(`engine/rules/${layer}.md`, readFileSync(src, 'utf8'), 'rules')) counters.generated++;
  }
  // What a client session can run. `session: false` is the shared feed workspace, where nobody runs a candidate's session.
  if (session) for (const { from, to } of sessionFiles(root)) {
    if (!existsSync(join(root, from))) { counters.refused++; problems.push(`${from}: named in ${SESSION_DIR}/sources.json and does not exist`); continue; }
    if (gate(to, readFileSync(join(root, from), 'utf8'), 'session')) counters.generated++;
  }
  // The blank starter a new client is created from.
  for (const path of walk(join(root, STARTER_DIR), root)) {
    if (gate(path, readFileSync(join(root, path), 'utf8'), 'starter')) counters.generated++;
  }
  // Extra files a caller adds (the shared feed workspace, engine/release/build-feed-workspace.mjs), through the same scan.
  for (const x of extra) if (gate(x.path, x.content, x.kind ?? 'extra', x.allow ?? [])) counters.generated++;
  const version = man.version;
  const index = { version, files: files.map(f => ({ path: f.path, kind: f.kind, sha256: createHash('sha256').update(f.content).digest('hex') })) };
  files.push({ path: 'engine/release/RELEASE.json', content: JSON.stringify(index, null, 2) + '\n', kind: 'index' });
  return { files, counters, problems, version };
}

export function main(argv = process.argv.slice(2), root = ROOT) {
  const outAt = argv.indexOf('--out');
  const out = outAt >= 0 ? argv[outAt + 1] : null;
  if (!out && !argv.includes('--check')) { console.error('usage: node engine/package-toolkit.mjs --check | --out <empty dir>'); return 2; }
  const r = buildToolkit({ root });
  const c = r.counters;
  console.log(`toolkit ${r.version}: listed ${c.listed}, shipped ${c.shipped}, refused ${c.refused}, scan hits ${c.scan_hits}, generated ${c.generated}`);
  for (const p of r.problems) console.log(`  REFUSED ${p}`);
  // --explain names the line and the protected string, for the person fixing it in this private checkout. Never paste its
  // output anywhere public.
  if (argv.includes('--explain')) {
    const bankX = readBank(root, LAYOUT), codeTerms = toolkitTerms(root, LAYOUT, bankX), mdTerms = toolkitTerms(root, LAYOUT, bankX, { prose: true });
    for (const f of r.problems.map(p => p.split(':')[0])) {
      const abs = join(root, f);
      const ses = f.startsWith('.claude/') ? sessionFiles(root).find(x => x.to === f)?.from : null;
      const src = ses ? join(root, ses) : f.startsWith('engine/rules/') ? join(root, RULES_DIR, f.slice('engine/rules/'.length)) : abs;
      const text = existsSync(src) ? readFileSync(src, 'utf8') : '';
      const terms = /\.md$/.test(f) ? mdTerms : codeTerms;
      text.split('\n').forEach((ln, i) => {
        const hit = scanForLeaks(ln, terms).length ? [...terms.keys()].find(t => scanForLeaks(ln, new Map([[t, terms.get(t)]])).length) : null;
        const story = !/\.md$/.test(f) && applicationStories(ln, workedEmployers()).length ? 'employer beside a pick code' : null;
        if (hit || story || ln.includes(DASH)) console.log(`    ${f}:${i + 1} [${hit ?? story ?? 'em dash'}] ${ln.trim().slice(0, 140)}`);
      });
    }
  }
  if (r.problems.length) return 1;
  if (out) {
    const dir = resolve(out);
    if (existsSync(dir) && readdirSync(dir).length) { console.error(`${dir} is not empty; a release is written into an empty folder`); return 2; }
    for (const f of r.files) { mkdirSync(dirname(join(dir, f.path)), { recursive: true }); writeFileSync(join(dir, f.path), stripEmDashesText(f.content)); }
    console.log(`wrote ${r.files.length} files into ${dir}`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main());
