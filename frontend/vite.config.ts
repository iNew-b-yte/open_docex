import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';

// Library build of @open-docex/client (LLD Part 1 §1.5, Part 3 §1): ESM only, declarations
// from `tsc -b` (dist/types), CSS as dist/lib/style.css for the adopter to import. No <style>
// tag is injected at runtime, so the adopter's CSP stays theirs. The sheet editor is a lazy chunk
// (a dynamic import in src/mount.ts), and its CSS is dist/lib/sheet.css (see sheetCss below).

interface Manifest {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const manifest = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as Manifest;

// Every dependency and peer dependency, and their subpaths, stays external to the bundle
// (P1 §1.5). P3 §1 also names rxjs, prosemirror-* and @univerjs/*, which are listed here too so
// they stay external as soon as V2 adds them.
const externalNames = [
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.peerDependencies ?? {}),
  'react',
  'react-dom',
  'rxjs',
  '@open-docex/shared',
];
const externalPrefixes = ['prosemirror-', '@univerjs/'];
const isExternal = (id: string): boolean =>
  externalNames.some((name) => id === name || id.startsWith(`${name}/`)) ||
  externalPrefixes.some((prefix) => id.startsWith(prefix));

const require = createRequire(import.meta.url);

// The CSS of the Univer packages that ship one (LLD Part 3 §1: sheet.css is Univer's CSS). Order
// follows Univer's own layering: design first, the UI on top of it.
const UNIVER_CSS = ['design', 'ui', 'docs-ui', 'sheets-ui', 'sheets-formula-ui'].map((p) => `@univerjs/${p}/lib/index.css`);

/**
 * Emits `sheet.css`: the CSS of the Univer packages, then `src/sheet/sheet.css`. It is not part
 * of `style.css`, so a text-only adopter does not load it. The files are joined as they are:
 * Univer's CSS has no `@import`, and its one `url()` is an example in a rule.
 */
function sheetCss(): Plugin {
  return {
    name: 'open-docex:sheet-css',
    generateBundle() {
      const parts = UNIVER_CSS.map((spec) => readFileSync(require.resolve(spec), 'utf8'));
      parts.push(readFileSync(new URL('./src/sheet/sheet.css', import.meta.url), 'utf8'));
      this.emitFile({ type: 'asset', fileName: 'sheet.css', source: parts.join('\n') });
    },
  };
}

export default defineConfig({
  plugins: [sheetCss()],
  build: {
    target: 'es2022',
    outDir: 'dist/lib',
    lib: {
      entry: 'src/index.ts',
      formats: ['es'],
      fileName: 'index',
      cssFileName: 'style',
    },
    rolldownOptions: {
      external: isExternal,
    },
  },
});
