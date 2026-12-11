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

// Current build id. Prefers the git HEAD commit (changes on every pull);
// combines it with the newest mtime of any file under ./public so that a
// plain file sync (no commit, server left running) is still detected. The
// result is cached for a short TTL so frequent polls stay cheap while a new
// sync is picked up within a few seconds without restarting the server.
let buildCache = null;
let buildCachedAt = 0;
const BUILD_TTL_MS = 5000;

async function currentBuild() {
  const now = Date.now();
  if (buildCache && now - buildCachedAt < BUILD_TTL_MS) return buildCache;
  const git = await gitHead();
  const mtime = await newestMtime(ROOT);
  // Build id folds in both signals: a commit OR a changed file flips it.
  const build = [git, String(mtime)].filter(Boolean).join('-');
  buildCache = {
    version: process.env.APP_VERSION || '0.2.0',
    build,
    commit: git || null,
    generatedAt: new Date(now).toISOString(),
  };
  buildCachedAt = now;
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
