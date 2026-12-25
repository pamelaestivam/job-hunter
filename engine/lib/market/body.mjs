/** A stored description, by its hash ('' when none is stored). */
import { gunzipSync } from 'node:zlib';

export function bodyOf(db, sha) {
  if (!sha) return '';
  const r = db.prepare('SELECT gz FROM bodies WHERE body_sha = ?').get(sha);
  return r ? gunzipSync(r.gz).toString('utf8') : '';
}
