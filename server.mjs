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

// Current build id. Combines several signals so any realistic change is
// detected without restarting the server:
//   - git HEAD short hash (flips on a commit/pull), and
//   - a digest of ./public: file count + total byte size + newest mtime
//     (flips on an edit, add, delete, or rename even if a sync preserves
//      mtimes from the commit).
// Cached for a short TTL so frequent polls stay cheap while a sync is picked
// up within a few seconds.
let buildCache = null;
let buildCachedAt = 0;
const BUILD_TTL_MS = 5000;

async function currentBuild() {
  const now = Date.now();
  if (buildCache && now - buildCachedAt < BUILD_TTL_MS) return buildCache;
  const git = await gitHead();
  const d = await publicDigest(ROOT);
  const build = [git, `${d.count}f`, `${d.size}b`, `m${d.newest}`].filter(Boolean).join('-');
  const changed = buildCache && buildCache.build !== build;
  buildCache = {
    version: process.env.APP_VERSION || '0.2.0',
    build,
    commit: git || null,
    generatedAt: new Date(now).toISOString(),
  };
  buildCachedAt = now;
  if (changed) console.log(`[build] changed -> ${build}`);
  return buildCache;
}

function gitHead() {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname }, (err, out) => {
      resolve(err ? null : out.trim());
    });
  });
}

// Walk ./public and return { count, size, newest } describing its contents.
async function publicDigest(dir) {
  let count = 0, size = 0, newest = 0;
  async function walk(d) {
    let entries;
    try { entries = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        try {
          const s = await stat(p);
          count += 1;
          size += s.size;
          newest = Math.max(newest, s.mtimeMs);
        } catch { /* skip */ }
      }
    }
  }
  await walk(dir);
  return { count, size, newest: Math.round(newest) };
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

    // Stamp the current build into index.html so the client's version watcher
    // uses the exact build that produced this page as its baseline. This
    // catches a sync that lands between the HTML being served and the first
    // poll (otherwise the first poll would just adopt the new build silently).
    if (pathname === '/index.html') {
      const b = await currentBuild();
      const html = data.toString('utf8').replace(
        '</head>',
        `  <meta name="app-build" content="${b.build}">\n</head>`);
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(html);
      return;
    }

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

server.listen(PORT, async () => {
  const b = await currentBuild();
  console.log(`animpad running at http://localhost:${PORT}`);
  console.log(`[build] ${b.build}`);
});
