import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const SIDECAR_VERSION: string = (require('../package.json') as { version: string }).version;
export const PLAYWRIGHT_VERSION: string = (
  require('playwright-core/package.json') as { version: string }
).version;
