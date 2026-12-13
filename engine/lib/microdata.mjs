/**
 * schema.org MICRODATA, the other half of the Google for Jobs contract.
 *
 * ## Why this exists
 *
 * Rung 3 reads `<script type="application/ld+json">`, and when a page has none it reports
 * "renders client-side". That diagnosis is right for Google and WRONG for an employer who
 * published the same schema.org vocabulary as ATTRIBUTES instead of as a script block.
 * Google for Jobs accepts either; this repo read only one of them.
 *
 * ServiceNow is the case that forced it, measured on the runner 2026-08-19: its requisition
 * pages answer 200 with 58,745 bytes, carry ZERO `application/ld+json` blocks, and the string
 * `JobPosting` appears in the markup anyway. Its careers bundle (`/phb/app.js.v…`, 173KB,
 * read in full by the probe) names no job API at all, so there is no rung-2 route hiding
 * behind it: the posting is server-rendered into the page, in a shape we could not read.
 *
 * ## What it returns, and why that shape
 *
 * Plain objects that look exactly like the JSON-LD a page WOULD have carried: `@type` set from
 * `itemtype`, one key per `itemprop`, nested `itemscope` elements as nested objects, repeated
 * properties as arrays. That is deliberate. It means every field mapping this repo already has
 * (`extractJsonLdJobs`, `extractJsonLdPostings`, `jobPostingLocations`, `readSalary`) reads
 * microdata unchanged, and a microdata employer can never drift away from a JSON-LD one.
 *
 * ## Why a hand-rolled tokeniser rather than a DOM
 *
 * There is no DOM in this runtime and adding a parser dependency for one attribute convention
 * is not worth it. The scan is tolerant in the way browsers are: an end tag that matches
 * nothing is ignored, an unclosed element is closed by its parent, and `<script>`/`<style>`
 * bodies are skipped whole so a `<` inside JavaScript cannot corrupt the element stack.
 *
 * NOT implemented, on purpose, and named rather than left silent: `itemref` (which lets a
 * property live outside its item's subtree) and RDFa `typeof`/`property`. Both are rare on
 * careers pages. `describeJobPostingShape` COUNTS them, so if an employer ever uses one it
 * shows up as a number rather than as another page that "renders client-side".
 */

import { htmlToText, decodeEntities, jsonLdBlocks, stripComments } from './html.mjs';

const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// Elements whose value is an ATTRIBUTE, not their text. Straight from the microdata spec,
// because the alternative is reading "Apply now" as the value of a `url` property.
const ATTR_VALUE = {
  meta: 'content',
  audio: 'src', embed: 'src', iframe: 'src', img: 'src', source: 'src', track: 'src', video: 'src',
  a: 'href', area: 'href', link: 'href',
  object: 'data',
  data: 'value', meter: 'value',
  time: 'datetime',
};

/**
 * Elements HTML closes IMPLICITLY when a particular start tag follows them.
 *
 * Not pedantry: `<p itemprop="title">Growth Marketing Manager<div itemprop="description">…`
 * is ordinary careers-page markup, and a parser that waits for `</p>` reads the description
 * as part of the title. Browsers close the `<p>` when the `<div>` opens, so this does too.
 * Only the cases that actually appear inside a posting are modelled; anything else is left to
 * the tolerant end-tag handling.
 */
const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'menu',
  'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);
const CELL = new Set(['td', 'th', 'tr', 'tbody', 'tfoot', 'thead']);
const CLOSED_BY = {
  p: t => BLOCK.has(t),
  li: t => t === 'li',
  dt: t => t === 'dt' || t === 'dd',
  dd: t => t === 'dt' || t === 'dd',
  option: t => t === 'option' || t === 'optgroup',
  td: t => CELL.has(t),
  th: t => CELL.has(t),
  tr: t => t === 'tr' || t === 'tbody' || t === 'tfoot' || t === 'thead',
};

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function attrs(raw) {
  const out = {};
  ATTR.lastIndex = 0;
  let m;
  while ((m = ATTR.exec(raw ?? '')) !== null) {
    out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/**
 * `itemtype="https://schema.org/JobPosting"` → `"JobPosting"`. Multiple space-separated types
 * stay an array, which is exactly how JSON-LD carries them, so the `@type` check downstream
 * (`Array.isArray(type) ? type : [type]`) needs no special case.
 */
function typeOf(itemtype) {
  const names = String(itemtype ?? '').split(/\s+/).filter(Boolean)
    .map(t => t.replace(/[#/]$/, '').split(/[#/]/).pop())
    .filter(Boolean);
  if (!names.length) return null;
  return names.length === 1 ? names[0] : names;
}

function assign(obj, key, value) {
  if (value == null || value === '') return;
  if (!(key in obj)) { obj[key] = value; return; }
  if (Array.isArray(obj[key])) obj[key].push(value);
  else obj[key] = [obj[key], value];
}

/**
 * Every top-level microdata item on the page, as JSON-LD-shaped objects.
 *
 * `maxItems` bounds a pathological page; it caps ROOTS, so one JobPosting with two hundred
 * nested properties is never truncated halfway through its own fields.
 */
export function microdataItems(html, { maxItems = 200 } = {}) {
  /**
   * COMMENTS ARE STRIPPED FIRST, and this is a correctness rule rather than a tidiness one.
   *
   * `<!-- <div itemscope itemtype="https://schema.org/JobPosting">…` is ordinary careers-page
   * markup: CMS templates, A/B variants and disabled blocks are commented out constantly. The
   * tag scanner cannot see comment boundaries, so it read that as a live posting and minted a
   * requisition with a title nobody is hiring for.
   *
   * That is the one failure this repo does not tolerate: CLAUDE.md section 2 says never invent
   * a posting, and a fabricated title with a real employer's name beside it is indistinguishable
   * from a real one until she clicks it. Caught in review 2026-08-20, before any employer using
   * that pattern was promoted.
   *
   * Conditional comments (`<!--[if IE]>…<![endif]-->`) are the same shape and go the same way.
   * An unterminated `<!--` swallows the rest of the document, which is exactly what a browser
   * does with one.
   */
  const src = stripComments(String(html ?? ''));
  if (!src.includes('itemscope') && !src.includes('itemprop')) return [];

  const roots = [];
  // One frame per open element. `item` is set when this element opened an itemscope; `prop`
  // is set when its TEXT is still owed to an ancestor item.
  const stack = [];
  // Closing a frame is where a text-valued property is finally read, so every path that ends
  // an element goes through here: an explicit end tag, an implicit close, or end of file.
  const closeTo = (depth, endIndex) => {
    for (let i = stack.length - 1; i >= depth; i--) {
      const f = stack[i];
      if (f.prop && f.owner) {
        assign(f.owner, f.prop, htmlToText(src.slice(f.textStart, endIndex)).trim() || null);
      }
      stack.pop();
    }
  };
  const currentItem = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].item) return stack[i].item;
    return null;
  };

  TAG.lastIndex = 0;
  let m;
  while ((m = TAG.exec(src)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const selfClosing = m[4] === '/';

    if (closing) {
      // Tolerant close: find the nearest matching open element and pop down to it. An end tag
      // that matches nothing open is ignored rather than allowed to unwind the whole stack.
      let at = -1;
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === tag) { at = i; break; }
      if (at < 0) continue;
      closeTo(at, m.index);
      continue;
    }

    // A script or style body is not markup. Skip it whole, or a `<` in JavaScript pushes
    // phantom frames and every property after it lands on the wrong item.
    if (tag === 'script' || tag === 'style' || tag === 'template') {
      const close = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = src.slice(TAG.lastIndex);
      const end = rest.search(close);
      if (end >= 0) TAG.lastIndex += end;
      continue;
    }

    // Implicit closes, before this element joins the stack.
    while (stack.length) {
      const top = stack[stack.length - 1];
      const rule = CLOSED_BY[top.tag];
      if (!rule || !rule(tag)) break;
      closeTo(stack.length - 1, m.index);
    }

    const a = attrs(m[3]);
    const hasScope = 'itemscope' in a;
    const prop = a.itemprop ? a.itemprop.trim().split(/\s+/)[0] : null;
    const owner = currentItem();

    let item = null;
    if (hasScope) {
      item = {};
      const t = typeOf(a.itemtype);
      if (t) item['@type'] = t;
      if (a.itemid) item['@id'] = a.itemid;
      if (prop && owner) assign(owner, prop, item);
      else roots.push(item);
      if (roots.length > maxItems) break;
    }

    const void_ = VOID.has(tag) || selfClosing;

    // A property whose value is an attribute is resolved right here, closing tag or not.
    if (prop && !hasScope && owner) {
      const attrName = ATTR_VALUE[tag];
      const fromAttr = attrName ? a[attrName] : undefined;
      // `content` on a non-meta element is off-spec and common in the wild. Preferring it over
      // the element's text costs nothing when it is absent and rescues the pages that use it.
      const explicit = fromAttr ?? a.content;
      if (explicit !== undefined) {
        assign(owner, prop, String(explicit).trim() || null);
      } else if (void_) {
        // Nothing to read: no attribute carrier and no text. Recorded as absent, not as ''.
      } else {
        stack.push({ tag, item: null, prop, owner, textStart: TAG.lastIndex });
        continue;
      }
    }

    if (!void_) stack.push({ tag, item, prop: null, owner: null, textStart: TAG.lastIndex });
  }

  // Anything still open at EOF: a truncated page should still yield what it did say.
  closeTo(0, src.length);

  return roots;
}

/**
 * Where the word `JobPosting` actually appears, in the page's own vocabulary.
 *
 * `diagnoseHtml` could say "the page mentions JobPosting but not inside an ld+json script",
 * which names the absence and not the presence, and that is exactly the dead end §6b of
 * CLAUDE.md warns about: it took a whole probe round to learn what the page DOES carry.
 * This reports the shape, so the next round starts from a fact.
 */
export function describeJobPostingShape(html) {
  // Comment-stripped, like both readers, so the report describes the page the readers SEE.
  // A shape report that counts a commented-out template is a report that sends the next round
  // hunting for a posting no reader will ever return.
  const body = stripComments(String(html ?? ''));
  const count = re => (body.match(re) ?? []).length;
  const shape = {
    bytes: body.length,
    // Entity-decoded, like everything else that asks this question. `application/ld&#x2B;json`
    // is the shape that hid a complete ServiceNow posting behind a zero.
    ld_blocks: jsonLdBlocks(body).length,
    ld_blocks_raw_literal: count(/application\/ld\+json/gi),
    microdata_types: count(/itemtype\s*=\s*["']?[^"'>\s]*(?:schema\.org\/)?JobPosting/gi),
    itemprops: count(/\bitemprop\s*=/gi),
    itemrefs: count(/\bitemref\s*=/gi),
    rdfa: count(/\b(?:typeof|property)\s*=\s*["'][^"']*JobPosting/gi),
    json_type_keys: count(/["']@type["']\s*:\s*["']JobPosting["']/g),
    mentions: count(/JobPosting/g),
  };
  // Three windows around the first mentions. A snippet is what turns "it is in there
  // somewhere" into an edit.
  shape.contexts = [...body.matchAll(/JobPosting/g)].slice(0, 3).map(mm =>
    body.slice(Math.max(0, mm.index - 70), mm.index + 40).replace(/\s+/g, ' ').trim());
  return shape;
}

/** One line naming the shape, for a diagnostic that has to fit on a row. */
export function describeShapeLine(shape) {
  const parts = [];
  if (shape.microdata_types) parts.push(`${shape.microdata_types} schema.org/JobPosting itemtype(s) and ${shape.itemprops} itemprop attribute(s), so it is MICRODATA`);
  if (shape.rdfa) parts.push(`${shape.rdfa} RDFa JobPosting attribute(s), which nothing here reads yet`);
  if (shape.itemrefs) parts.push(`${shape.itemrefs} itemref attribute(s), which the microdata reader does not follow`);
  if (!shape.microdata_types && !shape.rdfa && shape.json_type_keys) {
    parts.push(`${shape.json_type_keys} "@type":"JobPosting" key(s) in a script that is not typed application/ld+json`);
  }
  if (!parts.length && shape.mentions) {
    parts.push(`${shape.mentions} mention(s) in none of the shapes we read; it appears as: ${shape.contexts.map(c => `"${c}"`).join(' | ')}`);
  }
  return parts.join('; ');
}
