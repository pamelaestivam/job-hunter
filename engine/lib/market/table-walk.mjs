/**
 * table-walk.mjs: walking the whole job table without holding it (2026-12-30).
 *
 * WHY. On 2026-12-30 the lake reached 3.8 million open jobs and the merge of a four-hour harvest died: "Reached heap limit". The step that groups one employer's repeated jobs kept an object for
 * every open row (over 4 GB); four more steps loaded their whole list with `.all()` and would have been next. A runner has room for about 4 GB of objects, and the lake only grows.
 *
 *   rowsInPages   the rows, 20,000 at a time, in the order of the table. The caller may update the rows it was given: a row is never handed out twice, whatever the update does to the condition.
 *   repeatedOnly  which strings occur twice or more, for one number of eight bytes each. Two strings that share a number are both kept: the caller groups by the string itself, so that costs a row, never an error.
 */
export function* rowsInPages(db, columns, where, { size = 20000, table = 'postings' } = {}) {
  const q = db.prepare(`SELECT rowid AS walk_id, ${columns} FROM ${table} NOT INDEXED WHERE rowid > ? AND (${where}) ORDER BY rowid LIMIT ${Number(size)}`);
  for (let last = -1; ;) { const page = q.all(last); for (const r of page) yield r; if (page.length < size) return; last = page.at(-1).walk_id; }
}

/** 53 bits of a string (cyrb53). */
export function hashOf(s) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const k = s.charCodeAt(i); a = Math.imul(a ^ k, 2654435761); b = Math.imul(b ^ k, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

export function repeatedOnly(strings) {
  let all = new Float64Array(1 << 16), n = 0;
  for (const s of strings) { if (n === all.length) { const more = new Float64Array(n * 2); more.set(all); all = more; } all[n++] = hashOf(s); }
  const sorted = all.subarray(0, n).sort(); const twice = new Set(); for (let i = 1; i < n; i++) if (sorted[i] === sorted[i - 1]) twice.add(sorted[i]);
  return { seen: n, repeated: twice.size, has: s => twice.has(hashOf(s)) };
}
