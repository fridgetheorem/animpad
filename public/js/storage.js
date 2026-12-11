// Board persistence. Local-first: localStorage is the synchronous source of
// truth the editor reads/writes, and every change is mirrored to the server
// (data/boards/*.json) in the background so projects follow you across devices
// that share the same server. If the server is unreachable, everything still
// works locally and syncs when it comes back.

const INDEX_KEY = 'animpad:index';
const BOARD_PREFIX = 'animpad:board:';
const LAST_KEY = 'animpad:last';

/* ---------- Local (localStorage) ---------- */

export function listBoards() {
  const raw = localStorage.getItem(INDEX_KEY);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

function writeIndex(index) {
  localStorage.setItem(INDEX_KEY, JSON.stringify(index));
}

function upsertIndex(board) {
  const index = listBoards().filter((b) => b.id !== board.id);
  index.push({ id: board.id, name: board.name, updated: board.updated });
  index.sort((a, b) => b.updated - a.updated);
  writeIndex(index);
}

export function saveBoard(board) {
  board.updated = Date.now();
  localStorage.setItem(BOARD_PREFIX + board.id, JSON.stringify(board));
  upsertIndex(board);
  localStorage.setItem(LAST_KEY, board.id);
  // Mirror to the server (fire and forget; failures are non-fatal).
  pushToServer(board);
}

export function loadBoard(id) {
  const raw = localStorage.getItem(BOARD_PREFIX + id);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function deleteBoard(id) {
  localStorage.removeItem(BOARD_PREFIX + id);
  writeIndex(listBoards().filter((b) => b.id !== id));
  if (localStorage.getItem(LAST_KEY) === id) localStorage.removeItem(LAST_KEY);
  deleteOnServer(id);
}

export function lastBoardId() {
  return localStorage.getItem(LAST_KEY);
}

// Write a board into localStorage WITHOUT bumping `updated` or re-pushing to
// the server. Used when pulling a server board down during sync.
function storeLocalRaw(board) {
  localStorage.setItem(BOARD_PREFIX + board.id, JSON.stringify(board));
  upsertIndex(board);
}

/* ---------- Server mirror (data/boards via /api/boards) ---------- */

let serverAvailable = true; // flips false after a failed call, retried on sync

async function pushToServer(board) {
  try {
    const res = await fetch('/api/boards/' + encodeURIComponent(board.id), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(board),
    });
    serverAvailable = res.ok;
  } catch {
    serverAvailable = false;
  }
}

async function deleteOnServer(id) {
  try { await fetch('/api/boards/' + encodeURIComponent(id), { method: 'DELETE' }); }
  catch { /* offline: local delete stands; a later sync may re-pull it */ }
}

export function isServerAvailable() { return serverAvailable; }

// Reconcile local and server board sets. For each id:
//   - server newer (or missing locally)  -> pull server copy into localStorage
//   - local newer (or missing on server) -> push local copy to the server
// "newer" compares the `updated` timestamp. Returns a summary for the caller.
export async function syncFromServer() {
  let serverList;
  try {
    const res = await fetch('/api/boards', { cache: 'no-store' });
    if (!res.ok) throw new Error('list failed');
    serverList = (await res.json()).boards || [];
    serverAvailable = true;
  } catch {
    serverAvailable = false;
    return { ok: false, pulled: 0, pushed: 0 };
  }

  const localList = listBoards();
  const localById = new Map(localList.map((b) => [b.id, b]));
  const serverById = new Map(serverList.map((b) => [b.id, b]));
  let pulled = 0, pushed = 0;

  // Pull: server has a board that's newer than local or absent locally.
  for (const s of serverList) {
    const l = localById.get(s.id);
    if (!l || (s.updated || 0) > (l.updated || 0)) {
      try {
        const res = await fetch('/api/boards/' + encodeURIComponent(s.id), { cache: 'no-store' });
        if (res.ok) { storeLocalRaw(await res.json()); pulled++; }
      } catch { /* skip this one */ }
    }
  }

  // Push: local has a board that's newer than server or absent on server.
  for (const l of localList) {
    const s = serverById.get(l.id);
    if (!s || (l.updated || 0) > (s.updated || 0)) {
      const board = loadBoard(l.id);
      if (board) { await pushToServer(board); pushed++; }
    }
  }

  return { ok: true, pulled, pushed };
}
