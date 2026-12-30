/**
 * loaders.mjs: ONE way to read a JSON data file, with the shape it must have (plan 94 action 8).
 *
 * Why this exists. About 60 modules used to open `jobs.json`, `seen.json`, `health.json` and their
 * neighbours with their own `JSON.parse(readFile(...))`. Each carried its own idea of what the file holds
 * and of what to do when it is missing, so a field renamed in one writer was found only when some reader
 * happened to break (a reader that falls back to `{}` on a surprise does not break, it reports zero).
 *
 * What a loader does:
 *   1. finds the file (the data directory, which a caller may redirect, or a lane directory, or an explicit path);
 *   2. parses it, and says exactly what to do when the file is missing or does not parse (the option set below,
 *      which reproduces every behaviour the old call sites had);
 *   3. CHECKS THE SHAPE of what it parsed against ONE definition per file family, and REPORTS each problem by
 *      name and path (`jobs[*].apply_url: must be a string, missing in 3 of 1484 rows, first at jobs[0]`).
 *      It never coerces or repairs: the value returned is the value on disk. An unknown extra field is always
 *      allowed (writers add fields); a missing required field or a wrong type is a named problem.
 *
 * What a problem does is the caller's choice (`shape`): 'warn' (the default: one line on stderr per file and
 * problem, once per process, so a reader keeps working and the break is no longer silent), 'throw' (a ShapeError
 * naming every problem; verify-data and the tests use the validators directly) or 'off'.
 *
 * Versions. Each family has a `version` below, bumped whenever its required shape changes. It is NOT written into
 * the files: seen.json, pipeline.json and decisions.json are flat maps where a stamp key would be read as a
 * requisition, and stamping the others would change committed bytes on every runner and make the claim "the
 * corpus is identical after a refactor" unprovable. `verifyData` reports the versions in its facts instead.
 *
 * This module is the one place that may parse these files; `gate.mjs` (checkDataFilesHaveOneLoader) fails the
 * build on any other module that names one of them and parses it itself.
 */

import { readLedgerText } from './debt-store.mjs';
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// The data directory is defined ONCE, in store.mjs (it honours YOUWORK_DATA_DIR). store.mjs imports this module and this module imports
// that constant back: ESM allows the cycle because neither reads the other at load time, only inside a function. The store loaders pass
// their own path, so a test that imports store.mjs afresh under another YOUWORK_DATA_DIR still reads that directory.
import { DATA_DIR } from './store.mjs';
export { DATA_DIR };

/* ── shape checking ───────────────────────────────────────────────────────────────────────────── */

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const typeName = v => (v === null ? 'null' : Array.isArray(v) ? 'an array' : typeof v === 'object' ? 'an object' : `a ${typeof v}`);

const TYPES = {
  string: v => typeof v === 'string',
  stringOrNull: v => v === null || typeof v === 'string',
  object: isObj,
  array: Array.isArray,
  number: v => typeof v === 'number' && Number.isFinite(v),
};
const WANT = { string: 'a string', stringOrNull: 'a string or null', object: 'an object', array: 'an array', number: 'a number' };

/** Collects problems, grouping a field that is wrong in many rows into one entry with a count and the first place. */
function collector() {
  const list = [];
  const grouped = new Map();
  return {
    add(path, problem) { list.push({ path, problem }); },
    /** One field of one row of a collection. `at` is the place of this row, `star` the wildcard path. */
    row(star, at, problem) {
      const k = `${star}|${problem}`;
      const g = grouped.get(k);
      if (g) g.count++;
      else { const e = { path: star, problem, count: 1, first: at }; grouped.set(k, e); list.push(e); }
    },
    done() { return list; },
  };
}

/** `fields` is { name: typeKey }; a name ending in `?` is optional but must have the type when present. */
function checkFields(c, rowValue, star, at, fields) {
  for (const [rawName, type] of Object.entries(fields)) {
    const optional = rawName.endsWith('?');
    const name = optional ? rawName.slice(0, -1) : rawName;
    const v = rowValue[name];
    if (v === undefined) { if (!optional) c.row(`${star}.${name}`, at, `required ${WANT[type]}, missing`); continue; }
    if (!TYPES[type](v)) c.row(`${star}.${name}`, at, `must be ${WANT[type]}, is ${typeName(v)}`);
  }
}

function checkCollection(c, arr, star, fields) {
  arr.forEach((r, i) => {
    if (!isObj(r)) { c.row(star, `${star.replace('[*]', `[${i}]`)}`, `each entry must be an object, is ${typeName(r)}`); return; }
    checkFields(c, r, star, star.replace('[*]', `[${i}]`), fields);
  });
}

function checkMap(c, map, star, fields, keyLabel = 'key') {
  for (const [k, r] of Object.entries(map)) {
    if (!isObj(r)) { c.row(star, `${star.replace('*', k)}`, `each entry must be an object, is ${typeName(r)}`); continue; }
    checkFields(c, r, star, `${star.replace('*', k)}`, fields);
  }
  void keyLabel;
}

function top(c, v, family) {
  if (!isObj(v)) { c.add('$', `${family} must be an object, is ${typeName(v)}`); return false; }
  return true;
}

function topFields(c, v, fields) {
  for (const [rawName, type] of Object.entries(fields)) {
    const optional = rawName.endsWith('?');
    const name = optional ? rawName.slice(0, -1) : rawName;
    if (v[name] === undefined) { if (!optional) c.add(name, `required ${WANT[type]}, missing`); continue; }
    if (!TYPES[type](v[name])) c.add(name, `must be ${WANT[type]}, is ${typeName(v[name])}`);
  }
}

const JOB_ROW = { key: 'string', title: 'string', company_id: 'string', apply_url: 'string' };
const INVENTORY_ROW = { key: 'string', title: 'string', company_id: 'string' };

/**
 * ONE definition per family. `file` is the name inside a data directory (or lane directory); `version` is bumped when
 * `check` changes what it requires; `empty` is the value a reader used when the file was missing, kept here so a
 * reader that wants "the usual empty value" does not invent its own.
 */
export const FAMILIES = {
  jobs: {
    file: 'jobs.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'jobs.json')) return;
      topFields(c, v, { generated_at: 'stringOrNull', jobs: 'array' });
      if (Array.isArray(v.jobs)) checkCollection(c, v.jobs, 'jobs[*]', JOB_ROW);
    },
  },
  seen: {
    file: 'seen.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'seen.json')) return;
      checkMap(c, v, 'seen[*]', { first_seen: 'string', last_seen: 'string' });
    },
  },
  health: {
    file: 'health.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'health.json')) return;
      topFields(c, v, { generated_at: 'string', per_company: 'array' });
      if (Array.isArray(v.per_company)) checkCollection(c, v.per_company, 'per_company[*]', { company: 'string' });
    },
  },
  liveness: {
    file: 'liveness.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'liveness.json')) return;
      topFields(c, v, { checks: 'object' });
      if (isObj(v.checks)) checkMap(c, v.checks, 'checks[*]', { state: 'string', checked_at: 'string' });
    },
  },
  pipeline: {
    file: 'pipeline.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'pipeline.json')) return;
      checkMap(c, v, 'pipeline[*]', { state: 'string' });
    },
  },
  decisions: {
    file: 'decisions.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'decisions.json')) return;
      checkMap(c, v, 'decisions[*]', { verdict: 'string' });
    },
  },
  kpi: {
    file: 'kpi.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'kpi.json')) return;
      topFields(c, v, { generated_at: 'string', kpis: 'array' });
    },
  },
  boxInventory: {
    file: 'box-inventory.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'box-inventory.json')) return;
      topFields(c, v, { generated_at: 'stringOrNull', employers: 'object', jobs: 'array' });
      if (Array.isArray(v.jobs)) checkCollection(c, v.jobs, 'jobs[*]', INVENTORY_ROW);
    },
  },
  readLog: {
    file: 'read-log.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'read-log.json')) return;
      topFields(c, v, { urls: 'object' });
    },
  },
  netCooldowns: {
    file: 'net-cooldowns.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'net-cooldowns.json')) return;
      topFields(c, v, { generated_at: 'stringOrNull', cooldowns: 'object' });
      for (const [k, e] of Object.entries(isObj(v.cooldowns) ? v.cooldowns : {})) {
        if (!/^[^|]+\|[^|]+$/.test(k)) c.add(`cooldowns.${k}`, 'the key must be family|surface');
        else if (!isObj(e) || !(Date.parse(e.until) > 0)) c.add(`cooldowns.${k}`, 'must carry an until that parses as a date');
      }
    },
  },
  coverageDebt: {
    file: 'coverage-debt.json', version: 1,
    check(v, c) {
      if (!top(c, v, 'coverage-debt.json')) return;
      topFields(c, v, { rows: 'array' });
      if (Array.isArray(v.rows)) checkCollection(c, v.rows, 'rows[*]', { id: 'string', state: 'string' });
    },
  },
};

/* The registry files are not in a data directory; their one home is lib/registry.mjs, and what a row must carry is defined
 * here, beside the other shapes, so verify-data, the tests and the gate read ONE definition. A row must carry what the reader
 * for its hiring system needs (a Workday row without host, tenant and site fetches nothing and says nothing). */
export const REGISTRY_ATS_REQUIRES = {
  greenhouse: ['token'], lever: ['token'], ashby: ['token'], workable: ['token'], smartrecruiters: ['token'], bamboohr: ['token'],
  gem: ['token'], rippling: ['token'], neogov: ['token'], pageup: ['token'], srcareersite: ['token'],
  workday: ['host', 'tenant', 'site'],
  eightfold: ['host', 'domain'],
  httpjson: ['descriptor.endpoint'],
  jsonld: ['descriptor.origin', 'descriptor.url_pattern'],
  rendered: ['descriptor.url'],
  embedded: ['descriptor.url', 'descriptor.variable'],
  jobxml: ['descriptor.url'],
  merged: ['merged_into'],
  manual_search: [],
};
const present = (row, path) => {
  let cur = row;
  for (const p of path.split('.')) { if (cur == null || typeof cur !== 'object') return false; cur = cur[p]; }
  return typeof cur === 'string' ? cur.trim() !== '' : cur != null;
};

export const REGISTRY_FAMILY = {
  version: 1,
  check(v, c) {
    if (!top(c, v, 'registry file')) return;
    topFields(c, v, { companies: 'array' });
    if (!Array.isArray(v.companies)) return;
    checkCollection(c, v.companies, 'companies[*]', { id: 'string', name: 'string', ats: 'string' });
    v.companies.forEach((row, i) => {
      if (!isObj(row) || typeof row.ats !== 'string') return;
      const need = REGISTRY_ATS_REQUIRES[row.ats];
      if (need === undefined) { c.row('companies[*].ats', `companies[${i}]`, 'is not a hiring system any reader knows (see REGISTRY_ATS_REQUIRES)'); return; }
      for (const f of need) if (!present(row, f)) c.row(`companies[*](${row.ats}).${f}`, `companies[${i}] (${row.id})`, 'required by the reader for this hiring system, missing or empty');
    });
  },
};

const familyOf = f => (f === 'registry' ? REGISTRY_FAMILY : FAMILIES[f] ?? (() => { throw new Error(`unknown data family "${f}" (known: ${Object.keys(FAMILIES).join(', ')}, registry)`); })());

/** Every problem with `value` as a `family` file, as [{path, problem, count?, first?}]. Empty means the shape is right. */
export function shapeProblems(family, value) {
  const c = collector();
  familyOf(family).check(value, c);
  return c.done();
}

export const describeProblem = p => `${p.path}: ${p.problem}${p.count > 1 ? ` (${p.count} places` : p.count === 1 ? ' (1 place' : ''}${p.count ? `, first at ${p.first})` : ''}`;

export class ShapeError extends Error {
  constructor(family, label, problems) {
    super(`${label} is not shaped like ${family} (version ${familyOf(family).version}): ${problems.map(describeProblem).join('; ')}`);
    this.name = 'ShapeError'; this.family = family; this.problems = problems;
  }
}

/** The version of every family, for a tool to print or a test to pin. */
export const shapeVersions = () => ({ ...Object.fromEntries(Object.entries(FAMILIES).map(([k, f]) => [k, f.version])), registry: REGISTRY_FAMILY.version });

const warned = new Set();
/** Apply the caller's choice about a shape problem. Returns the problems either way. */
export function reportShape(family, value, { label = family, shape = 'warn' } = {}) {
  if (shape === 'off') return [];
  const problems = shapeProblems(family, value);
  if (!problems.length) return problems;
  if (shape === 'throw') throw new ShapeError(family, label, problems);
  for (const p of problems) {
    const line = `shape: ${label}: ${describeProblem(p)} [${family} v${familyOf(family).version}]`;
    if (warned.has(line)) continue;
    warned.add(line);
    console.error(line);
  }
  return problems;
}

/* ── reading ──────────────────────────────────────────────────────────────────────────────────── */

export const dataFileFor = (family, dir = DATA_DIR) => join(dir, familyOf(family).file);

const corruptMessage = (p, e) => `${p} exists but is not valid JSON (${e.message}). Refusing to continue: rebuilding `
  + 'this file would silently discard history. Restore it from the previous commit '
  + `(git checkout HEAD -- ${p}) or delete it deliberately to start over.`;

function settle(family, p, readText, opts) {
  const { fallback, tolerant = false, strict = false, shape = 'warn' } = opts;
  const hasFallback = 'fallback' in opts;
  let raw;
  try { raw = readText(); } catch (e) {
    if (tolerant) return { value: hasFallback ? fallback : null };
    if (e?.code === 'ENOENT' && hasFallback) return { value: fallback };
    throw e;
  }
  let value;
  try { value = JSON.parse(raw); } catch (e) {
    if (tolerant) return { value: hasFallback ? fallback : null };
    if (strict) throw new Error(corruptMessage(p, e));
    // the historic behaviour of the non-strict store loaders: a file that does not parse reads as the fallback
    if (hasFallback && opts.corrupt === 'fallback') return { value: fallback };
    throw e;
  }
  if (family) reportShape(family, value, { label: p, shape });
  return { value };
}

/**
 * Load a data file of a family.
 *   dir       the data directory (default DATA_DIR, which honours YOUWORK_DATA_DIR); a lane directory works the same
 *   path      an explicit file instead of dir + the family's file name (a caller that was handed a path)
 *   fallback  the value for a MISSING file; without it a missing file throws the ENOENT error, as readFile did
 *   corrupt   'fallback' makes a file that does not parse read as the fallback; the default is to throw the parse error
 *   strict    a file that does not parse throws the "refusing to continue" error (seen.json: it cannot be rebuilt)
 *   tolerant  ANY failure to read or parse returns the fallback (null if none given): the old `try { ... } catch { return x }`
 *   shape     'warn' (default), 'throw' or 'off': what to do when the parsed value is not shaped like the family
 */
export async function loadData(family, opts = {}) {
  const p = opts.path ?? dataFileFor(family, opts.dir ?? DATA_DIR);
  let raw = null, readErr = null;
  try { raw = (family === 'coverageDebt' ? readLedgerText(p) : null) ?? await readFile(p, 'utf8'); } catch (e) { readErr = e; }
  return settle(family, p, () => { if (readErr) throw readErr; return raw; }, opts).value;
}

/** Synchronous form of loadData, for the readers that cannot be async. Same options, same results. */
export function loadDataSync(family, opts = {}) {
  const p = opts.path ?? dataFileFor(family, opts.dir ?? DATA_DIR);
  return settle(family, p, () => (family === 'coverageDebt' ? readLedgerText(p) : null) ?? readFileSync(p, 'utf8'), opts).value;
}

export const dataFileExists = (family, dir = DATA_DIR) => existsSync(dataFileFor(family, dir));

/* The three shapes of call the old code spelled `try { JSON.parse(await readFile(p)) } catch { return x }`, kept short so a
 * reader is routed by changing one line. `Or` means: ANY failure to read or parse returns `fallback` (null when none). */

/** A family file, any failure -> fallback. `dir` defaults to the data directory; pass a lane directory for extended/remote. */
export const loadDataOr = (family, fallback = null, dir = DATA_DIR) => loadData(family, { dir, tolerant: true, fallback });
export const loadDataOrSync = (family, fallback = null, dir = DATA_DIR) => loadDataSync(family, { dir, tolerant: true, fallback });

/** A JSON file that belongs to no family (a profile, a baseline, a fixture): same tolerant read, no shape to check. */
export const readJsonFile = (path, fallback = null) => loadData(null, { path, tolerant: true, fallback });
export const readJsonFileSync = (path, fallback = null) => loadDataSync(null, { path, tolerant: true, fallback });
/** A JSON file read EXACTLY as readFile + JSON.parse did: a missing or corrupt file throws, so no caller acts on a half-read file. */
export const readJsonFileExact = path => loadData(null, { path });
export const readJsonFileExactSync = path => loadDataSync(null, { path });
