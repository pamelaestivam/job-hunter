/**
 * Append-only NDJSON files of the Market (reads, signals). One loader, one writer.
 * Union merge in git (.gitattributes) can duplicate a line, so every reader de-duplicates by `dedupe` (default: the whole line).
 */
import { readFile, appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function readNdjson(path, { dedupe = null } = {}) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const seen = new Set();
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; } // a torn line from a merge is skipped, never fatal
    const id = dedupe ? dedupe(row) : line;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(row);
  }
  return out;
}

export async function appendNdjson(path, rows) {
  if (!rows.length) return 0;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return rows.length;
}
