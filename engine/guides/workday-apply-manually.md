# Filling a Workday "apply manually" form

*Read this before touching a Workday form. It comes from one real application that took about ten rounds to get across, eight of
them avoidable. The avoidable ones: opening with "I cannot type in your browser" when a browser was connected; using `form_input`
on the repeating groups although it does not commit; not warning that the guest draft dies; trying input methods one after
another instead of measuring once; asking the candidate to click Next and Back to test guesses; proposing a fake entry.*

## The defect

**Workday's guest `applyManually` flow silently loses entries in a repeating group
(Work Experience, Education, Certifications) on page navigation.** Entries render in the
browser DOM but are not written into the submitted application. The exact trigger was
never fully isolated across ~10 rounds, but two behaviours were reproduced every time:

1. **Entries from a *previous visit* to the page detach.** If the candidate clicks `Back`
   from a later step and returns to My Experience, the entries there render but are no
   longer in Workday's live model. A later navigation serializes only entries that were
   added in the *current* visit.
2. **The first entry in the list is fragile.** On the forward navigation off My Experience
   it is the one most likely to be dropped.

Input method made no difference: fast `form_input`, real `computer` keystrokes with `Tab`
blur, and slow human-paced typing with 10s waits between entries all lost entries the same
way. There is no incremental save - the only network call during a fill is telemetry
(`uxi-ingestion...workday.com`); the whole form POSTs once, on `Next`.

Single-instance sections are unaffected: My Information, one Education entry, the
Resume/CV upload, and LinkedIn survived every round-trip.

## The recipe that worked

All 3 target Work Experience entries reached the Review page with this, after nothing
else had:

1. **One clean visit.** If the candidate has clicked `Back` to My Experience at any point,
   treat every entry on the page as untrusted:
   - **Work Experience 1 has no Delete button.** Repurpose it: click each field, real
     `Ctrl+A` then `Delete` (a JS `value = ''` does NOT clear it in Workday's model),
     then retype.
   - Delete every other entry (`Delete` button on WE2+), then rebuild.
2. **Build all N entries back to back, no navigation between them.** Real `computer`
   keystrokes, `Tab` out of every field. Dates: click the month spinbutton, type `MMYYYY`
   (e.g. `062025`) - it fills month then auto-advances to year.
3. **Forward to Review exactly once. Never `Back`.** Every departure-from-and-return-to
   My Experience is what dropped entries; one forward pass on a clean fill kept all N.
4. **If it still drops the position-1 entry**, order so the least-critical role sits at
   Work Experience 1. (Never add a throwaway sacrificial entry.)

## Entry order

Fill Work Experience in **reverse-chronological order** (newest role first). The flow does
not date-sort, so fill order = display order. Fixing the order afterwards
needs a `Back`, which loses entries, so get the order right on the fill.

## If it still collapses to one entry

Fall back: keep the single most recent role in Work Experience, one real Education entry,
and **upload the resume PDF** - it carries the full history and it persists across
navigation. A recruiter reads the resume; the one structured entry being the current role
is correct. This is a complete, honest application, not a compromise on truth.

## Field mechanics

- **Native `<select>`** (Degree, State): click to open, type the option text, click the row.
  Degree offers only GED / High School / Associates / Bachelors / Masters / Doctorate / JD
  - no "Certificate". State stays disabled until Country = "United States of America".
- **Workday custom search prompt** (Field of Study, Skills, Certification, "How did you
  hear"): the async search fires only on trusted keystrokes (`computer type`), never on
  `form_input`. Type, wait ~3s, then read `[data-automation-id="promptOption"]` /
  `[role="option"]` via `javascript_tool` and click the exact match.
  - Field of Study is NOT filtered client-side: it shows ~100 alphabetical options and you
    scroll. Pick the closest exact row.
  - Certification is a closed catalog keyed by issuer (large vendors and professional bodies) with no
    free-text - academic / MOOC certificates cannot go there. Leave certs to the resume.
- **Dates**: `form_input` with a number works for single-instance sections; for repeating
  groups use real keystrokes (`MMYYYY` into the month spinbutton).
- **Checkbox "I currently work here"**: verify `.checked` (a checkbox `.value` is always
  `"on"`); a stray Tab/click can toggle it.

## Resume upload

`mcp__claude-in-chrome__file_upload` against the `type="file"` input ref works and the
upload persists across navigation. Pull the current PDF from Drive first, with the
connector's `download_file_content` and `exportMimeType: application/pdf`, then decode the base64 to a real `.pdf` and upload that.
The result is > 100KB and exceeds the tool token cap, so it writes to a file - decode from
there with a small node script.

## Session and browser realities

- **Guest drafts do not survive days.** The session times out; work is lost. Do the whole
  application in one sitting, through to the point the candidate submits. Warn the candidate up front.
- **You cannot drive the candidate's existing browser tab.** The Claude-in-Chrome
  extension only acts on tabs in its own MCP tab group. Open a fresh tab
  (`tabs_create_mcp` / `navigate`) - the guest `applyManually` flow loads without a login.
- **A session's own headless browser is not the candidate's browser.** It has none of their sign-ins; use it to read a page, never to
  apply.

## Do not

- Do not click `Next`, `Back`, or `Submit` - the candidate does every page transition and
  the submit. You fill and stop.
- Do not vary the input method hoping one sticks - all three were tried and none beat the
  navigation loss. The lever is *visit discipline*, not typing.
- Do not keep re-adding dropped entries across multiple `Back` navigations. Each `Back`
  detaches or drops entries; the fix is one clean visit + one forward pass.
- Do not add a fake/sacrificial work-experience entry to absorb the position-1 loss -
  it is a false statement on an application. Order a real least-critical role there instead.
