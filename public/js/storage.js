// Local persistence for boards using localStorage.
// Boards are stored under a single index plus one key per board.

const INDEX_KEY = 'animpad:index';
const BOARD_PREFIX = 'animpad:board:';
const LAST_KEY = 'animpad:last';

export function listBoards() {
  const raw = localStorage.getItem(INDEX_KEY);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

function writeIndex(index) {
  localStorage.setItem(INDEX_KEY, JSON.stringify(index));
}

export function saveBoard(board) {
  board.updated = Date.now();
  localStorage.setItem(BOARD_PREFIX + board.id, JSON.stringify(board));
  const index = listBoards().filter((b) => b.id !== board.id);
  index.push({ id: board.id, name: board.name, updated: board.updated });
  index.sort((a, b) => b.updated - a.updated);
  writeIndex(index);
  localStorage.setItem(LAST_KEY, board.id);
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
}

export function lastBoardId() {
  return localStorage.getItem(LAST_KEY);
}
