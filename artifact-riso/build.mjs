// Bundles the artifact into ONE self-contained HTML file: inline CSS + JS; React and ical.js load from pinned CDNs.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const globals = {
  name: 'umd-globals',
  setup(b) {
    b.onResolve({ filter: /^react(-dom)?(\/client)?$/ }, (a) => ({ path: a.path, namespace: 'g' }));
    b.onLoad({ filter: /.*/, namespace: 'g' }, (a) => ({ contents: `module.exports = window.${a.path.startsWith('react-dom') ? 'ReactDOM' : 'React'};`, loader: 'js' }));
  },
};
const res = await build({
  entryPoints: [path.join(here, 'src/main.tsx')],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2020',
  minify: process.argv.includes('--min'),
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  plugins: [globals],
  logLevel: 'warning',
});
const js = res.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = fs.readFileSync(path.join(here, 'src/styles.css'), 'utf8');
const html = `<title>ClassFlow Riso</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="artifact-thumbnail" href="thumb.jpg">
<meta name="description" content="IB × SAT 孔版印刷学生周报">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anton&family=ZCOOL+QingKe+HuangYou&family=Space+Mono:wght@400;700&family=Noto+Sans+SC:wght@400;500;700&display=swap">
<style>
${css}
</style>
<div id="root"></div>
<script src="https://cdn.jsdelivr.net/npm/ical.js@1.5.0/build/ical.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react/18.3.1/umd/react.production.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.3.1/umd/react-dom.production.min.js"></script>
<script>
${js}
</script>
`;
const out = path.join(here, 'dist/classflow-riso.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
// local preview wrapper (adds the doctype skeleton the artifact host adds at publish time)
fs.writeFileSync(path.join(here, 'dist/preview.html'), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body>${html}</body></html>`);
console.log('wrote', out, (html.length / 1024).toFixed(0) + ' KB');
