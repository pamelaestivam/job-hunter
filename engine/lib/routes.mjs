/**
 * routes.mjs: how THIS repository refreshes its data and checks a page. One definition of the words every tool prints.
 *
 * No private repository runs GitHub Actions, the owners' included (docs/40, owner ruling 2026-12-25): everyone reads the shared feed
 * and checks a page from the session. The owners' repository refreshes with engine/refresh.mjs (pull, check, save to master in one step);
 * a client's with engine/pull.mjs, which their own session then saves (engine/save.mjs).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './paths.mjs';

/** Is this the owners' repository, where the toolkit and the shared repository are built? The builder is shipped to nobody. */
export const isOwnersRepo = (root = ROOT) => existsSync(join(root, 'engine', 'release', 'build-feed-workspace.mjs'));

const REGION = { normal: '', remote: ' --region remote', extended: ' --region extended' };

/** The command that refreshes a corpus from the shared feed. */
export const pullCommand = (corpus = 'normal', root = ROOT) => `NODE_USE_ENV_PROXY=1 node engine/${isOwnersRepo(root) ? 'refresh' : 'pull'}.mjs${REGION[corpus] ?? ''}`;

/** The command that fetches the pages of these roles (codes or keys) from this session. */
export const verifyCommand = ids => `NODE_USE_ENV_PROXY=1 node engine/verify-live.mjs --keys=${Array.isArray(ids) ? ids.join(',') : ids}`;
