// Static file server for the spike (127.0.0.1 only). It serves index.html and dist/*.
// `?csp=<name>` on the page request adds a Content-Security-Policy header (see CSP below), for the
// CSP probe (LLD P3 §15 "VERIFY S1"). Throwaway, not shipped.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname);
const port = Number(process.env.S1_PORT ?? 4317);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

// Named policies. `report` collects the violations in the page (securitypolicyviolation event).
const CSP = {
  // Nothing inline at all.
  strict: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:",
  // Inline style attributes and style elements allowed, scripts from self only.
  'style-inline': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:",
  // As style-inline, with the recommendation of LLD P3 §15 (connect-src wss:, img-src blob:).
  adopter: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src 'self' wss:",
};

const server = createServer((req, res) => {
  void (async () => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      const file = resolve(root, '.' + pathname);
      if (file !== root && !file.startsWith(root + sep)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      if (file.includes(`${sep}node_modules${sep}`) || file.includes(`${sep}results${sep}`)) {
        res.writeHead(404).end('not found');
        return;
      }
      const body = await readFile(file);
      /** @type {Record<string, string>} */
      const headers = { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
      const csp = url.searchParams.get('csp');
      if (csp && Object.hasOwn(CSP, csp) && pathname === '/index.html') {
        headers['Content-Security-Policy'] = CSP[csp];
      }
      res.writeHead(200, headers).end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  })();
});

server.listen(port, '127.0.0.1', () => {
  console.log(`S1 server on http://127.0.0.1:${port}`);
});
