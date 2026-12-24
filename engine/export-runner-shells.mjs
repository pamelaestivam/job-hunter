#!/usr/bin/env node
/**
 * export-runner-shells.mjs: build the contents of the PUBLIC runner repository (job-hunter) from this
 * private one. Design of record: docs/24-public-private-split.md.
 *
 *   node engine/export-runner-shells.mjs --out <dir>      write the files into <dir>
 *   node engine/export-runner-shells.mjs --check          build in memory, scan, write nothing
 *
 * The public repository exists to get free Actions minutes. It holds workflow files and nothing
 * else: no engine, no data, no registry, no profile. At run time the workflows check THIS repository
 * out with a token kept as a secret there, and every step's output is sent into this repository by
 * engine/ci/quiet-shell.mjs, because a public repository's logs are readable by anyone.
 *
 * What may leave is an ALLOWLIST, not a denylist: a file is private until it is named below. Each
 * allowlisted file then passes three gates, and any failure stops the whole export (exit 1, nothing
 * written), because a public repository cannot be made private again without losing its forks and
 * caches:
 *
 *   1. comments are stripped. Workflow comments are working notes: they name people, dates and the
 *      reasons behind a rule. The stripped file must be the same workflow (the tests prove it).
 *   2. no shell heredoc in a run block, because stripping a `#` line inside a heredoc would change
 *      its content. None exists today; the check keeps it that way.
 *   3. the leak scan: every string from the contact, link, logistics and work-history sections of
 *      engine/kit/answer-bank.json, every long sentence from the authorization, pay and EEO
 *      sections, the private terms youwork.json names, and the private repository's name, searched
 *      case-insensitively in the output (engine/lib/leak-scan.mjs, the one definition). A name part
 *      that is in the public repository's owner is NOT scanned: it is already in its address.
 *
 * Counters on both sides of the gate: considered, exported, refused, scan hits.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leakTerms, readBank, scanForLeaks } from './lib/leak-scan.mjs';
import { LAYOUT } from './lib/paths.mjs';
import { stripEmDashesText } from './lib/house-style.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The workflows that run on the public runner. The SAME file runs in the private repository. */
export const SHELLS = ['scout.yml', 'pulse.yml', 'verify-live.yml', 'probe-candidates.yml', 'discover.yml', 'remote-scout.yml', 'extended-scout.yml', 'capture.yml', 'board-sweep.yml', 'harvest.yml', 'ci-test.yml', 'verify-market.yml'];
/** Files that exist only for the public repository, and the path each takes there. */
export const PUBLIC_ONLY = { 'ci/public-runner/keepalive.yml': '.github/workflows/keepalive.yml', 'ci/public-runner/README.md': 'README.md' };
/** What the owners' runner carries once it is a repository of its own (youwork.json names a feed_repo that is not the runner_repo). */
export const RUNNER_ONLY = { 'ci/public-runner/keepalive.yml': '.github/workflows/keepalive.yml', 'ci/public-runner/README.runner.md': 'README.md' };
/** Is the runner still the same repository as the feed? Then it carries the feed's README. */
export const publicOnlyFor = layout => (layout?.github?.feed_repo && layout.github.feed_repo !== layout.github.runner_repo ? RUNNER_ONLY : PUBLIC_ONLY);

/** Remove full-line comments and the blank-line runs they leave behind. */
export function stripComments(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (/^\s*#/.test(line)) continue;
    if (line.trim() === '' && (out.length === 0 || out[out.length - 1].trim() === '')) continue;
    out.push(line);
  }
  return out.join('\n').replace(/\n+$/, '') + '\n';
}

/** A heredoc would make comment stripping unsafe: its `#` lines are content, not comments. */
export function hasHeredoc(text) {
  return /<<-?\s*['"]?[A-Za-z_]+['"]?\s*$/m.test(text);
}

/** One definition (engine/lib/leak-scan.mjs), shared with the toolkit packager. Re-exported for the tests and callers. */
export { leakTerms, scanForLeaks };

/**
 * Build the export. Returns { files: [{path, content}], counters, problems }. Writes nothing.
 * `root` and `bank` are parameters so the tests can seed a fake leak.
 */
/**
 * Gate 4: events a person outside the owners can cause. A fork's pull request, a comment, a fork or a star, or a workflow that runs
 * after one of those. Every public workflow holds a token that reaches the private repository, so none may start on them (docs/33
 * DR-22: a client may PROPOSE a pull request to an owners' repository; nothing of theirs runs with the owners' token).
 */
/** The only events a public workflow may start on: an owner's dispatch, a timer, or a push (which needs write access). Everything
 * else is refused, so an event GitHub adds later, or one missed from a list, is refused by default (review 2026-12-11). */
export const ALLOWED_EVENTS = Object.freeze(['workflow_dispatch', 'schedule', 'push']);
/** Kept for readers: the events this exists to stop. The check itself is the allowlist above. */
export const STRANGER_EVENTS = Object.freeze(['pull_request', 'pull_request_target', 'pull_request_review', 'pull_request_review_comment', 'issue_comment', 'issues', 'discussion', 'discussion_comment', 'fork', 'watch', 'workflow_run', 'gollum', 'check_run', 'check_suite', 'status']);

const unquote = t => t.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
/** Split a flow collection body at top-level commas. */
function splitFlow(inner) {
  const out = []; let depth = 0, q = null, cur = '';
  for (const ch of inner) {
    if (q) { if (ch === q) q = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if ('{['.includes(ch)) depth++;
    if ('}]'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
/** The key of a flow item ("a: {...}" or "a"), quotes removed. */
function flowKey(item) {
  let depth = 0, q = null;
  for (let i = 0; i < item.length; i++) {
    const ch = item[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if ('{['.includes(ch)) depth++;
    if ('}]'.includes(ch)) depth--;
    if (ch === ':' && depth === 0) return unquote(item.slice(0, i));
  }
  return unquote(item);
}
/** Every event a workflow's `on:` names, in any of YAML's spellings (block, flow, quoted, `true:`). */
export function workflowEvents(yaml) {
  const lines = String(yaml).replace(/\r/g, '').split('\n');
  const KEY = /^(['"]?)(on|true)\1\s*:/;
  const at = lines.findIndex(l => KEY.test(l));
  if (at < 0) return [];
  const block = [lines[at].replace(KEY, '')];
  for (const l of lines.slice(at + 1)) { if (/^\S/.test(l) && !/^[}\]]/.test(l)) break; block.push(l); }
  const text = block.map(l => l.replace(/(^|\s)#.*$/, '')).join('\n').trim();
  if (!text) return [];
  if (text[0] === '{' || text[0] === '[') {
    const inner = text.slice(1, text.lastIndexOf(text[0] === '{' ? '}' : ']'));
    return splitFlow(inner).map(flowKey).filter(Boolean);
  }
  const first = block[0].trim();
  if (first && !first.startsWith('#')) return [unquote(first)];
  const body = block.slice(1).filter(l => l.trim() && !/^\s*#/.test(l));
  const indent = Math.min(...body.map(l => l.match(/^\s*/)[0].length));
  return body.filter(l => l.match(/^\s*/)[0].length === indent).map(l => {
    const t = l.trim().replace(/^-\s*/, '');
    return /^[{[]/.test(t) ? null : flowKey(t);
  }).filter(Boolean);
}
/** The events a workflow starts on that are not on the allowlist. */
export function strangerTriggers(yaml) {
  return [...new Set(workflowEvents(yaml).filter(e => !ALLOWED_EVENTS.includes(e)))];
}

export function buildExport({ root = ROOT, bank = null, layout = LAYOUT, shells = SHELLS, publicOnly = publicOnlyFor(layout) } = {}) {
  // The runner repository's owner is in its public address, so a name part found there is not protected in its files.
  const terms = leakTerms(bank ?? readBank(root, layout), layout, { publicAddress: layout.github?.runner_repo?.split('/')[0] ?? '' });
  const counters = { considered: 0, exported: 0, refused: 0, scan_hits: 0 };
  const problems = [];
  const files = [];
  const consider = (src, dest, strip) => {
    counters.considered++;
    const abs = join(root, src);
    if (!existsSync(abs)) { counters.refused++; problems.push(`${src}: does not exist`); return; }
    const raw = readFileSync(abs, 'utf8');
    if (strip && hasHeredoc(raw)) { counters.refused++; problems.push(`${src}: a run block contains a heredoc, so stripping comments could change it`); return; }
    const content = strip ? stripComments(raw) : raw;
    const stranger = strip ? strangerTriggers(content) : [];
    if (stranger.length) { counters.refused++; problems.push(`${src}: a public workflow may not start on ${stranger.join(', ')}; a stranger can cause that event, and the workflow holds a token that reaches the private repository (docs/33 DR-22)`); return; }
    const hits = scanForLeaks(content, terms);
    if (hits.length) { counters.refused++; counters.scan_hits += hits.length; problems.push(`${src}: the leak scan found ${hits.length} protected string(s), from: ${[...new Set(hits)].join(', ')}`); return; }
    counters.exported++;
    files.push({ path: dest, content });
  };
  for (const f of shells) consider(`.github/workflows/${f}`, `.github/workflows/${f}`, true);
  for (const [src, dest] of Object.entries(publicOnly)) consider(src, dest, src.endsWith('.yml'));
  return { files, counters, problems };
}

function main(argv) {
  const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null;
  const check = argv.includes('--check');
  if (!out && !check) { console.error('usage: export-runner-shells.mjs --out <dir> | --check'); return 2; }
  const r = buildExport();
  console.log(`considered ${r.counters.considered}, exported ${r.counters.exported}, refused ${r.counters.refused}, scan hits ${r.counters.scan_hits}`);
  for (const p of r.problems) console.error(`REFUSED ${p}`);
  if (r.problems.length) { console.error('nothing was written'); return 1; }
  if (check) return 0;
  for (const f of r.files) {
    const dest = join(resolve(out), f.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, stripEmDashesText(f.content));
    console.log(`wrote ${f.path} (${f.content.length} bytes)`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
