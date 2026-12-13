#!/usr/bin/env node
/**
 * new-client.mjs: create a new client's workspace from a toolkit release, on disk only.
 *
 *   node engine/release/new-client.mjs --release <release dir> --out <empty dir> --profile <id> --name <display name>
 *        --owner <github owner> --repo <owner/name> --runner <owner/name> --contact <url> [--resume yes|no] [--today YYYY-MM-DD]
 *
 * --runner is the shared repository whose feed this client scores (docs/33 DR-25): every client names the same one.
 *
 * It copies the release's files, renders the blank starter (engine/release/starter/*.tmpl) with the values given, and refuses
 * if any placeholder is left. It touches no network and no GitHub setting: creating the client's private repository and
 * pushing to it is a separate step that an owner says yes to in chat. Nothing personal is written beyond the values passed,
 * and every list in the profile, box and kit starts empty.
 *
 * Counters: copied, rendered, skipped (resume templates when the resume module is off).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripEmDashesText } from '../lib/house-style.mjs';

const STARTER = 'engine/release/starter';
const PLACEHOLDER = /\{\{[A-Z_]+\}\}/g;

/** Where each starter template lands in the client's repository. */
export function targetFor(tmpl, profile) {
  const name = tmpl.replace(/\.tmpl$/, '');
  if (name === 'profile.json') return `engine/profile/${profile}.json`;
  if (name === 'profile.box.json') return `engine/profile/${profile}.box.json`;
  if (name.startsWith('kit/')) return `engine/kit/${name.slice(4)}`;
  if (name.startsWith('client/')) return `clients/${profile}/${name.slice(7)}`;
  return name;
}

function walk(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p)];
  });
}

/**
 * Fill the placeholders. In a JSON target a value is escaped as a JSON string body, so a name holding a quote cannot add a key
 * (review 2026-12-12: a --name of `Ann", "mailbox": true, "x": "` produced valid JSON with a new flag). RAW names the values
 * that are JSON themselves (a boolean, a list).
 */
const RAW = new Set(['RESUME_MODULE', 'MIGRATIONS']);
export function render(text, values, { json = false } = {}) {
  return text.replace(PLACEHOLDER, m => {
    const k = m.slice(2, -2);
    if (!Object.hasOwn(values, k)) return m;
    return json && !RAW.has(k) ? JSON.stringify(String(values[k])).slice(1, -1) : values[k];
  });
}

/** Build the client's files in memory. Returns { files, counters, problems }. */
export function buildClient(release, opts) {
  const problems = [];
  const need = ['profile', 'name', 'owner', 'repo', 'runner', 'contact'];
  for (const k of need) if (!opts[k] || opts[k] === true) problems.push(`--${k} is required, with a value`);
  for (const k of need) if (typeof opts[k] === 'string' && /\{\{|\}\}|[\u0000-\u001f]/.test(opts[k])) problems.push(`--${k} may not hold braces or control characters`);
  if (opts.today !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(opts.today))) problems.push('--today must be YYYY-MM-DD');
  if (opts.profile && !/^[a-z0-9][a-z0-9_-]*$/.test(opts.profile)) problems.push(`--profile "${opts.profile}" must be a plain lowercase id`);
  if (opts.profile === 'cto') problems.push('--profile "cto" is reserved');
  if (opts.repo && !/^[^/\s]+\/[^/\s]+$/.test(opts.repo)) problems.push(`--repo "${opts.repo}" must be owner/name`);
  if (opts.repo && opts.owner && !opts.repo.startsWith(`${opts.owner}/`)) problems.push('--repo must belong to --owner');
  if (opts.runner && !/^[^/\s]+\/[^/\s]+$/.test(opts.runner)) problems.push(`--runner "${opts.runner}" must be owner/name`);
  if (opts.runner && opts.repo && opts.runner === opts.repo) problems.push('--runner is the shared repository, never the client\'s own');
  if (opts.contact && !/^https:\/\//.test(opts.contact)) problems.push('--contact must be an https URL (it is sent in the User-Agent; never an email address)');
  const resume = opts.resume === undefined ? true : !/^(no|false|0|off)$/i.test(String(opts.resume));
  const indexFile = join(release, 'engine/release/RELEASE.json');
  if (!existsSync(indexFile)) problems.push(`${release} has no engine/release/RELEASE.json; pass a folder written by package-toolkit.mjs --out`);
  if (problems.length) return { files: [], counters: { copied: 0, rendered: 0, skipped: 0 }, problems };
  const index = JSON.parse(readFileSync(indexFile, 'utf8'));
  const values = {
    PROFILE: opts.profile, CANDIDATE_NAME: opts.name, OWNER: opts.owner, PRIVATE_REPO: opts.repo, RUNNER_REPO: opts.runner, CONTACT_URL: opts.contact,
    TODAY: opts.today ?? new Date().toISOString().slice(0, 10), RESUME_MODULE: String(resume), TOOLKIT_VERSION: index.version,
    // A new workspace is born at the release's level: every migration it ships is already true of the starter.
    MIGRATIONS: JSON.stringify(walk(join(release, 'engine/release/migrations')).filter(f => /^\d{4}-[a-z0-9-]+\.mjs$/.test(f)).sort().map(f => f.replace(/\.mjs$/, ''))),
  };
  const counters = { copied: 0, rendered: 0, skipped: 0 };
  const files = [];
  for (const path of walk(release)) {
    const content = readFileSync(join(release, path), 'utf8');
    if (!path.startsWith(`${STARTER}/`)) { files.push({ path, content }); counters.copied++; continue; }
    const tmpl = path.slice(STARTER.length + 1);
    if (!resume && tmpl === 'kit/resume-source.json.tmpl') { counters.skipped++; continue; }
    const out = render(content, values, { json: /\.json\.tmpl$/.test(tmpl) });
    const left = out.match(PLACEHOLDER);
    if (left) { problems.push(`${tmpl}: placeholder ${[...new Set(left)].join(', ')} has no value`); continue; }
    const target = targetFor(tmpl, opts.profile);
    if (/\.json$/.test(target)) {
      try { JSON.parse(out); } catch (e) { problems.push(`${tmpl}: renders invalid JSON (${e.message})`); continue; }
    }
    files.push({ path: target, content: out });
    counters.rendered++;
  }
  // The starter templates are rendered, not copied: the workspace holds the rendered files, and a later toolkit update brings no
  // new starter (migrations change a workspace instead).
  return { files, counters, problems, values };
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z-]+)$/);
    if (m) o[m[1]] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i];
  }
  return o;
}

export function main(argv = process.argv.slice(2)) {
  const o = args(argv);
  if (!o.release || !o.out) { console.error('usage: node engine/release/new-client.mjs --release <dir> --out <empty dir> --profile <id> --name <name> --owner <owner> --repo <owner/name> --runner <owner/name> --contact <https url> [--resume yes|no]'); return 2; }
  const out = resolve(o.out);
  if (existsSync(out) && readdirSync(out).length) { console.error(`${out} is not empty; a client is created in an empty folder`); return 2; }
  const r = buildClient(resolve(o.release), o);
  console.log(`new client: copied ${r.counters.copied}, rendered ${r.counters.rendered}, skipped ${r.counters.skipped}`);
  for (const p of r.problems) console.log(`  REFUSED ${p}`);
  if (r.problems.length) return 1;
  for (const f of r.files) { mkdirSync(dirname(join(out, f.path)), { recursive: true }); writeFileSync(join(out, f.path), stripEmDashesText(f.content)); }
  console.log(`wrote ${r.files.length} files into ${out}. Next: cd there and run node engine/release/smoke.mjs`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main());
