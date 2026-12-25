/** Where the lake lives on this machine: MARKET_LAKE, else .market/lake.sqlite beside the engine (never committed). One definition for every tool that opens it. */
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_LAKE = process.env.MARKET_LAKE || join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'), '.market', 'lake.sqlite');
