#!/usr/bin/env node
/**
 * release-file.mjs: bring files from a release of this repository, or put them there, so that one dropped connection cannot lose anything.
 *
 *   node engine/ci/release-file.mjs get <release> <dir> <name or pattern>... [--optional]
 *   node engine/ci/release-file.mjs put <release> <file>...
 *   node engine/ci/release-file.mjs newest <release> <prefix>
 *
 * Every public workflow keeps its memory (what was read, what was first seen when, every page check, the job market) in release files. Until
 * 2026-12-29 each step called `gh release download` once and most read ANY failure as "there is no such file yet, this is the first run": a
 * connection reset (run 52482906307 lost a quarter of the ADP employers to one) would have started the shared list from nothing and then saved
 * the empty memory over the good one. The rule here, and the only place it lives:
 *
 *   - "not there" is said only by GitHub's own list of the release, asked three times. Every other failure is tried again and then ENDS THE STEP.
 *   - a file counts as brought only when its size is the size GitHub lists.
 *   - a new file is stored under another name first and takes the old one's place only when it is whole; until then the old one stays.
 *
 * `--optional`: a file that is not there is no error (the step goes on and looks whether it has the file). Exit 0 done, 1 failed, 2 wrong use.
 */
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, openSync, closeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { isEntrypoint, runAsCommand } from '../lib/entrypoint.mjs';

export const TRIES = 6;
/** Seconds to wait after failed try 1, 2, 3 ... */
export const WAITS = [5, 15, 30, 60, 120];
export const INCOMING = 'incoming--';
const pause = s => new Promise(r => setTimeout(r, s * 1000));

const gh = (args, { to = null } = {}) => {
  const fd = to ? openSync(to, 'w') : null;
  try {
    const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', fd ?? 'pipe', 'pipe'] });
    return { ok: r.status === 0, out: r.stdout ?? '', err: String(r.stderr ?? r.error?.message ?? '').trim() };
  } finally { if (fd !== null) closeSync(fd); }
};
const say = m => console.log(m);

/** `*` is the only wildcard. */
export const matcher = pattern => { const re = new RegExp(`^${pattern.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); return name => re.test(name); };

async function again(what, once, { run }) {
  let last;
  for (let i = 0; i < TRIES; i++) {
    last = await once();
    if (last.ok || last.final) return last;
    if (i < TRIES - 1) { const w = WAITS[Math.min(i, WAITS.length - 1)]; run.say(`${what}: ${last.err.slice(0, 200) || 'failed'}; try ${i + 2} of ${TRIES} in ${w}s`); await run.pause(w); }
  }
  return last;
}

/** The files GitHub lists on the release: [{id, name, size, state, created_at}], or null when there is no such release. */
async function listAssets(tag, run) {
  const r = await again(`list of ${tag}`, () => {
    const rel = run.gh(['api', `repos/${run.repo}/releases/tags/${tag}`, '--jq', '.id']);
    if (!rel.ok) return /HTTP 404/.test(rel.err) ? { ok: true, assets: null } : rel;
    const assets = [];
    for (let page = 1; ; page++) {
      const p = run.gh(['api', `repos/${run.repo}/releases/${rel.out.trim()}/assets?per_page=100&page=${page}`]);
      if (!p.ok) return p;
      let rows; try { rows = JSON.parse(p.out); } catch { return { ok: false, err: 'the list was cut short' }; }
      assets.push(...rows); if (rows.length < 100) return { ok: true, assets };
    }
  }, { run });
  if (!r.ok) throw new Error(`the files of ${tag} could not be listed: ${r.err}`);
  return r.assets;
}
const whole = a => a.state === undefined || a.state === 'uploaded';

export async function get(tag, dir, patterns, { optional = false, run }) {
  mkdirSync(dir, { recursive: true });
  const wanted = new Map(); let missing = [];
  // Looked for up to three times: a file being replaced by another run is gone for a moment.
  for (let look = 0; look < 3; look++) {
    const assets = await listAssets(tag, run); wanted.clear(); missing = [];
    const good = (assets ?? []).filter(whole);
    for (const p of patterns) {
      const m = matcher(p); let hits = good.filter(a => m(a.name));
      // whole and waiting to take its place: that IS the newest one
      if (!hits.length) hits = good.filter(a => a.name.startsWith(INCOMING) && m(a.name.slice(INCOMING.length))).map(a => ({ ...a, name: a.name.slice(INCOMING.length) }));
      if (!hits.length) missing.push(p);
      for (const a of hits) wanted.set(a.name, a);
    }
    if (!missing.length || assets === null) break;
    if (look < 2) await run.pause(20);
  }
  if (missing.length && !optional) throw new Error(`${tag} holds no ${missing.join(', ')}`);
  for (const p of missing) run.say(`${tag} holds no ${p}`);
  for (const a of wanted.values()) {
    const to = join(dir, a.name), part = `${to}.partial`;
    const r = await again(a.name, () => {
      const d = run.gh(['api', '-H', 'Accept: application/octet-stream', `repos/${run.repo}/releases/assets/${a.id}`], { to: part });
      if (!d.ok) return d;
      const size = statSync(part).size;
      return size === a.size ? { ok: true } : { ok: false, err: `${size} of ${a.size} bytes arrived` };
    }, { run });
    if (!r.ok) { rmSync(part, { force: true }); throw new Error(`${a.name} could not be brought from ${tag}: ${r.err}`); }
    renameSync(part, to); run.say(`brought ${a.name} (${a.size} bytes)`);
  }
  return { brought: [...wanted.keys()], missing };
}

export async function put(tag, files, { run }) {
  for (const file of files) {
    const name = basename(file), size = statSync(file).size;
    const tmp = mkdtempSync(join(dirname(file) || tmpdir(), '.put-')), staged = join(tmp, INCOMING + name);
    try {
      try { linkSync(file, staged); } catch { copyFileSync(file, staged); }
      const up = await again(name, async () => {
        const u = run.gh(['release', 'upload', tag, staged, '--repo', run.repo, '--clobber']);
        if (!u.ok) return u;
        const a = (await listAssets(tag, run) ?? []).find(x => x.name === INCOMING + name);
        return a && whole(a) && a.size === size ? { ok: true, id: a.id } : { ok: false, err: 'it did not arrive whole' };
      }, { run });
      if (!up.ok) throw new Error(`${name} could not be stored on ${tag}: ${up.err}`);
      const swap = await again(`${name} in place`, async () => {
        const all = await listAssets(tag, run) ?? [];
        if (all.some(x => x.id === up.id && x.name === name)) return { ok: true };
        for (const old of all.filter(x => x.name === name && x.id !== up.id)) { const d = run.gh(['api', '-X', 'DELETE', `repos/${run.repo}/releases/assets/${old.id}`]); if (!d.ok && !/HTTP 404/.test(d.err)) return d; }
        const r = run.gh(['api', '-X', 'PATCH', `repos/${run.repo}/releases/assets/${up.id}`, '-f', `name=${name}`]);
        return r.ok ? { ok: true } : r;
      }, { run });
      if (!swap.ok) throw new Error(`${name} is stored on ${tag} as ${INCOMING}${name} and could not take its place: ${swap.err}`);
      run.say(`stored ${name} (${size} bytes)`);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
}

/** The newest whole file whose name starts with `prefix`, or null. */
export async function newest(tag, prefix, { run }) {
  return (await listAssets(tag, run) ?? []).filter(a => whole(a) && a.name.startsWith(prefix)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).at(-1)?.name ?? null;
}

export async function main(argv, run = { gh, pause, say, repo: process.env.GITHUB_REPOSITORY }) {
  const optional = argv.includes('--optional'); const [cmd, tag, ...rest] = argv.filter(a => a !== '--optional');
  if (!run.repo) { console.error('GITHUB_REPOSITORY is not set'); return 2; }
  try {
    if (cmd === 'get' && rest.length >= 2) { await get(tag, rest[0], rest.slice(1), { optional, run }); return 0; }
    if (cmd === 'put' && rest.length) { await put(tag, rest, { run }); return 0; }
    // stdout is the answer: what it says while it tries goes to stderr
    if (cmd === 'newest' && rest.length === 1) { const n = await newest(tag, rest[0], { run: { ...run, say: m => console.error(m) } }); if (n) console.log(n); return 0; }
  } catch (e) { console.error(`::error title=Release file::${e.message}`); return 1; }
  console.error('usage: release-file.mjs get <release> <dir> <name or pattern>... [--optional] | put <release> <file>... | newest <release> <prefix>'); return 2;
}

if (isEntrypoint(import.meta.url)) runAsCommand(() => main(process.argv.slice(2)));
