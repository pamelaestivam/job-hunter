/**
 * employer-names.mjs: an employer's own name in place of its board's code (2026-12-30).
 *
 * Most hiring systems never say who the employer is: the list of a Workday board answers with jobs and nothing else. The lake then showed the code in the address ("Ngc", "Dollartree",
 * "Globalhr") on 959,122 of 982,026 open Workday jobs. A search for Northrop Grumman found nothing, and the check that finds one job under two systems compares employer names.
 *
 * Three sources, in this order, none of which asks a website:
 *   1. the curated list (engine/registry/universe-names.json): abbreviations nobody can work out. Its evidence is the site's own address ("northrop_grumman_external_site") or the jobs' own text;
 *   2. a name the board's rows carry already (Greenhouse says it with every job);
 *   3. the employer's own words: "Fresenius Medical Care" in a title or a place of the board `freseniusmedicalcare`. Then the same name on another board of the lake.
 * A name of kind 3 is the code itself, letter for letter, with its spaces and capitals: it can be written badly and can never be somebody else's.
 */
export const squash = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

/** The part of a board's address that stands for the employer ("workday:ngc|wd1|site" -> "ngc", "icims:careers-peraton" -> "peraton"), or null when the address is a website or serves many employers. */
export function codeOf(board) {
  const i = String(board).indexOf(':'); const ats = board.slice(0, i); if (i < 1 || /^(oracle|workablefile|sharedlist|adp|paylocity|softgarden|eightfold|careerplug|happydance|nas|paradox|avature|dejobs)$/.test(ats)) return null;
  const t = board.slice(i + 1).replace(/^eu~/, '').split('|')[0].split('~')[0]; if (t.includes('.')) return null; return ats === 'icims' ? t.replace(/^(careers?|jobs?)-(?=.)/i, '') : t;
}
const ownCase = p => {
  const words = p.split(' '); if (/^\p{Ll}|\p{Ll}\p{Lu}$/u.test(p)) return null; if (words.length === 1) return p.length > 5 && p === p.toUpperCase() ? null : p;   // "ADVENTHEALTH" says no more than the code
  return p === p.toUpperCase() ? words.map(w => (w.length > 3 && !/[.\d&]/.test(w) ? w[0] + w.slice(1).toLowerCase() : w)).join(' ') : p;
};
/** The words in `texts` that written together are `code`, as the employer writes them most often; null when it never does. */
export function ownWords(texts, code) {
  const seen = new Map();
  for (const s of texts) {
    const w = String(s ?? '').split(/\s+/).map(x => x.replace(/^[^\p{L}\d]+|[^\p{L}\d.]+$/gu, '')).filter(Boolean);
    for (let i = 0; i < w.length; i++) { let k = ''; for (let j = i; j < Math.min(w.length, i + 6) && k.length < code.length; j++) { k += squash(w[j]); if (k === code) { const p = ownCase(w.slice(i, j + 1).join(' ').replace(/(?<!\.\p{L})\.$/u, '')); if (p) seen.set(p, (seen.get(p) ?? 0) + 1); } } }
  }
  return [...seen].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
}

/**
 * Names the boards that carry only their code. `curated`: 'ats:code' or 'workday:code|site' (lower case) -> name; `registered`: boards the registry has named, which are left alone; `placeholder(board)`:
 * the names made from the address. Counts on both sides: coded = curated + own_rows + own_words + other_board + bare (an iCIMS address without its "careers-") + left.
 */
export function nameCodedBoards(db, { curated = {}, registered = new Set(), placeholder, sample = 300 } = {}) {
  const c = { boards: 0, coded: 0, curated: 0, own_rows: 0, own_words: 0, other_board: 0, bare: 0, left: 0, rows: 0 }; const held = new Map(), words = new Map();
  for (const r of db.prepare('SELECT board, employer_name n, COUNT(*) c FROM postings WHERE board IS NOT NULL AND employer_name IS NOT NULL GROUP BY board, employer_name').iterate()) (held.get(r.board) ?? held.set(r.board, []).get(r.board)).push(r);
  const made = new Map([...held.keys()].map(b => [b, new Set(placeholder(b).filter(Boolean))])); const coded = (b, n) => made.get(b).has(n);
  const learn = (n, k) => { const q = squash(n); if (q.length < 6 || !/\s|\p{Ll}\p{Lu}/u.test(n)) return; const o = words.get(q) ?? words.set(q, new Map()).get(q); o.set(n, (o.get(n) ?? 0) + k); }; const best = o => [...o].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0][0];
  for (const [b, l] of held) for (const { n, c: k } of l) if (!coded(b, n) && !/^Unnamed employer/.test(n)) learn(n, k);
  const waiting = []; const give = (b, l, name, how, all) => { c[how]++; for (const x of l) if (x.n !== name && (all || coded(b, x.n))) c.rows += Number(set.run(name, b, x.n).changes); };
  const texts = db.prepare('SELECT title a, department b, location_raw c FROM postings WHERE board = ? ORDER BY closed_at IS NOT NULL, key LIMIT ?'); const set = db.prepare('UPDATE postings SET employer_name = ? WHERE board = ? AND employer_name = ?');
  db.exec('BEGIN');
  for (const [b, l] of held) {
    const ats = b.slice(0, b.indexOf(':')); const site = b.split('|')[2]; const low = `${ats}:${b.slice(b.indexOf(':') + 1).split('|')[0].split('~')[0]}`.toLowerCase(); const known = curated[`${low}|${site ?? ''}`.toLowerCase()] ?? curated[low];
    const code = codeOf(b) ?? (known ? low : null); if (!code || registered.has(b.toLowerCase())) continue; c.boards++;   // an ADP address says nothing of the employer: only the curated list can name it
    if (!known && !l.some(x => coded(b, x.n))) continue; c.coded++;
    let name = known, how = 'curated';
    if (!name) { name = l.filter(x => !coded(b, x.n) && !/^Unnamed employer/.test(x.n)).sort((x, y) => y.c - x.c || (x.n < y.n ? -1 : 1))[0]?.n; how = 'own_rows'; }
    const q = squash(code), short = q.replace(/\d+$/, ''); const forms = [...new Set([q, short.length > 3 ? short : q])].filter(x => x.length > 2);
    if (!name) { const t = texts.all(b, sample).flatMap(r => [r.a, r.b, r.c]); for (const f of forms) if ((name = ownWords(t, f))) break; how = 'own_words'; if (name) learn(name, l.reduce((n, x) => n + x.c, 0)); }
    if (name) give(b, l, name, how, !!known); else waiting.push([b, l, ats, code, forms]);
  }
  for (const [b, l, ats, code, forms] of waiting) {   // after every board's own words, so that one pass finds what the next would
    const f = forms.find(x => words.has(x)); if (f) { give(b, l, best(words.get(f)), 'other_board'); continue; }
    const bare = ats === 'icims' ? placeholder(`icims:${code}`)[0] : null; if (bare && !coded(b, bare)) give(b, l, bare, 'bare'); else c.left++;
  }
  db.exec('COMMIT'); return c;
}
