#!/usr/bin/env node
/**
 * rules-layers.mjs: how CLAUDE.md splits into the four rule layers (docs/34), and the text of one layer.
 *
 *   node engine/rules-layers.mjs                 counts per layer, and any problem (exit 1 on a problem)
 *   node engine/rules-layers.mjs --layer shared  print that layer's text
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './lib/paths.mjs';
import { LAYERS, rulesProblems, splitLayers } from './lib/rules.mjs';

export function main(argv, root = ROOT) {
  const s = splitLayers(readFileSync(join(root, 'CLAUDE.md'), 'utf8'));
  const i = argv.indexOf('--layer');
  if (i >= 0) {
    const l = argv[i + 1];
    if (!LAYERS.includes(l)) { console.error(`--layer must be one of ${LAYERS.join(', ')}`); return 2; }
    process.stdout.write(s.byLayer[l] + '\n');
    return 0;
  }
  const sum = LAYERS.reduce((n, l) => n + s.counts[l], 0);
  console.log(`CLAUDE.md: ${s.total} non-blank lines in ${s.blocks.length} marked blocks`);
  for (const l of LAYERS) console.log(`  ${l.padEnd(9)} ${String(s.counts[l]).padStart(5)} lines in ${s.blocks.filter(b => b.layer === l).length} blocks`);
  console.log(`  ${'sum'.padEnd(9)} ${String(sum).padStart(5)} (must equal ${s.total})`);
  const problems = rulesProblems(root);
  for (const p of problems) console.log(`  PROBLEM ${p}`);
  return problems.length || sum !== s.total ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
