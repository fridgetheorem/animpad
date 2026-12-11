// Minimal zero-dependency static file server for animpad.
// Serves files from ./public. Run with: node server.mjs
import { createServer } from 'node:http';
import { readFile, stat, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 5173;

// Current build id. Prefers the git HEAD commit (changes on every pull/sync);
// falls back to the newest mtime of any file under ./public. Computed once at
// startup so a running server restarted after a sync reports the new build
// without any extra tooling.
let buildCache = null;
async function currentBuild() {
  if (buildCache) return buildCache;
  const git = await gitHead();
  const mtime = await newestMtime(ROOT);
  buildCache = {
    version: process.env.APP_VERSION || '0.2.0',
    build: git || String(mtime),
    commit: git || null,
    generatedAt: new Date().toISOString(),
  };
  return buildCache;
}

function gitHead() {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname }, (err, out) => {
      resolve(err ? null : out.trim());
    });
  });
}

async function newestMtime(dir) {
  let newest = 0;
  async function walk(d) {
    let entries;
    try { entries = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        try { const s = await stat(p); newest = Math.max(newest, s.mtimeMs); } catch { /* skip */ }
      }
    }
  }
  await walk(dir);
  return Math.round(newest);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';

    // Build-info endpoint the client polls to detect a new deployment.
    if (pathname === '/version.json') {
      const body = JSON.stringify(await currentBuild());
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    // Prevent path traversal: resolve and ensure it stays under ROOT.
    const filePath = normalize(join(ROOT, pathname));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    const data = await readFile(filePath);
    const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch (err) {
    if (err.code === 'ENOENT') {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    } else {
      res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Server error');
    }
  }
});

server.listen(PORT, () => {
  console.log(`animpad running at http://localhost:${PORT}`);
});
