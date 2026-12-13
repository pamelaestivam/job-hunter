/**
 * rules.mjs: the one reader of the working rules a session loads, and of the layer each rule belongs to.
 *
 * docs/33 DR-3 and DR-6 split the rules into four layers, docs/34 lists which part goes where:
 *   universal  every client, every repository, every artifact; not a setting (for example no em dashes)
 *   shared     every client gets it with the toolkit, written in role words
 *   client     this client's own rulings, people and tools; never shipped
 *   owner      the owners' working material (incident stories, runner operations); never shipped
 *
 * Until a cloud session is seen loading `.claude/rules/` (docs/33 section 7), the rules stay inside CLAUDE.md in marked
 * blocks: a line `<!-- yw-layer: NAME -->` starts a block that runs to the next marker, so every line belongs to exactly
 * one layer. Tests that look for a rule read through `readRules()`, so moving a block into `.claude/rules/yw-*.md` later
 * does not blind them.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './paths.mjs';

export const LAYERS = Object.freeze(['universal', 'shared', 'client', 'owner']);
const MARKER = /^\s*<!-- yw-layer: ([a-z]+) -->\s*$/;

/** Every rules file a session loads, in load order: CLAUDE.md, then `.claude/rules/yw-*.md` sorted. */
export function rulesFiles(root = ROOT) {
  const out = [join(root, 'CLAUDE.md')];
  const dir = join(root, '.claude', 'rules');
  if (existsSync(dir)) out.push(...readdirSync(dir).filter(f => /^yw-.*\.md$/.test(f)).sort().map(f => join(dir, f)));
  return out.filter(existsSync);
}

/** The whole text a session loads as rules. */
export const readRules = (root = ROOT) => rulesFiles(root).map(f => readFileSync(f, 'utf8')).join('\n');

/**
 * Split marked text into layers. Returns { blocks: [{layer, start, lines}], byLayer: {layer: text}, counts: {layer: lines},
 * problems: [...] }. A problem is a line before the first marker, an unknown layer name, a malformed or fenced marker, or
 * (with requireAll, the default, used for CLAUDE.md) a layer with no block.
 */
export function splitLayers(text, { requireAll = true } = {}) {
  const lines = String(text).split('\n');
  const blocks = []; const problems = [];
  let cur = null; let fence = false;
  lines.forEach((ln, i) => {
    if (/^\s*(```|~~~)/.test(ln)) fence = !fence;
    const m = fence ? null : ln.match(MARKER);
    // A line that mentions the marker but is not one (wrong case, missing spaces, trailing text, inside a code block) would
    // silently leave the text after it in the previous layer, so it is a problem rather than prose (review 2026-12-11).
    if (!m && /yw[-_ ]?layer/i.test(ln)) problems.push(`line ${i + 1}: a malformed layer marker${fence ? ' (inside a code block)' : ''}; write it exactly as <!-- yw-layer: NAME --> on its own line`);
    if (m) {
      if (!LAYERS.includes(m[1])) problems.push(`line ${i + 1}: unknown layer "${m[1]}"`);
      cur = { layer: m[1], start: i + 1, lines: [] }; blocks.push(cur); return;
    }
    if (!cur) { if (ln.trim()) problems.push(`line ${i + 1}: text before the first layer marker`); return; }
    cur.lines.push(ln);
  });
  const byLayer = Object.fromEntries(LAYERS.map(l => [l, blocks.filter(b => b.layer === l).map(b => b.lines.join('\n')).join('\n')]));
  const counts = Object.fromEntries(LAYERS.map(l => [l, blocks.filter(b => b.layer === l).reduce((n, b) => n + b.lines.filter(x => x.trim()).length, 0)]));
  if (requireAll) for (const l of LAYERS) if (!blocks.some(b => b.layer === l)) problems.push(`no block for layer "${l}"`);
  return { blocks, byLayer, counts, problems, total: lines.filter(x => x.trim() && !MARKER.test(x)).length };
}

/** Problems in every rules file, each split on its own, so a `.claude/rules/yw-*.md` file that does not open with a marker
 * cannot inherit CLAUDE.md's last layer. */
export function rulesProblems(root = ROOT) {
  return rulesFiles(root).flatMap((f, i) => splitLayers(readFileSync(f, 'utf8'), { requireAll: i === 0 }).problems.map(p => `${f.slice(root.length + 1)}: ${p}`));
}

/**
 * The titles of the rules in a block of text (headings, and bold rule names that open a line or a list item), normalised
 * (markup, numbering and spacing removed). The toolkit's rule files map each title of the universal and shared layers to
 * the section that carries it, so a rule added to CLAUDE.md cannot silently miss the toolkit (engine/release/rules/sources.json).
 */
export function ruleTitles(text) {
  const re = /^(?:#+ .*|\s*- \*\*[^*]{8,}\*\*|\s*\d+\. \*\*[^*]{8,}\*\*|\*\*[A-Z][^*]{8,}\*\*)/gm;
  return [...new Set((String(text).match(re) ?? []).map(t => t.replace(/^\s*(?:#+|-|\d+\.)\s*/, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()))];
}
