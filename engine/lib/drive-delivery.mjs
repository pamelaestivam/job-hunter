/**
 * drive-delivery.mjs: does a kit's resume need to go to Drive, and how.
 *
 * Why this exists
 * ----------------
 * Every resume she reads goes to a Google Doc in her Drive folder (CLAUDE.md section 4,
 * her own stated rule: she has no Microsoft Office, so a .docx handed to her in chat is
 * read-only and useless). Until now, delivering that Doc was a session doing live API
 * calls with no record kept anywhere: on 2026-08-19 a session found the Google PM I resume
 * in Drive was the WRONG track (built before `product-management` existed), and only
 * noticed by chance, because nothing compared what was live in Drive against what the repo
 * currently says the resume should be.
 *
 * What this module does NOT do
 * -----------------------------
 * It never calls the Drive API. It cannot: Drive access lives in the live MCP connector a
 * session holds, not in a Node process this repo can run in CI. This module is the
 * deterministic half, exactly like `resume.mjs` attests the text and `render-resume.py`
 * renders the bytes while a live session does the actual upload. A session calls
 * `planDelivery()` first, does the calls it names IN THE ORDER GIVEN, then calls
 * `recordDelivery()`.
 *
 * THE CONNECTOR CANNOT REPLACE A DOC'S CONTENT, MEASURED NOT ASSUMED
 * ----------------------------------------------------------------------
 * The first version of this module assumed `update_file` could push new content into an
 * existing Google Doc, same id, same link, one call. It cannot: the Google_Drive
 * connector's `update_file` is METADATA ONLY (title and parent folder). There is no
 * content-replace call in this connector at all, and no Docs-API connector is attached
 * to check instead.
 *
 * That changes the honest answer to "why does a session trash the old Doc and create a
 * new one instead of editing it": it is not a lazy default, it is the only thing the tool
 * this repo has access to can actually do. The real fix is not "call a different tool":
 * it is making the two-call sequence SAFE, which trash-then-create was not:
 *
 *   trash-then-create: a crash between the two calls leaves her with NO resume at all
 *                       for that role.
 *   create-then-trash: a crash between the two calls leaves her with TWO Docs for that
 *                       role, one current and one about to be cleaned up. Visible and
 *                       recoverable, never a hole.
 *
 * So `action: 'replace'` always names the new content to create FIRST and the old file id
 * to trash SECOND, and `recordDelivery` keeps the retired id in `history` so a later
 * session can audit or clean up an orphaned trash if the second call never ran.
 *
 * The link still changes on every replace (that is intrinsic to this connector, not a
 * design choice), and the mitigation is not pretending otherwise: the morning digest
 * email always carries the CURRENT link read fresh from this record, so a changed link
 * costs nothing as long as she is reading the digest rather than a bookmark from last week.
 *
 * If a stable, editable-in-place Doc is wanted later, that needs a Docs-API connector
 * (batchUpdate on existing content) added under claude.ai Settings > Connectors, a real,
 * human decision to grant a broader scope, not something this session can add itself.
 */

import { createHash } from 'node:crypto';

/** The record kept beside a kit: current Drive identity, plus an append-only history. */
export function driveRecordPath(dir) {
  return `${dir}/drive.json`;
}

/** sha256 of the resume TEXT (not the .docx bytes, which vary run to run on identical content). */
export function resumeContentHash(resumeTxt) {
  return createHash('sha256').update(resumeTxt ?? '').digest('hex');
}

/**
 * What should happen next, given the kit's current resume text and its delivery record.
 *
 * @param {string|null} resumeTxt   the current applications/<dir>/resume.txt content, or null
 *                                  if this kit has no resume yet (kit built but not tailored)
 * @param {object|null} record      the parsed drive.json, or null if never delivered
 * @returns {{action: 'skip'|'untailored'|'create'|'replace', reason: string, hash: string|null,
 *             currentFileId: string|null, previousFileId: string|null}}
 */
export function planDelivery(resumeTxt, record) {
  if (resumeTxt == null) {
    /**
     * `untailored`, NOT `skip`. They are opposite states and they shared one token.
     *
     * Found in the 2026-09-07 audit. `skip` meant both "Drive already holds this exact
     * content" (nothing to do because it is finished) and "tailoring has not run" (nothing to
     * do because it was never started), so every consumer that asked "is this kit healthy" by
     * testing `action !== 'skip'` read an EMPTY kit as a delivered one.
     *
     * The measured cost: applications/2026-08-08-waymo-... has been `kit_ready` in the ledger
     * for 29 days and holds no resume.json, no resume.txt and no drive.json. It is the oldest
     * and loudest item in the whole system, the one the session hook and the email subject
     * line both open with, and the KPI that exists to catch exactly this counted it as fine
     * while the banner told her "the resume is written and in your Drive folder".
     *
     * The display in resume-delivery-status.mjs had already worked around this by checking
     * `currentFileId` to pick its own glyph, which is the tell: the distinction was real and
     * only the token was missing.
     */
    return {
      action: 'untailored', reason: 'no resume.txt yet, tailoring has not run',
      hash: null, currentFileId: null, previousFileId: null,
    };
  }
  const hash = resumeContentHash(resumeTxt);
  if (!record || !record.file_id) {
    // A malformed or hand-edited record with no file_id is treated as undelivered rather
    // than guessed at: a wrong id would silently trash a DIFFERENT file that happens to
    // share this directory's history.
    return { action: 'create', reason: 'never delivered to Drive', hash, currentFileId: null, previousFileId: null };
  }
  if (record.resume_sha256 === hash) {
    return { action: 'skip', reason: 'Drive already holds this exact content', hash, currentFileId: record.file_id, previousFileId: null };
  }
  if (record.hand_edited) {
    /**
     * A Doc she edited by hand is never replaced. REPLACE creates the new content and then trashes the
     * old file, and the old file holds edits that exist nowhere else (2026-10-14: she changed the tagline
     * and summary of the delivered Product Operations Doc in place; 2026-10-18 the same happened to the
     * AIGC Doc and it took a ruling to adopt her copy after the fact). So the plan is a NEW document,
     * `previousFileId` stays null so nothing downstream can trash it, and `keepFileId` names the file to
     * leave alone. Mark a record with `hand_edited: { at, note }` when a Doc's modifiedTime shows a human
     * edit after the delivery.
     */
    return {
      action: 'create',
      reason: `the Drive copy was edited by hand (${record.hand_edited.at ?? 'date unknown'}); deliver the rebuild as a NEW document and leave that one alone`,
      hash, currentFileId: null, previousFileId: null, keepFileId: record.file_id,
    };
  }
  return {
    action: 'replace',
    reason: `local resume changed since the last upload (${record.uploaded_at ?? 'unknown date'})`,
    hash, currentFileId: null, previousFileId: record.file_id,
  };
}

/**
 * The record to write after a live session completes what `planDelivery` named.
 *
 * `history` is append-only, the same convention `store.advance()` already uses for
 * `data/pipeline.json`, kept here rather than inventing a second shape: every id this
 * kit's resume has ever lived at in Drive, in order, so an orphaned trash is auditable.
 */
export function recordDelivery({ fileId, hash, name, nowISO, previous = null, keep = null }) {
  return {
    file_id: fileId,
    resume_sha256: hash,
    name: name ?? null,
    uploaded_at: nowISO,
    history: [
      ...(previous?.history ?? []),
      { file_id: fileId, resume_sha256: hash, at: nowISO, ...(keep ? { kept: keep } : previous?.file_id ? { replaced: previous.file_id } : {}) },
    ],
  };
}
