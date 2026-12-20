import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { migrate } from '../packages/cli/src/migrate-vite.mjs';
export { migrate };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	console.log(migrate(readFileSync(process.argv[2], 'utf8')));
