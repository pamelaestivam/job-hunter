/**
 * zip-read.mjs: the files inside a zip (a Word file is one), read with nothing but Node.
 *
 *   readZip(buffer) -> Map { 'word/document.xml' => Buffer, ... }
 *
 * The resume parser check opens a .docx to see what an applicant system's parser would meet (tables, text boxes, headers). Calling `unzip`
 * would make the check depend on a program a client's machine may not have, so this reads the central directory itself. Stored and deflated
 * entries are supported, which is everything Word, Google Docs and LibreOffice write. A file it cannot read throws a plain sentence.
 */
import { inflateRawSync } from 'node:zlib';

const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;

/** The most a Word file may inflate to, per part and in all: a real resume is a few hundred KB, and a hostile file must not be able to use up memory. */
export const MAX_PART = 20_000_000, MAX_TOTAL = 40_000_000;
/** Only the document's own XML is opened; pictures and fonts are listed (so `has` works) and never inflated. */
const WANTED = /^(?:\[Content_Types\]\.xml|word\/[^/]+\.xml|word\/_rels\/[^/]+\.rels)$/;

export function readZip(buf, { wanted = WANTED } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('this is not a zip file (a Word file is one): it is too short');
  if (buf.readUInt32LE(0) === 0xE011CFD0) throw new Error('this Word file is password protected, or is in the old .doc format: save it again as a normal .docx without a password');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === EOCD) { eocd = i; break; }
  if (eocd < 0) throw new Error('this is not a zip file (a Word file is one): its end is missing');
  const count = buf.readUInt16LE(eocd + 10);
  if (count > 2000) throw new Error('the zip holds too many parts to be a resume');
  let total = 0;
  let at = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== CENTRAL) throw new Error('the zip directory is damaged');
    const method = buf.readUInt16LE(at + 10), csize = buf.readUInt32LE(at + 20), usize = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28), extraLen = buf.readUInt16LE(at + 30), commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    at += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== LOCAL) throw new Error(`the zip entry ${name} is damaged`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (!wanted.test(name)) { out.set(name, Buffer.alloc(0)); continue; }
    if (usize > MAX_PART || (total += usize) > MAX_TOTAL) throw new Error(`the part ${name} unpacks to more than ${MAX_PART / 1e6} MB: this is not a normal resume file`);
    const raw = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, Buffer.from(raw));
    else if (method === 8) {
      try { out.set(name, inflateRawSync(raw, { maxOutputLength: MAX_PART })); }
      catch (e) { throw new Error(/maxOutputLength|larger than/i.test(String(e?.message)) ? `the part ${name} unpacks to more than ${MAX_PART / 1e6} MB: this is not a normal resume file` : `the part ${name} is damaged (${String(e?.message ?? e).slice(0, 60)}): save the file again from Word or Google Docs`); }
    } else throw new Error(`the zip entry ${name} uses a packing method (${method}) this reader does not know`);
  }
  return out;
}
