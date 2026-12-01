// Bundles the Node server into a single CommonJS file + copies dist-web/ into dist-server/.
// Target server only needs Node >= 22.13 (zero node_modules, zero build step on 1GiB ECS).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = path.join(root, 'dist-server');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(here, 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: path.join(out, 'server.cjs'),
  minify: true,
  logLevel: 'warning',
});

const webDist = path.join(root, 'dist-web');
if (!fs.existsSync(path.join(webDist, 'index.html'))) {
  throw new Error('run `npm run build` first (dist-web missing)');
}
fs.cpSync(webDist, path.join(out, 'web'), { recursive: true });

const bytes = fs.statSync(path.join(out, 'server.cjs')).size;
console.log(`staged ${out} (server.cjs: ${(bytes / 1024).toFixed(0)} KiB)`);
