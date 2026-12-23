/** Bundles the Sentry SDK for the local editor into its `vendor` folder. */
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { buildTarget } from '../.build/common.js';
import { editorSentryDefine, sentrySourceMapPlugins } from '../.build/sentry.js';

const { version } = JSON.parse(await readFile('./packages/mermaid/package.json', 'utf8'));

await build({
  entryPoints: ['./packages/mermaid-local-editor/sentry.js'],
  outfile: './packages/mermaid/dist/mermaid-local-editor/vendor/sentry.min.js',
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: [...buildTarget],
  // The editor has no dependencies of its own, so it uses the SDK that mermaid depends on.
  nodePaths: ['./packages/mermaid/node_modules'],
  define: editorSentryDefine(version),
  sourcemap: true,
  plugins: sentrySourceMapPlugins(`mermaid-local-editor@${version}`),
});
