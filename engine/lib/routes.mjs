/**
 * routes.mjs: how THIS repository refreshes its data and checks a page. One definition of the words every tool prints.
 *
 * The owners' repository has its own runner workflows, so its tools say "dispatch scout.yml". A client's repository has none: it
 * reads the shared feed (engine/pull.mjs) and checks a page from the session. Until 2026-12-24 every tool printed the owners' route
 * in both, so a client's session was told to start a workflow that does not exist there. The test is the file itself, not a setting.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './paths.mjs';

/** Does this checkout hold the workflow? */
export const hasWorkflow = (file, root = ROOT) => Boolean(file) && existsSync(join(root, '.github', 'workflows', file));

const REGION = { normal: '', remote: ' --region remote', extended: ' --region extended' };

/** The command that refreshes a corpus from the shared feed. */
export const pullCommand = (corpus = 'normal') => `NODE_USE_ENV_PROXY=1 node engine/pull.mjs${REGION[corpus] ?? ''}`;

/** The command that fetches the pages of these roles (codes or keys) from this session. */
export const verifyCommand = ids => `NODE_USE_ENV_PROXY=1 node engine/verify-live.mjs --keys=${Array.isArray(ids) ? ids.join(',') : ids}`;

/** The owners' words when the workflow is here, the client's when it is not. */
export const route = (file, owners, client, root = ROOT) => (hasWorkflow(file, root) ? owners : client);
