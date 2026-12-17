/**
 * The one reader for `--name=value` and `--name value` command-line options (docs/43, 2026-12-16).
 *
 * Why it exists: engine/scout.mjs read only `--name=value`, and feed.yml passed `--run-budget-ms 3600000 --enrich-budget-ms 3600000`
 * with a space. Both were silently ignored, so every feed run used the 17 minute run budget and the 5 minute enrichment budget
 * (health.json said "8571 of 20165 role(s) ship without a fetched description because the 5min enrichment budget was spent") while the
 * workflow file read as if it allowed an hour. A value that is silently ignored is a gap that looks like a setting.
 *
 * Rules: `--name=value` wins; otherwise `--name value` is read only when the next token is not itself an option; otherwise the default.
 * `optNames` lists every `--name` seen with a value so a caller can refuse an unknown one.
 */
export function makeOpt(argv) {
  return (name, dflt = '') => {
    const eq = argv.find(a => a.startsWith(`--${name}=`));
    if (eq) return eq.slice(name.length + 3);
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('--') ? argv[i + 1] : dflt;
  };
}

/** Every `--name value` pair (space form) in a command line string, for the workflow audit in the suite. */
export function spaceFormPairs(commandLine) {
  const out = [];
  const re = /(?:^|\s)--([a-z][a-z0-9-]*)\s+(?!--)([^\s]+)/g;
  let m;
  while ((m = re.exec(commandLine))) out.push({ name: m[1], value: m[2] });
  return out;
}
