// Bundles the spike into dist/bundle.js and dist/bundle.css (classic script, no dynamic imports).
// S1_REACT_DIR=<dir containing node_modules/react and node_modules/react-dom> bundles that React copy instead
// (used once to run tests/10-react.spec.mjs against React 18.3.1).
import { join } from 'node:path';
import { build } from 'esbuild';

const reactDir = process.env.S1_REACT_DIR;
const alias = reactDir
  ? {
      react: join(reactDir, 'node_modules', 'react'),
      'react-dom': join(reactDir, 'node_modules', 'react-dom'),
    }
  : undefined;

await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  outfile: 'dist/bundle.js',
  absWorkingDir: import.meta.dirname,
  loader: { '.css': 'css', '.svg': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"' },
  alias,
  logLevel: 'info',
});
