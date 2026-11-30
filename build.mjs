// Bundles src/ into a single self-contained file: dist/six.html
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

async function bundle(entry) {
  const result = await build({
    entryPoints: [path(entry)],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2020',
    legalComments: 'none',
    write: false,
  });
  return result.outputFiles[0].text.trim();
}

function inline(html, placeholder, content) {
  if (!html.includes(placeholder)) {
    throw new Error(`src/index.html is missing the ${placeholder} placeholder`);
  }
  return html.replace(placeholder, () => content);
}

const [js, worker, css, template] = await Promise.all([
  bundle('src/main.ts'),
  bundle('src/engine/worker.ts'),
  bundle('src/styles.css'),
  readFile(path('src/index.html'), 'utf8'),
]);

// A literal "</script" inside a bundle would end its inline script element early.
const safe = (code) => code.replace(/<\/(script)/gi, '<\\/$1');

let html = inline(template, '/*__CSS__*/', css);
html = inline(html, '/*__JS__*/', safe(js));
// The engine (with its trained weights) is kept as text and started as a background thread.
html = inline(html, '/*__WORKER__*/', safe(worker));

await mkdir(path('dist'), { recursive: true });
await writeFile(path('dist/six.html'), html);
console.log(`Built dist/six.html (${(Buffer.byteLength(html) / 1024).toFixed(1)} kB)`);
