// The lake's one text normaliser (lake integrity round 4). `normTitle` lower-cases a title and keeps letters, digits, + # / and spaces.
// DEFECT FOUND 2026-12-20: the class `[^\p{L}\p{N}+#/ ]` had no `u` flag, so `\p{L}` was read as the literal letters p, {, L, } and every other letter was
// erased: "ASIC Timing Engineer" became "p", most titles became "" and the lake's title_norm (and the duplicate count built on it) was noise. Fixed here with the `u` flag; migration v4 rewrites every stored value.
import { stripEmDashes } from '../house-style.mjs';

export const clean = v => (v == null ? null : stripEmDashes(String(v)).replace(/\s+/g, ' ').trim() || null);
export const normTitle = t => (clean(t) ?? '').toLowerCase().replace(/[^\p{L}\p{N}+#/ ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/** Rewrite title_norm from title for every row whose stored value differs. Idempotent; returns how many changed. */
export function renormTitles(db, { transaction = true } = {}) {
  const upd = db.prepare('UPDATE postings SET title_norm = ? WHERE key = ?'); let n = 0;
  const rows = db.prepare('SELECT key, title, title_norm FROM postings').all();
  if (transaction) db.exec('BEGIN');
  for (const r of rows) { const v = normTitle(r.title); if (v !== r.title_norm) { upd.run(v, r.key); n++; } }
  if (transaction) db.exec('COMMIT');
  return n;
}
