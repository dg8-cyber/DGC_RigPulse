// Starts the redesigns: node redesigns/dev.mjs [--port 5181] [--design chart-paper]
// Also works in a git worktree without its own node_modules, because Node then looks further up.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vite = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin/vite.js');

const args = process.argv.slice(2);
const at = args.indexOf('--design');
if (at >= 0) [, process.env.REDESIGN] = args.splice(at, 2);

process.chdir(path.dirname(here));
process.argv = [process.argv[0], vite, '--config', path.join(here, 'vite.config.ts'), '--strictPort', ...args];
await import(pathToFileURL(vite).href);
