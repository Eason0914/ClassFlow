// Bundles the Electron main process (server included) into one CommonJS file and stages the app folder
// that electron-builder packages: desktop/app/{main.cjs, web/, icon.png, package.json}.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = path.join(here, 'app');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(here, 'main.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: path.join(out, 'main.cjs'),
  external: ['electron'],
  minify: true,
  logLevel: 'warning',
});

if (!fs.existsSync(path.join(root, 'dist-web', 'index.html'))) throw new Error('run `npm run build` first (dist-web missing)');
fs.cpSync(path.join(root, 'dist-web'), path.join(out, 'web'), { recursive: true });
fs.copyFileSync(path.join(root, 'web/public/icons/icon-512.png'), path.join(out, 'icon.png'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(out, 'package.json'),
  JSON.stringify({ name: 'classflow', productName: 'ClassFlow', version: pkg.version, description: pkg.description, author: 'ClassFlow', main: 'main.cjs' }, null, 2),
);
console.log('staged', out);
