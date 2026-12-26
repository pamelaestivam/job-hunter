/**
 * avature-page.mjs: the posting on an Avature job page, which carries no JobPosting markup.
 *
 * Measured 2026-12-26 on Electronic Arts (jobs.ea.com, 283 jobs): the list page links `.../careers/JobDetail/<slug>/<id>`, and each job page is
 * server-rendered HTML with the title in `og:title`, the places under `field--locations` (a lead "Locations: ..." line and then one list per further
 * place), and the text in the article headed "Description & Requirements". A page without that title and that article is not read as a posting.
 */
import { htmlToText, decodeEntities } from './html.mjs';

const clean = s => decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')).replace(/\s+/g, ' ').trim();

/** The articles of an Avature page, each with its heading. */
function articles(html) {
  return [...String(html ?? '').matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map(m => ({
    heading: clean((m[1].match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i) ?? [])[1]),
    body: m[1].replace(/^[\s\S]*?<\/h3>/i, ''),
  }));
}

/** Every place the page names: the lead line, then one "city, state, country" per further list. */
export function placesOf(html) {
  const s = String(html ?? '');
  const at = s.search(/field--locations/);
  if (at < 0) return [];
  const block = s.slice(at, s.indexOf('</article>', at) + 1 || undefined);
  const out = [];
  const lead = clean((block.match(/<strong>\s*Locations?\s*<\/strong>\s*:?([^<]*)/i) ?? [])[1]);
  if (lead) out.push(lead);
  for (const list of block.matchAll(/<ul class="MultipleDataSetFields">([\s\S]*?)<\/ul>/gi)) {
    const parts = [...list[1].matchAll(/MultipleDataSetFieldValue">([^<]*)</g)].map(m => clean(m[1])).filter(Boolean);
    const place = parts.join(', ');
    if (place && !out.includes(place)) out.push(place);
  }
  return out;
}

/** @returns {object[]} the page's one posting, in the shape the JSON-LD extractor returns, or none. */
export function extractAvaturePosting(html, url) {
  const title = clean((String(html ?? '').match(/<meta property="og:title" content="([^"]*)"/i) ?? [])[1]);
  const text = articles(html).find(a => /^description\b/i.test(a.heading));
  const description = text ? htmlToText(text.body).trim() : '';
  if (!title || !description) return [];
  const id = (String(url).match(/\/(\d+)\/?(?:[?#]|$)/) ?? [])[1];
  return [{ title, url, identifier: id ?? url, locations: placesOf(html), description, datePosted: null }];
}
