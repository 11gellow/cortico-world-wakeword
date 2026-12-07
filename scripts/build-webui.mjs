/**
 * Builds the WebUI bundle: `src/webui/client.ts` to `dist/webui.js` + `dist/webui.css`. Those two
 * paths are what package.json's `cortico.webUiClient` / `webUiStyle` point at.
 *
 * `cortico/*` is external: the panel only touches it with `import type`, so nothing from it is in
 * the bundle. If a value import of `cortico/…` slips in, esbuild fails to resolve it here rather
 * than at load time.
 */
import * as esbuild from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const outdir = `${root}dist`;

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

const result = await esbuild.build({
  entryPoints: [{ in: `${root}src/webui/client.ts`, out: 'webui' }],
  outdir,
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  minify: true,
  sourcemap: true,
  external: ['cortico/*'],
  metafile: true,
});

for (const [path, info] of Object.entries(result.metafile.outputs)) {
  if (path.endsWith('.map')) continue;
  console.log(`${path.replace(/\\/g, '/')}  ${(info.bytes / 1024).toFixed(1)} KB`);
}
