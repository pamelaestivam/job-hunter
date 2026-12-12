// Plan 94 action 12. The ONE answer to "was this file started as the command, or imported by something else?".
// A command exports main(argv) and returns its exit code; the last lines of the file call it only when this says yes, and
// that call is the only place the file exits. Both sides are resolved through realpath, because node reports import.meta.url
// with symbolic links resolved and process.argv[1] without: a plain comparison would silently run nothing from a linked folder.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isEntrypoint(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return false; }
}

// The guard line a command ends with. `main` returns the exit code (a number; anything else means "whatever process.exitCode
// already holds", which is how a command that calls debt.mjs passes debt's failure on). A thrown error goes to `onError`
// and exits with `errorCode`; with `onError: false` it is rethrown instead, so a command that used to crash with an uncaught
// error still crashes the same way. This is the only process.exit a command has. It waits for what was already written to
// stdout and stderr to be flushed first, because a pipe can still hold a large write when process.exit is called.
export function exitAfterFlush(code) {
  process.exitCode = code;
  let pending = 2;
  const done = () => { if (--pending === 0) process.exit(code); };
  process.stdout.write('', done);
  process.stderr.write('', done);
}

export function runAsCommand(main, { errorCode = 1, onError = e => console.error(e) } = {}) {
  return Promise.resolve().then(() => main()).then(
    c => exitAfterFlush(typeof c === 'number' ? c : (process.exitCode ?? 0)),
    e => { if (onError === false) throw e; onError(e); exitAfterFlush(errorCode); },
  );
}

// For a helper deep inside a command that used to call process.exit itself: it prints what it printed before, then throws
// ExitCode(n), and the command's main wraps its body in catchExit so the code comes back as a return value instead.
export class ExitCode extends Error {
  constructor(code, message = '') { super(message); this.code = code; }
}
export async function catchExit(fn) {
  try { return await fn(); }
  catch (e) { if (e instanceof ExitCode) return e.code; throw e; }
}
