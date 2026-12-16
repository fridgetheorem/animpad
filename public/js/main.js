// animpad main app: tools, input, selection, frames, playback, projects.
import { Renderer, shapeBounds, arrowHandles, boxHandles, arrowControlPoint, arrowPointAt,
  shapeAnchors, syncArrowBindings, setImageLoadCallback } from './renderer.js';
import { createBoard, createFrame, createShape, normalizeBoard, DEFAULT_FRAME_MS,
  uid, createClip, clipDefaults, CURVES, ANIMATABLE } from './model.js';
import { timelineTotal, resolveTime, renderScene, composeFrame, shapeAtT, frameOffsets } from './playback.js';
import { frameRegion, regionHandles, resizeRegionByHandle } from './camera.js';
import { drawFlowMarker } from './flow.js';
import { exportGif, downloadBlob } from './export-gif.js';
import { exportVideo, videoSupported } from './export-video.js';
import { setIcon, icon } from './icons.js';
import { VERSION, BUILD } from './version.js';
import { getPref, setPref, onPrefChange, getPrefs } from './settings.js';
import { watchVersion } from './version-watch.js';
import { createColorPicker, DEFAULT_PALETTE } from './color-picker.js';
import * as store from './storage.js';

const canvas = document.getElementById('canvas');
const overlay = document.getElementById('canvas-overlay');
const renderer = new Renderer(canvas);

const state = {
  board: null,
  frameIndex: 0,
  tool: 'select',
  selectedId: null,
  selectedIds: new Set(),  // multi-selection from the marquee tool
  clipSelId: null,         // selected effect clip on the frame timeline
  playheadT: 0,            // playhead position 0..1 within the current frame
  // interaction
  drag: null,          // { mode, ... } active pointer interaction
  playing: false,
  scrubbing: false,
  settingRegion: false,
  savedCamera: null,
  snapGuides: null,     // { vx:[worldX], hy:[worldY] } active alignment guides
};

/* ---------- Board lifecycle ---------- */

function activeFrame() {
  return state.board.frames[state.frameIndex];
}

function loadBoardIntoState(board) {
  state.board = normalizeBoard(board);
  state.frameIndex = 0;
  state.selectedId = null;
  state.selectedIds.clear();
  document.getElementById('project-name').textContent = board.name;
  renderFramesRow();
  renderFrameTimeline();
  syncFrameDurationInput();
  updatePropertiesPanel();
  draw();
}

function init() {
  initIcons();
  applyCanvasTheme();
  const lastId = store.lastBoardId();
  const existing = lastId ? store.loadBoard(lastId) : null;
  loadBoardIntoState(existing || createBoard('Untitled board'));
  resetHistory();
  initSettingsUI();
  // Watch for a newer app build (e.g. after this machine syncs the repo) and
  // show a reload banner. Default endpoint is /version.json.
  watchVersion();
  // Pull any boards saved on the server (other devices) and merge them in.
  syncWithServer({ initial: true });
  // Repaint when a pasted/loaded image finishes decoding.
  setImageLoadCallback(() => { if (!state.playing && !state.scrubbing) draw(); });
}

// Reconcile local and server boards. On the initial sync, if the currently
// open board got a newer copy from the server, reload it so this device shows
// the latest. Never clobbers unsaved in-progress edits mid-drag.
async function syncWithServer({ initial = false } = {}) {
  const openId = state.board && state.board.id;
  const result = await store.syncFromServer();
  if (!result.ok) return result;
  if (initial && openId) {
    const latest = store.loadBoard(openId);
    // Reload only if the server copy is newer and we're not mid-interaction.
    if (latest && latest.updated > (state.board.updated || 0) && !state.drag && !state.playing) {
      loadBoardIntoState(latest);
      resetHistory();
      flash('Synced from server');
    }
  }
  return result;
}

// Apply the canvas theme preference to the stage background behind the canvas.
function applyCanvasTheme() {
  const dark = getPref('canvasTheme') === 'dark';
  document.getElementById('stage').style.background = dark ? '#1b1b20' : '#f6f6f4';
}

/* ---------- Undo / redo ---------- */
// Snapshot-based: pushHistory() saves the board BEFORE a mutation.
// Keeps the current frame index + selection with each snapshot so undo
// returns you to the same context.

const history = { past: [], future: [], limit: 50 };

function snapshot() {
  return {
    board: JSON.parse(JSON.stringify(state.board)),
    frameIndex: state.frameIndex,
    selectedId: state.selectedId,
  };
}

function resetHistory() {
  history.past = [];
  history.future = [];
}

// Call immediately before changing the board. Clears the redo stack.
function pushHistory() {
  history.past.push(snapshot());
  if (history.past.length > history.limit) history.past.shift();
  history.future = [];
  scheduleAutosave();
}

function applySnapshot(snap) {
  state.board = snap.board;
  state.frameIndex = Math.min(snap.frameIndex, state.board.frames.length - 1);
  state.selectedId = snap.selectedId;
  state.selectedIds.clear();
  renderFramesRow();
  renderFrameTimeline();
  syncFrameDurationInput();
  updatePropertiesPanel();
  draw();
  scheduleAutosave();
}

function undo() {
  if (!history.past.length) return;
  history.future.push(snapshot());
  applySnapshot(history.past.pop());
}

function redo() {
  if (!history.future.length) return;
  history.past.push(snapshot());
  applySnapshot(history.future.pop());
}

/* ---------- Rendering ---------- */

function draw() {
  renderer.clear();
  renderer.drawGrid();
  const frame = activeFrame();
  syncArrowBindings(frame.shapes); // keep bound arrows attached to their shapes
  for (const s of frame.shapes) renderer.drawShape(s);
  drawRegionOverlay(frame);
  // While dragging an arrow endpoint (or drawing one), show snap anchors.
  if (state.drag && (
      (state.drag.mode === 'resize-arrow' &&
        (state.drag.handle === 'tip' || state.drag.handle === 'tail')) ||
      state.drag.mode === 'draw-arrow')) {
    drawSnapAnchors(frame);
  }
  if (state.selectedId) {
    const sel = frame.shapes.find((s) => s.id === state.selectedId);
    if (sel) renderer.drawSelection(sel);
  }
  // Highlight marquee multi-selection.
  if (state.selectedIds.size) {
    for (const s of frame.shapes) {
      if (state.selectedIds.has(s.id)) drawMultiHighlight(s);
    }
  }
  if (state.drag) drawSnapGuides();
  document.getElementById('zoom-indicator').textContent =
    Math.round(renderer.camera.scale * 100) + '%';
}

// A filled accent outline around a marquee-selected shape.
function drawMultiHighlight(s) {
  const b = shapeBounds(s);
  const p = renderer.worldToScreen(b.x, b.y);
  const w = b.w * renderer.camera.scale;
  const h = b.h * renderer.camera.scale;
  const ctx = renderer.ctx;
  ctx.save();
  ctx.strokeStyle = '#5b8cff';
  ctx.fillStyle = 'rgba(91,140,255,0.15)';
  ctx.lineWidth = 1.5;
  ctx.fillRect(p.x - 2, p.y - 2, w + 4, h + 4);
  ctx.strokeRect(p.x - 2, p.y - 2, w + 4, h + 4);
  ctx.restore();
}

// Draw anchor dots on all box-like shapes (snap targets for arrow ends),
// highlighting the one currently under the pointer.
function drawSnapAnchors(frame) {
  const ctx = renderer.ctx;
  const hover = state.drag && state.drag.snap;
  ctx.save();
  for (const s of frame.shapes) {
    if (!isSnapTarget(s)) continue;
    const anchors = shapeAnchors(s);
    for (const key of Object.keys(anchors)) {
      const p = renderer.worldToScreen(anchors[key].x, anchors[key].y);
      const active = hover && hover.shapeId === s.id && hover.anchor === key;
      ctx.beginPath();
      ctx.arc(p.x, p.y, active ? 7 : 4, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#5b8cff' : 'rgba(91,140,255,0.6)';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function isSnapTarget(s) {
  return s.type === 'note' || s.type === 'rect' || s.type === 'ellipse' || s.type === 'image';
}

// Show the frame's output region as a rectangle on the editor canvas.
// Solid accent for an explicit region, dim dashed for the auto-fit box.
// Explicit regions also get resize handles.
function drawRegionOverlay(frame) {
  if (!getPref('showRegionOverlay')) return;
  const region = frameRegion(frame);
  const p = renderer.worldToScreen(region.x, region.y);
  const w = region.w * renderer.camera.scale;
  const h = region.h * renderer.camera.scale;
  const ctx = renderer.ctx;
  ctx.save();
  if (frame.region) {
    ctx.strokeStyle = '#5b8cff';
    ctx.setLineDash([]);
    ctx.lineWidth = 2;
  } else {
    ctx.strokeStyle = 'rgba(91,140,255,0.5)';
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 1.5;
  }
  ctx.strokeRect(p.x, p.y, w, h);
  ctx.setLineDash([]);
  ctx.fillStyle = frame.region ? '#5b8cff' : 'rgba(91,140,255,0.7)';
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  ctx.fillText(frame.region ? 'output region' : 'auto-fit region', p.x + 4, p.y - 2);
  ctx.restore();

  // Resize handles for an explicit region (editable with the select tool).
  if (frame.region && state.tool === 'select' && !state.settingRegion) {
    const pts = regionHandles(frame.region).map((hp) => ({
      ...renderer.worldToScreen(hp.x, hp.y), kind: hp.kind,
    }));
    renderer.drawHandles(pts, pts.map((hp) => hp.kind));
    // Move knob: a grab handle above the top-center for repositioning the
    // whole region without resizing it.
    const k = regionMoveKnobScreen(frame.region);
    ctx.save();
    ctx.beginPath();
    ctx.arc(k.x, k.y, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#5b8cff';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
    // Four-way arrow glyph.
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(k.x - 4, k.y); ctx.lineTo(k.x + 4, k.y);
    ctx.moveTo(k.x, k.y - 4); ctx.lineTo(k.x, k.y + 4);
    ctx.stroke();
    // Connector line down to the region edge.
    ctx.strokeStyle = 'rgba(91,140,255,0.6)';
    ctx.beginPath();
    ctx.moveTo(k.x, k.y + 8); ctx.lineTo(k.x, p.y);
    ctx.stroke();
    ctx.restore();
  }
}

// Screen position of the region's move knob: top-center, lifted above the box.
function regionMoveKnobScreen(region) {
  const topCenter = renderer.worldToScreen(region.x + region.w / 2, region.y);
  return { x: topCenter.x, y: topCenter.y - 20 };
}

// Centralized selection setter so the properties panel stays in sync.
function selectShape(id) {
  state.selectedId = id;
  state.selectedIds.clear();
  state.clipSelId = null;
  updatePropertiesPanel();
  renderFrameTimeline();
}

// The effective set of selected shape ids: the marquee/ctrl-click multi-set
// plus the single primary selection.
function groupSelectionIds() {
  const ids = new Set(state.selectedIds);
  if (state.selectedId) ids.add(state.selectedId);
  return ids;
}

// Toggle a shape in the multi-selection (ctrl/shift+click). Keeps selectedId
// pointing at a member so the properties panel has a primary target.
function toggleInSelection(id) {
  // Fold any existing single selection into the multi-set first.
  if (state.selectedId && state.selectedId !== id) state.selectedIds.add(state.selectedId);
  if (state.selectedIds.has(id) || state.selectedId === id) {
    state.selectedIds.delete(id);
    if (state.selectedId === id) state.selectedId = null;
  } else {
    state.selectedIds.add(id);
    state.selectedId = id;
  }
  // If exactly one remains, treat it as the single selection.
  if (!state.selectedId && state.selectedIds.size === 1) {
    state.selectedId = [...state.selectedIds][0];
  }
  state.clipSelId = null;
  updatePropertiesPanel();
  renderFrameTimeline();
}

// Start moving every shape in the current group selection together.
function beginGroupMove(world) {
  const ids = groupSelectionIds();
  const orig = new Map();
  for (const s of activeFrame().shapes) {
    if (ids.has(s.id)) orig.set(s.id, { x: s.x, y: s.y, x2: s.x2, y2: s.y2 });
  }
  pushHistory();
  state.drag = { mode: 'move-group', startX: world.x, startY: world.y, orig };
}

/* ---------- Snapping (align + match size) ---------- */
// While moving/resizing with the select tool, snap the dragged shape to
// other shapes' edges/centers (position) and dimensions (size). Gated by the
// 'snapping' preference. Returns adjusted {x,y} (move) and records guide
// lines in state.snapGuides for drawing.

const SNAP_TOL = 6; // screen px

function snapTolWorld() { return SNAP_TOL / renderer.camera.scale; }

// Candidate alignment lines from all other shapes.
function collectSnapLines(excludeIds) {
  const xs = [], ys = [], widths = [], heights = [];
  for (const s of activeFrame().shapes) {
    if (excludeIds.has(s.id)) continue;
    const b = shapeBounds(s);
    xs.push(b.x, b.x + b.w / 2, b.x + b.w);
    ys.push(b.y, b.y + b.h / 2, b.y + b.h);
    widths.push(b.w); heights.push(b.h);
  }
  return { xs, ys, widths, heights };
}

function nearest(value, candidates, tol) {
  let best = null, bestD = tol;
  for (const c of candidates) {
    const d = Math.abs(value - c);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

// Snap a move. b = current bounds of the dragged shape. Returns { dx, dy }
// offsets to apply, and sets guide lines.
function snapMove(b, excludeIds) {
  state.snapGuides = { vx: [], hy: [] };
  if (!getPref('snapping')) return { dx: 0, dy: 0 };
  const tol = snapTolWorld();
  const { xs, ys } = collectSnapLines(excludeIds);
  // Try snapping any of left/center/right to a candidate x line.
  const xTargets = [
    { edge: b.x, off: 0 },
    { edge: b.x + b.w / 2, off: b.w / 2 },
    { edge: b.x + b.w, off: b.w },
  ];
  let dx = 0, snappedX = false;
  for (const t of xTargets) {
    const hit = nearest(t.edge, xs, tol);
    if (hit != null) { dx = hit - t.edge; state.snapGuides.vx.push(hit); snappedX = true; break; }
  }
  const yTargets = [
    { edge: b.y, off: 0 },
    { edge: b.y + b.h / 2, off: b.h / 2 },
    { edge: b.y + b.h, off: b.h },
  ];
  let dy = 0;
  for (const t of yTargets) {
    const hit = nearest(t.edge, ys, tol);
    if (hit != null) { dy = hit - t.edge; state.snapGuides.hy.push(hit); break; }
  }
  void snappedX;
  return { dx, dy };
}

// Draw snap guide lines currently recorded in state.snapGuides.
function drawSnapGuides() {
  const g = state.snapGuides;
  if (!g || (!g.vx.length && !g.hy.length)) return;
  const ctx = renderer.ctx;
  ctx.save();
  ctx.strokeStyle = '#ff4da6';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  for (const wx of g.vx) {
    const x = renderer.worldToScreen(wx, 0).x;
    ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, renderer.viewHeight); ctx.stroke();
  }
  for (const wy of g.hy) {
    const y = renderer.worldToScreen(0, wy).y;
    ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(renderer.viewWidth, y + 0.5); ctx.stroke();
  }
  ctx.restore();
}

/* ---------- Hit testing ---------- */

function hitTest(wx, wy) {
  const shapes = activeFrame().shapes;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (s.type === 'arrow') {
      if (pointNearArrow(s, wx, wy, 8 / renderer.camera.scale)) return s;
      continue;
    }
    const b = shapeBounds(s);
    if (wx >= b.x && wx <= b.x + b.w && wy >= b.y && wy <= b.y + b.h) return s;
  }
  return null;
}

// Distance from a point to the arrow's (possibly curved) path, sampled.
function pointNearArrow(s, wx, wy, tol) {
  const steps = 24;
  let best = Infinity;
  let prev = arrowPointAt(s, 0);
  for (let i = 1; i <= steps; i++) {
    const cur = arrowPointAt(s, i / steps);
    best = Math.min(best, distToSegment(wx, wy, prev.x, prev.y, cur.x, cur.y));
    prev = cur;
  }
  return best <= tol;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

// Resize a box shape by dragging one corner; keeps the opposite corner fixed.
function resizeBoxByCorner(s, kind, wx, wy) {
  const orig = { x: s.x, y: s.y, w: s.w, h: s.h };
  const right = orig.x + orig.w, bottom = orig.y + orig.h;
  let x0 = orig.x, y0 = orig.y, x1 = right, y1 = bottom;
  if (kind === 'nw') { x0 = wx; y0 = wy; }
  else if (kind === 'ne') { x1 = wx; y0 = wy; }
  else if (kind === 'se') { x1 = wx; y1 = wy; }
  else if (kind === 'sw') { x0 = wx; y1 = wy; }
  s.x = Math.min(x0, x1);
  s.y = Math.min(y0, y1);
  s.w = Math.max(10, Math.abs(x1 - x0));
  s.h = Math.max(10, Math.abs(y1 - y0));
}

// If the selected shape has a handle under the pointer, return { kind }.
function handleAt(shape, wx, wy) {
  if (!shape) return null;
  const tol = 8 / renderer.camera.scale;
  const handles = shape.type === 'arrow' ? arrowHandles(shape) : boxHandles(shape);
  for (const h of handles) {
    if (Math.hypot(wx - h.x, wy - h.y) <= tol) return h;
  }
  return null;
}

// If the current frame has an explicit region with a handle under the
// pointer, return its handle kind. Only in select mode, not region-drawing.
function regionHandleAt(wx, wy) {
  const frame = activeFrame();
  if (!frame.region || state.tool !== 'select' || state.settingRegion) return null;
  if (!getPref('showRegionOverlay')) return null;
  // Move knob first (tested in screen space since it's lifted above the box).
  const k = regionMoveKnobScreen(frame.region);
  const s = renderer.worldToScreen(wx, wy);
  if (Math.hypot(s.x - k.x, s.y - k.y) <= 10) return { kind: 'move' };
  const tol = 8 / renderer.camera.scale;
  for (const h of regionHandles(frame.region)) {
    if (Math.hypot(wx - h.x, wy - h.y) <= tol) return h;
  }
  return null;
}

// Find the nearest snap anchor to a world point, within tolerance, excluding
// the given shape id. Returns { shapeId, anchor, x, y } or null.
function findSnapAnchor(wx, wy, excludeId) {
  const tol = 14 / renderer.camera.scale;
  let best = null, bestDist = tol;
  for (const s of activeFrame().shapes) {
    if (s.id === excludeId || !isSnapTarget(s)) continue;
    const anchors = shapeAnchors(s);
    for (const key of Object.keys(anchors)) {
      const a = anchors[key];
      const dist = Math.hypot(wx - a.x, wy - a.y);
      if (dist <= bestDist) { bestDist = dist; best = { shapeId: s.id, anchor: key, x: a.x, y: a.y }; }
    }
  }
  return best;
}

// CSS cursor for a handle kind (box corners get directional resize cursors).
function cursorForHandle(kind) {
  switch (kind) {
    case 'nw': case 'se': return 'nwse-resize';
    case 'ne': case 'sw': return 'nesw-resize';
    case 'n': case 's': return 'ns-resize';
    case 'e': case 'w': return 'ew-resize';
    case 'tip': case 'tail': return 'grab';
    case 'curve': return 'move';
    default: return 'default';
  }
}

// Update the canvas cursor based on what's under the pointer (select tool,
// not mid-drag). Handles take priority, then a movable shape body.
function updateHoverCursor(wx, wy) {
  if (state.settingRegion) { canvas.style.cursor = 'crosshair'; return; }
  if (state.tool === 'marquee') { canvas.style.cursor = 'crosshair'; return; }
  if (state.tool !== 'select') { canvas.style.cursor = 'default'; return; }
  const handle = handleAt(selectedShape(), wx, wy);
  if (handle) { canvas.style.cursor = cursorForHandle(handle.kind); return; }
  const hit = hitTest(wx, wy);
  if (!hit) {
    const regionH = regionHandleAt(wx, wy);
    if (regionH) {
      canvas.style.cursor = regionH.kind === 'move' ? 'grab' : cursorForHandle(regionH.kind);
      return;
    }
  }
  canvas.style.cursor = hit ? 'move' : 'default';
}

// Snap a box resize: align the moving corner's edges to other shapes'
// edges/centers, and snap width/height to match other shapes' sizes. The
// opposite corner stays fixed (same convention as resizeBoxByCorner).
function snapResize(shape, kind) {
  state.snapGuides = { vx: [], hy: [] };
  if (!getPref('snapping')) return;
  const tol = snapTolWorld();
  const ex = new Set([shape.id]);
  const { xs, ys, widths, heights } = collectSnapLines(ex);
  const movingRight = kind.includes('e');
  const movingLeft = kind.includes('w');
  const movingBottom = kind.includes('s');
  const movingTop = kind.includes('n');
  const left = shape.x, right = shape.x + shape.w;
  const top = shape.y, bottom = shape.y + shape.h;

  // Position alignment of the moving vertical edge.
  if (movingRight) {
    const hit = nearest(right, xs, tol);
    if (hit != null) { shape.w = Math.max(10, hit - left); state.snapGuides.vx.push(hit); }
  } else if (movingLeft) {
    const hit = nearest(left, xs, tol);
    if (hit != null) { shape.w = Math.max(10, right - hit); shape.x = right - shape.w; state.snapGuides.vx.push(hit); }
  }
  if (movingBottom) {
    const hit = nearest(bottom, ys, tol);
    if (hit != null) { shape.h = Math.max(10, hit - top); state.snapGuides.hy.push(hit); }
  } else if (movingTop) {
    const hit = nearest(top, ys, tol);
    if (hit != null) { shape.h = Math.max(10, bottom - hit); shape.y = bottom - shape.h; state.snapGuides.hy.push(hit); }
  }

  // Size matching: if no position snap took the width/height, try matching an
  // existing shape's dimension.
  if (!state.snapGuides.vx.length) {
    const hit = nearest(shape.w, widths, tol);
    if (hit != null) {
      if (movingLeft) shape.x = right - hit;
      shape.w = hit;
    }
  }
  if (!state.snapGuides.hy.length) {
    const hit = nearest(shape.h, heights, tol);
    if (hit != null) {
      if (movingTop) shape.y = bottom - hit;
      shape.h = hit;
    }
  }
}

/* ---------- Tools ---------- */

function setTool(tool) {
  if (tool === 'delete') { deleteSelection(); return; }
  state.tool = tool;
  // A multi-selection is meaningful for both the marquee and select tools
  // (select lets you grab and move the group). Clear it only when switching
  // to a creation/drawing tool, where it has no meaning.
  if (tool !== 'marquee' && tool !== 'select' && state.selectedIds.size) {
    state.selectedIds.clear();
    draw();
  }
  document.querySelectorAll('.tool').forEach((el) => {
    el.classList.toggle('active', el.dataset.tool === tool);
  });
}

function deleteSelection() {
  const ids = new Set(state.selectedIds);
  if (state.selectedId) ids.add(state.selectedId);
  if (!ids.size) return;
  pushHistory();
  const frame = activeFrame();
  frame.shapes = frame.shapes.filter((s) => !ids.has(s.id));
  state.selectedId = null;
  state.selectedIds.clear();
  updatePropertiesPanel();
  draw();
  renderFrameTimeline();
}

// True if two world-space rectangles overlap.
function rectsIntersect(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

// Draw the marquee rectangle on the overlay while dragging.
function drawMarquee(rect) {
  const p = renderer.worldToScreen(rect.x, rect.y);
  const w = rect.w * renderer.camera.scale;
  const h = rect.h * renderer.camera.scale;
  const ctx = renderer.ctx;
  ctx.save();
  ctx.fillStyle = 'rgba(91,140,255,0.12)';
  ctx.strokeStyle = '#5b8cff';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.fillRect(p.x, p.y, w, h);
  ctx.strokeRect(p.x, p.y, w, h);
  ctx.restore();
}

/* ---------- Pointer input ---------- */

function getPos(e) {
  const rect = canvas.getBoundingClientRect();
  return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
}

canvas.addEventListener('pointerdown', (e) => {
  if (state.playing) return;
  canvas.setPointerCapture(e.pointerId);
  const { sx, sy } = getPos(e);
  const world = renderer.screenToWorld(sx, sy);

  // Middle mouse or space-less pan: right button / middle button pans.
  if (e.button === 1 || e.button === 2) {
    state.drag = { mode: 'pan', lastX: sx, lastY: sy };
    return;
  }

  // Region-draw mode: drag a rectangle to set this frame's output region.
  if (state.settingRegion) {
    state.drag = { mode: 'draw-region', startX: world.x, startY: world.y };
    return;
  }

  // Marquee (region select): drag a box to select all shapes inside it.
  // Exception: pressing on a shape that's already part of the current
  // selection starts a group move, so you can select-then-drag without a
  // tool switch. Ctrl/Shift+click toggles a shape in/out of the selection.
  if (state.tool === 'marquee') {
    const hit = hitTest(world.x, world.y);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;

    if (additive && hit) {
      toggleInSelection(hit.id);
      if (groupSelectionIds().size) {
        beginGroupMove(world);
        canvas.style.cursor = 'move';
      }
      draw();
      return;
    }

    if (hit && groupSelectionIds().has(hit.id)) {
      // Grab the existing selection and move it as a group.
      if (!state.selectedId) state.selectedId = hit.id;
      updatePropertiesPanel();
      beginGroupMove(world);
      canvas.style.cursor = 'move';
      draw();
      return;
    }

    // Otherwise start a fresh marquee selection.
    state.selectedId = null;
    state.selectedIds.clear();
    updatePropertiesPanel();
    state.drag = { mode: 'marquee', startX: world.x, startY: world.y,
      rect: { x: world.x, y: world.y, w: 0, h: 0 } };
    draw();
    return;
  }

  if (state.tool === 'select') {
    // If a shape is already selected, a handle under the pointer starts a
    // resize/curve drag before anything else.
    const current = selectedShape();
    const handle = handleAt(current, world.x, world.y);
    if (handle) {
      state.drag = {
        mode: current.type === 'arrow' ? 'resize-arrow' : 'resize-box',
        handle: handle.kind,
        startX: world.x, startY: world.y,
        orig: { ...current },
      };
      pushHistory();
      canvas.style.cursor = handle.kind === 'tip' || handle.kind === 'tail'
        ? 'grabbing' : cursorForHandle(handle.kind);
      return;
    }

    const hit = hitTest(world.x, world.y);
    // A region handle only matters when not grabbing a shape (handled above)
    // and not clicking on a shape body.
    const regionH = !hit ? regionHandleAt(world.x, world.y) : null;
    if (regionH) {
      pushHistory();
      state.drag = {
        mode: regionH.kind === 'move' ? 'move-region' : 'resize-region',
        handle: regionH.kind,
        startX: world.x, startY: world.y,
        orig: { ...activeFrame().region },
      };
      canvas.style.cursor = regionH.kind === 'move' ? 'grabbing' : cursorForHandle(regionH.kind);
      return;
    }

    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (additive && hit) {
      // Ctrl/Shift+click toggles the shape in the multi-selection.
      toggleInSelection(hit.id);
      // Start a group move from this shape if anything remains selected.
      if (groupSelectionIds().size) {
        beginGroupMove(world);
        canvas.style.cursor = 'move';
      }
      draw();
      return;
    }

    // Plain click on a shape already in a multi-selection -> group move.
    const groupIds = groupSelectionIds();
    if (hit && groupIds.has(hit.id) && groupIds.size > 1) {
      state.selectedId = hit.id;
      updatePropertiesPanel();
      beginGroupMove(world);
      canvas.style.cursor = 'move';
      draw();
      return;
    }

    selectShape(hit ? hit.id : null);
    if (hit) {
      state.drag = { mode: 'move', startX: world.x, startY: world.y,
        orig: { ...hit } };
      pushHistory();
      canvas.style.cursor = 'move';
    } else {
      // empty-space drag pans the canvas
      state.drag = { mode: 'pan', lastX: sx, lastY: sy };
    }
    draw();
    return;
  }

  // Creation tools
  if (state.tool === 'arrow') {
    pushHistory();
    const s = createShape('arrow', { x: world.x, y: world.y, x2: world.x, y2: world.y });
    activeFrame().shapes.push(s);
    selectShape(s.id);
    state.drag = { mode: 'draw-arrow', shape: s };
    return;
  }

  const defaults = {
    note: { w: 160, h: 120, text: 'Note' },
    rect: { w: 160, h: 90 },
    ellipse: { w: 120, h: 120 },
    text: { w: 160, h: 40, text: 'Text' },
  }[state.tool];
  if (defaults) {
    pushHistory();
    const s = createShape(state.tool, { x: world.x, y: world.y, ...defaults });
    activeFrame().shapes.push(s);
    selectShape(s.id);
    state.drag = { mode: 'draw-box', shape: s, startX: world.x, startY: world.y };
  }
});

canvas.addEventListener('pointermove', (e) => {
  const { sx, sy } = getPos(e);
  const world = renderer.screenToWorld(sx, sy);
  if (!state.drag) { updateHoverCursor(world.x, world.y); return; }
  const d = state.drag;

  if (d.mode === 'pan') {
    renderer.panBy(sx - d.lastX, sy - d.lastY);
    d.lastX = sx; d.lastY = sy;
    draw();
  } else if (d.mode === 'move') {
    const shape = activeFrame().shapes.find((s) => s.id === state.selectedId);
    const dx = world.x - d.startX;
    const dy = world.y - d.startY;
    shape.x = d.orig.x + dx;
    shape.y = d.orig.y + dy;
    if (shape.type === 'arrow') {
      shape.x2 = d.orig.x2 + dx;
      shape.y2 = d.orig.y2 + dy;
    }
    // Align-snap against other shapes.
    const snap = snapMove(shapeBounds(shape), new Set([shape.id]));
    if (snap.dx || snap.dy) {
      shape.x += snap.dx; shape.y += snap.dy;
      if (shape.type === 'arrow') { shape.x2 += snap.dx; shape.y2 += snap.dy; }
    }
    draw();
  } else if (d.mode === 'move-group') {
    // Move every selected shape by the same delta (no per-shape snapping).
    const dx = world.x - d.startX;
    const dy = world.y - d.startY;
    for (const s of activeFrame().shapes) {
      const o = d.orig.get(s.id);
      if (!o) continue;
      s.x = o.x + dx; s.y = o.y + dy;
      if (s.type === 'arrow') { s.x2 = o.x2 + dx; s.y2 = o.y2 + dy; }
    }
    state.snapGuides = null;
    draw();
  } else if (d.mode === 'draw-box') {
    const s = d.shape;
    s.x = Math.min(d.startX, world.x);
    s.y = Math.min(d.startY, world.y);
    s.w = Math.max(10, Math.abs(world.x - d.startX));
    s.h = Math.max(10, Math.abs(world.y - d.startY));
    draw();
  } else if (d.mode === 'draw-arrow') {
    const snap = findSnapAnchor(world.x, world.y, d.shape.id);
    d.snap = snap;
    d.shape.x2 = snap ? snap.x : world.x;
    d.shape.y2 = snap ? snap.y : world.y;
    draw();
  } else if (d.mode === 'resize-arrow') {
    const shape = selectedShape();
    if (d.handle === 'tail' || d.handle === 'tip') {
      const snap = findSnapAnchor(world.x, world.y, shape.id);
      d.snap = snap;
      const px = snap ? snap.x : world.x;
      const py = snap ? snap.y : world.y;
      if (d.handle === 'tail') { shape.x = px; shape.y = py; }
      else { shape.x2 = px; shape.y2 = py; }
    } else if (d.handle === 'curve') {
      // Set curvature from the dragged midpoint: signed perpendicular distance
      // from the chord. Positive on one side, negative on the other.
      const mx = (shape.x + shape.x2) / 2, my = (shape.y + shape.y2) / 2;
      const dx = shape.x2 - shape.x, dy = shape.y2 - shape.y;
      const len = Math.hypot(dx, dy) || 1;
      const px = -dy / len, py = dx / len;          // perpendicular unit
      // The control point is offset 2x so the curve midpoint reaches the drag.
      shape.curve = ((world.x - mx) * px + (world.y - my) * py) * 2;
    }
    draw();
  } else if (d.mode === 'resize-box') {
    const shape = selectedShape();
    resizeBoxByCorner(shape, d.handle, world.x, world.y);
    snapResize(shape, d.handle);
    draw();
  } else if (d.mode === 'resize-region') {
    activeFrame().region = resizeRegionByHandle(d.orig, d.handle, world.x, world.y);
    draw();
  } else if (d.mode === 'move-region') {
    const dx = world.x - d.startX;
    const dy = world.y - d.startY;
    activeFrame().region = { ...d.orig, x: d.orig.x + dx, y: d.orig.y + dy };
    draw();
  } else if (d.mode === 'draw-region') {
    d.region = {
      x: Math.min(d.startX, world.x),
      y: Math.min(d.startY, world.y),
      w: Math.abs(world.x - d.startX),
      h: Math.abs(world.y - d.startY),
    };
    draw();
    drawPendingRegion(d.region);
  } else if (d.mode === 'marquee') {
    d.rect = {
      x: Math.min(d.startX, world.x),
      y: Math.min(d.startY, world.y),
      w: Math.abs(world.x - d.startX),
      h: Math.abs(world.y - d.startY),
    };
    // Select every shape whose bounds intersect the marquee.
    state.selectedIds.clear();
    for (const s of activeFrame().shapes) {
      if (rectsIntersect(d.rect, shapeBounds(s))) state.selectedIds.add(s.id);
    }
    draw();
    drawMarquee(d.rect);
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (!state.drag) return;
  const d = state.drag;

  // Finish a marquee selection: keep the selected set, stay on the tool.
  if (d.mode === 'marquee') {
    state.drag = null;
    draw();
    flash(state.selectedIds.size
      ? `${state.selectedIds.size} selected — press Delete to remove`
      : '');
    return;
  }

  // Finish resizing an explicit region.
  if (d.mode === 'resize-region' || d.mode === 'move-region') {
    state.drag = null;
    state.snapGuides = null;
    updateRegionStatus();
    draw();
    return;
  }

  // Finish setting an output region.
  if (d.mode === 'draw-region') {
    if (d.region && d.region.w > 5 && d.region.h > 5) {
      pushHistory();
      activeFrame().region = d.region;
      exitRegionMode();
      updateRegionStatus();
    }
    state.drag = null;
    draw();
    return;
  }

  // Finish an arrow endpoint drag: bind to a snapped anchor, or free it.
  if (d.mode === 'resize-arrow' && (d.handle === 'tip' || d.handle === 'tail')) {
    const shape = selectedShape();
    if (shape) {
      const bind = d.snap ? { shapeId: d.snap.shapeId, anchor: d.snap.anchor } : null;
      if (d.handle === 'tip') shape.endBind = bind;
      else shape.startBind = bind;
    }
    state.drag = null;
    draw();
    renderFrameTimeline();
    return;
  }

  // Finish drawing a new arrow: if its tip landed on an anchor, bind it.
  if (d.mode === 'draw-arrow') {
    const snap = findSnapAnchor(d.shape.x2, d.shape.y2, d.shape.id);
    if (snap) {
      d.shape.endBind = { shapeId: snap.shapeId, anchor: snap.anchor };
      d.shape.x2 = snap.x; d.shape.y2 = snap.y;
    }
  }

  // Clicking a box tool without dragging keeps default size.
  if (d.mode === 'draw-box' && d.shape.w <= 10 && d.shape.h <= 10) {
    d.shape.w = d.shape.type === 'ellipse' ? 120 : 160;
    d.shape.h = d.shape.type === 'ellipse' ? 120 : 90;
  }
  const wasCreate = d.mode && d.mode.startsWith('draw');
  state.drag = null;
  state.snapGuides = null;
  if (wasCreate) setTool('select');
  // Restore a hover-appropriate cursor after the drag.
  const pos = getPos(e);
  const up = renderer.screenToWorld(pos.sx, pos.sy);
  updateHoverCursor(up.x, up.y);
  draw();
  renderFrameTimeline();
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// Double-click to edit text on a shape.
canvas.addEventListener('dblclick', (e) => {
  const { sx, sy } = getPos(e);
  const world = renderer.screenToWorld(sx, sy);
  const hit = hitTest(world.x, world.y);
  if (hit && hit.type !== 'arrow' && hit.type !== 'image') openTextEditor(hit);
});

// Zoom with wheel.
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const { sx, sy } = getPos(e);
  const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
  renderer.zoomAt(sx, sy, factor);
  draw();
}, { passive: false });

/* ---------- Inline text editor ---------- */

function openTextEditor(shape) {
  // Markdown shapes edit their raw source (directives like # and - stay
  // visible and editable); the canvas renders the formatted result after the
  // edit. Plain shapes edit as-is. Both use the same robust textarea editor.
  openPlainEditor(shape);
}

// Shared geometry: position an editor element exactly over the shape box.
function placeEditorEl(el, shape) {
  const b = shapeBounds(shape);
  const p = renderer.worldToScreen(b.x, b.y);
  const scale = renderer.camera.scale;
  el.style.left = p.x + 'px';
  el.style.top = p.y + 'px';
  el.style.width = b.w * scale + 'px';
  el.style.height = b.h * scale + 'px';
  el.style.padding = (8 * scale) + 'px';
  el.style.fontSize = (14 * scale) + 'px';
  el.style.lineHeight = (18 * scale) + 'px';
}

function openPlainEditor(shape) {
  const ta = document.createElement('textarea');
  ta.className = 'text-editor' + (shape.textMode === 'markdown' ? ' md-source' : '');
  if (shape.textMode === 'markdown') ta.placeholder = '# Heading\n- bullet\n**bold** *italic* `code`';
  ta.value = shape.text || '';
  placeEditorEl(ta, shape);
  overlay.appendChild(ta);
  ta.focus();
  ta.select();
  const commit = () => {
    if (ta.value !== (shape.text || '')) { pushHistory(); shape.text = ta.value; }
    ta.remove();
    draw();
    renderFrameTimeline();
  };
  ta.addEventListener('blur', commit);
  ta.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ta.value = shape.text || ''; ta.blur(); }
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) ta.blur();
  });
}

/* ---------- Keyboard shortcuts ---------- */

window.addEventListener('keydown', (e) => {
  if (document.querySelector('.text-editor')) return;
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

  // Undo / redo. Ctrl+Z, Ctrl+Y, and Ctrl+Shift+Z (common redo alias).
  if (e.ctrlKey || e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); return; }
    if (k === 'c') { copySelectedShapes(); return; }
    if (k === 'x') { copySelectedShapes(); deleteSelection(); return; }
    if (k === 'v') {
      // Internal shape clipboard takes priority; the native 'paste' handler
      // (images/text) only runs when we have no copied shapes.
      if (shapeClipboard.length) { e.preventDefault(); pasteShapes(); }
      return;
    }
    if (k === 'd') { e.preventDefault(); duplicateSelectedShapes(); return; }
  }

  if (e.key === 'Escape' && state.settingRegion) { exitRegionMode(); draw(); return; }
  const map = { v: 'select', m: 'marquee', n: 'note', r: 'rect', o: 'ellipse', t: 'text', a: 'arrow' };
  if (map[e.key.toLowerCase()]) setTool(map[e.key.toLowerCase()]);
  if (e.key === 'Delete' || e.key === 'Backspace') deleteSelection();
});

/* ---------- Copy / paste shapes (within + across frames) ---------- */
// An in-app clipboard of shape snapshots. Copying records the selected
// shapes; pasting clones them into the CURRENT frame (so it works across
// frames). Pasted shapes are offset slightly and become the new selection.

let shapeClipboard = [];

function copySelectedShapes() {
  const ids = groupSelectionIds();
  if (!ids.size) return;
  const byId = new Map(activeFrame().shapes.map((s) => [s.id, s]));
  shapeClipboard = [...ids].map((id) => byId.get(id)).filter(Boolean)
    .map((s) => structuredClone(s));
  flash(`Copied ${shapeClipboard.length}`);
}

// Clone shapes into the current frame. `source` defaults to the clipboard.
// Fresh ids; arrow bindings are kept only if both endpoints are in the set.
function cloneShapesInto(frame, source, dx = 24, dy = 24) {
  if (!source.length) return [];
  const idMap = new Map();
  const clones = source.map((orig) => {
    const c = structuredClone(orig);
    c.id = uid();
    idMap.set(orig.id, c.id);
    c.x += dx; c.y += dy;
    if (c.type === 'arrow') { c.x2 += dx; c.y2 += dy; }
    return c;
  });
  // Remap arrow bindings within the pasted set; drop bindings to outside shapes.
  for (const c of clones) {
    if (c.type !== 'arrow') continue;
    for (const end of ['startBind', 'endBind']) {
      if (c[end] && idMap.has(c[end].shapeId)) c[end] = { ...c[end], shapeId: idMap.get(c[end].shapeId) };
      else if (c[end]) c[end] = null;
    }
  }
  frame.shapes.push(...clones);
  return clones;
}

function pasteShapes() {
  if (!shapeClipboard.length) return;
  pushHistory();
  const clones = cloneShapesInto(activeFrame(), shapeClipboard);
  selectClones(clones);
  flash(`Pasted ${clones.length}`);
  draw();
  renderFrameTimeline();
}

function duplicateSelectedShapes() {
  const ids = groupSelectionIds();
  if (!ids.size) return;
  const byId = new Map(activeFrame().shapes.map((s) => [s.id, s]));
  const source = [...ids].map((id) => byId.get(id)).filter(Boolean);
  pushHistory();
  const clones = cloneShapesInto(activeFrame(), source);
  selectClones(clones);
  draw();
  renderFrameTimeline();
}

// Make the given clones the current selection.
function selectClones(clones) {
  state.selectedIds.clear();
  state.selectedId = null;
  if (clones.length === 1) {
    state.selectedId = clones[0].id;
  } else {
    for (const c of clones) state.selectedIds.add(c.id);
  }
  state.clipSelId = null;
  updatePropertiesPanel();
}

/* ---------- Paste from clipboard ---------- */
// Ctrl+V pastes clipboard content onto the board at the view center:
//   - an image  -> an image shape (sized to the image, fit to the view)
//   - plain text -> a note shape containing the text
// Treated like normal shapes (movable, resizable, snap targets).

window.addEventListener('paste', (e) => {
  if (document.querySelector('.text-editor')) return;
  // Don't hijack paste while typing into a form field.
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  // In-app shape clipboard takes priority (handled by the Ctrl+V keydown).
  if (shapeClipboard.length) return;
  const data = e.clipboardData;
  if (!data) return;

  // Prefer an image if the clipboard has one.
  for (const item of data.items || []) {
    if (item.type && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) { e.preventDefault(); addImageFromFile(file); return; }
    }
  }

  // Otherwise fall back to plain text.
  const text = data.getData('text/plain');
  if (text && text.trim()) { e.preventDefault(); addTextShape(text); }
});

// Create a note shape with the given text, centered in the current view and
// sized roughly to the content.
function addTextShape(text) {
  const clean = text.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const lines = clean.split('\n');
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  // Rough autosize: ~7px per char at 14px font, clamped; height from lines.
  const w = Math.max(160, Math.min(420, longest * 7 + 24));
  const approxLines = lines.reduce((n, l) => n + Math.max(1, Math.ceil((l.length * 7) / (w - 16))), 0);
  const h = Math.max(60, Math.min(360, approxLines * 20 + 20));
  const center = renderer.screenToWorld(renderer.viewWidth / 2, renderer.viewHeight / 2);
  pushHistory();
  const s = createShape('note', {
    x: center.x - w / 2, y: center.y - h / 2, w, h, text: clean,
  });
  activeFrame().shapes.push(s);
  selectShape(s.id);
  draw();
  renderFrameTimeline();
}

function addImageFromFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const src = reader.result;
    const probe = new Image();
    probe.onload = () => {
      // Fit large images into the current view while keeping aspect ratio.
      let w = probe.naturalWidth, h = probe.naturalHeight;
      const maxW = renderer.viewWidth * 0.6 / renderer.camera.scale;
      const maxH = renderer.viewHeight * 0.6 / renderer.camera.scale;
      const fit = Math.min(1, maxW / w, maxH / h);
      w *= fit; h *= fit;
      // Center in the current viewport (world coords).
      const center = renderer.screenToWorld(renderer.viewWidth / 2, renderer.viewHeight / 2);
      pushHistory();
      const s = createShape('image', {
        src, x: center.x - w / 2, y: center.y - h / 2, w, h,
      });
      activeFrame().shapes.push(s);
      selectShape(s.id);
      draw();
      renderFrameTimeline();
    };
    probe.src = src;
  };
  reader.readAsDataURL(file);
}

/* ---------- Frames / timeline ---------- */

// Frames row: each frame is a block sized by its duration, in sequence.
// Click to select; double-click name to rename; × to delete; drag right edge
// to resize the frame's duration.
// Frames row: each frame is a block whose pixel width is proportional to its
// own duration (fixed scale), so the row SCROLLS horizontally rather than
// squeezing every frame into the bar width. This keeps short frames grabbable
// and makes dragging a frame's length direct.
const FRAME_PX_PER_MS = 0.12;      // 900ms -> ~108px
const FRAME_MIN_PX = 48;           // never shrink a block below this
function frameBlockWidth(dur) {
  return Math.max(FRAME_MIN_PX, Math.round((dur || DEFAULT_FRAME_MS) * FRAME_PX_PER_MS));
}

function renderFramesRow() {
  const row = document.getElementById('frames-row');
  row.innerHTML = '';
  const frames = state.board.frames;
  frames.forEach((frame, i) => {
    const dur = frame.duration || DEFAULT_FRAME_MS;
    const block = document.createElement('div');
    block.className = 'frame-block' + (i === state.frameIndex ? ' active' : '');
    block.style.width = frameBlockWidth(dur) + 'px';
    block.dataset.index = i;
    block.addEventListener('click', () => gotoFrame(i));

    // Grip on the left edge: drag to reorder this frame within the sequence.
    const grip = document.createElement('div');
    grip.className = 'fb-grip';
    grip.title = 'Drag to reorder this frame';
    grip.addEventListener('pointerdown', (ev) => startFrameReorder(ev, i, block));
    block.appendChild(grip);

    const label = document.createElement('span');
    label.className = 'fb-label';
    label.textContent = frame.name + ' · ' + dur + 'ms';
    label.title = 'Double-click to rename';
    // Distinguish single-click (select frame) from double-click (rename) so
    // selecting a non-active frame doesn't rebuild the row before dblclick.
    let clickTimer = null;
    label.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (clickTimer) return;
      clickTimer = setTimeout(() => { clickTimer = null; gotoFrame(i); }, 220);
    });
    label.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
      startFrameRename(frame, label);
    });
    block.appendChild(label);

    const del = document.createElement('button');
    del.className = 'fb-del';
    del.textContent = '×';
    del.title = 'Delete frame';
    del.addEventListener('click', (ev) => { ev.stopPropagation(); deleteFrame(i); });
    block.appendChild(del);

    const handle = document.createElement('div');
    handle.className = 'fb-handle';
    handle.title = 'Drag to change this frame\u2019s length';
    handle.addEventListener('pointerdown', (ev) => startFrameResize(ev, i, block, label));
    block.appendChild(handle);

    row.appendChild(block);
  });
}

function gotoFrame(i) {
  if (i === state.frameIndex) return; // already here; avoid rebuilding the row
  state.frameIndex = i;
  selectShape(null);
  state.clipSelId = null;
  renderFramesRow();
  renderFrameTimeline();
  syncFrameDurationInput();
  draw();
}

// Drag a frame block's right edge to change its duration. Resizes the live
// block in place (no row rebuild mid-drag, which would destroy the handle and
// drop the pointer) and commits on release.
function startFrameResize(ev, index, block, label) {
  ev.preventDefault();
  ev.stopPropagation();
  const handle = ev.currentTarget;
  handle.setPointerCapture(ev.pointerId);
  const frames = state.board.frames;
  const frame = frames[index];
  pushHistory();
  const startX = ev.clientX;
  const startDur = frame.duration || DEFAULT_FRAME_MS;
  const msPerPx = 1 / FRAME_PX_PER_MS;

  const move = (e) => {
    const dMs = (e.clientX - startX) * msPerPx;
    const v = Math.max(50, Math.round((startDur + dMs) / 50) * 50);
    frame.duration = v;
    // Update only the dragged block + label; don't rebuild the row.
    block.style.width = frameBlockWidth(v) + 'px';
    if (label) label.textContent = frame.name + ' · ' + v + 'ms';
    if (index === state.frameIndex) { syncFrameDurationInput(); renderFrameTimeline(); }
  };
  const up = () => {
    handle.releasePointerCapture?.(ev.pointerId);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    renderFramesRow(); // final layout pass
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

// Move a frame from one index to another, keeping the currently-selected
// frame selected (its index follows the move). Pushes history and rebuilds.
function moveFrame(from, to) {
  const frames = state.board.frames;
  to = Math.max(0, Math.min(frames.length - 1, to));
  if (from === to) return;
  pushHistory();
  const sel = frames[state.frameIndex];       // track selection by identity
  const [moved] = frames.splice(from, 1);
  frames.splice(to, 0, moved);
  state.frameIndex = frames.indexOf(sel);
  renderFramesRow();
  renderFrameTimeline();
  syncFrameDurationInput();
  draw();
}

// Drag a frame block by its left grip to reorder it within the sequence.
// A drop indicator shows where the frame will land; the order commits on
// release. The row is not rebuilt mid-drag (which would drop the pointer).
function startFrameReorder(ev, index, block) {
  ev.preventDefault();
  ev.stopPropagation();
  if (state.playing) return;
  const grip = ev.currentTarget;
  grip.setPointerCapture(ev.pointerId);
  const row = document.getElementById('frames-row');
  const blocks = Array.from(row.children);

  // Marker drawn between blocks to show the insertion point.
  const marker = document.createElement('div');
  marker.className = 'fb-drop-marker';
  row.appendChild(marker);

  block.classList.add('dragging');

  // Insertion index given the pointer's x position (in row content coords).
  const targetIndexAt = (clientX) => {
    const x = clientX - row.getBoundingClientRect().left + row.scrollLeft;
    let acc = 0;
    for (let i = 0; i < blocks.length; i++) {
      const w = blocks[i].offsetWidth;
      if (x < acc + w / 2) return i;
      acc += w;
    }
    return blocks.length;
  };

  // Place the marker at the left edge of block `i` (or after the last block).
  const placeMarker = (i) => {
    let left;
    if (i >= blocks.length) left = blocks[blocks.length - 1].offsetLeft + blocks[blocks.length - 1].offsetWidth;
    else left = blocks[i].offsetLeft;
    marker.style.left = left + 'px';
  };

  let target = index;
  placeMarker(index);

  const move = (e) => {
    target = targetIndexAt(e.clientX);
    placeMarker(target);
  };
  const up = (e) => {
    grip.releasePointerCapture?.(ev.pointerId);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    marker.remove();
    block.classList.remove('dragging');
    // Convert the "insert before index" target into a final array position.
    let to = targetIndexAt(e.clientX);
    if (to > index) to -= 1;   // account for removing the dragged item first
    moveFrame(index, to);      // rebuilds the row
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

// Delete a frame with confirmation. Refuses to remove the last frame.
function deleteFrame(index) {
  const frames = state.board.frames;
  if (frames.length <= 1) {
    alert('A board needs at least one frame.');
    return;
  }
  const name = frames[index].name;
  if (!confirm(`Delete "${name}"? Undo with Ctrl+Z.`)) return;
  pushHistory();
  frames.splice(index, 1);
  state.frameIndex = Math.min(state.frameIndex, frames.length - 1);
  selectShape(null);
  state.clipSelId = null;
  renderFramesRow();
  renderFrameTimeline();
  syncFrameDurationInput();
  draw();
}

// Inline rename of a frame via a temporary input over its label.
function startFrameRename(frame, label) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'frame-rename';
  input.value = frame.name;
  label.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const commit = (save) => {
    if (done) return;
    done = true;
    if (save) {
      const v = input.value.trim();
      if (v && v !== frame.name) { pushHistory(); frame.name = v; }
    }
    renderFramesRow();
  };
  input.addEventListener('blur', () => commit(true));
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); commit(true); }
    if (ev.key === 'Escape') { ev.preventDefault(); commit(false); }
  });
}

// Render a frame scaled to fit a thumbnail canvas.
function drawThumbInto(c, frame) {
  const ctx = c.getContext('2d');
  ctx.fillStyle = renderer.theme().bg;
  ctx.fillRect(0, 0, c.width, c.height);
  if (!frame.shapes.length) return;
  // compute bounds
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of frame.shapes) {
    const b = shapeBounds(s);
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
  }
  const pad = 20;
  const bw = (maxX - minX) || 1, bh = (maxY - minY) || 1;
  const scale = Math.min((c.width - pad) / bw, (c.height - pad) / bh, 1);
  ctx.save();
  ctx.translate((c.width - bw * scale) / 2, (c.height - bh * scale) / 2);
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);
  for (const s of frame.shapes) {
    ctx.fillStyle = s.fill === 'transparent' ? 'rgba(0,0,0,0)' : s.fill;
    ctx.strokeStyle = s.stroke;
    ctx.lineWidth = 2;
    if (s.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 0, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    } else if (s.type === 'arrow') {
      ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x2, s.y2); ctx.stroke();
    } else if (s.type !== 'text') {
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.strokeRect(s.x, s.y, s.w, s.h);
    }
  }
  ctx.restore();
}

// Add a new frame. mode 'duplicate' deep-copies the current frame's shapes
// and clips; mode 'empty' starts blank. The + Frame button uses the
// user's default; the dropdown lets them pick explicitly.
function addFrame(mode) {
  pushHistory();
  const current = activeFrame();
  const frame = createFrame('Frame ' + (state.board.frames.length + 1));
  if (mode === 'duplicate') {
    frame.shapes = current.shapes.map((s) => structuredClone(s));
    frame.clips = (current.clips || []).map((c) => ({ ...structuredClone(c), id: uid() }));
    frame.region = current.region ? { ...current.region } : null;
    frame.margin = current.margin;
  }
  frame.duration = current.duration || DEFAULT_FRAME_MS;
  state.board.frames.push(frame);
  state.frameIndex = state.board.frames.length - 1;
  selectShape(null);
  state.clipSelId = null;
  renderFramesRow();
  renderFrameTimeline();
  syncFrameDurationInput();
  draw();
}

document.getElementById('btn-add-frame').addEventListener('click', () => {
  addFrame(getPref('newFrameMode'));
});

// Dropdown: explicit new-frame options.
const addFrameMenu = document.getElementById('add-frame-dropdown');
document.getElementById('btn-add-frame-menu').addEventListener('click', (e) => {
  e.stopPropagation();
  toggleMenu(addFrameMenu);
});
addFrameMenu.querySelectorAll('[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => { closeAllMenus(); addFrame(btn.dataset.mode); });
});

/* ---------- Per-frame duration ---------- */

const frameDurationInput = document.getElementById('frame-duration');

function syncFrameDurationInput() {
  frameDurationInput.value = Math.round(activeFrame().duration || DEFAULT_FRAME_MS);
  syncRegionControls();
}

frameDurationInput.addEventListener('change', () => {
  const v = Math.max(50, Number(frameDurationInput.value) || DEFAULT_FRAME_MS);
  if (v !== activeFrame().duration) pushHistory();
  activeFrame().duration = v;
  frameDurationInput.value = v;
  renderFramesRow();
  renderFrameTimeline();
});

// Simplify: trim slack by shrinking each frame's duration to the end of its
// last clip (keeping a small minimum). Frames with no clips keep a default.
document.getElementById('btn-simplify').addEventListener('click', () => {
  const frames = state.board.frames;
  const targetFor = (f) => {
    const clips = f.clips || [];
    const contentEnd = clips.length ? Math.max(...clips.map((c) => c.end)) : 0;
    return Math.max(50, contentEnd || DEFAULT_FRAME_MS);
  };
  if (!frames.some((f) => targetFor(f) !== f.duration)) { flash('Already tight'); return; }
  pushHistory();
  for (const f of frames) f.duration = targetFor(f);
  renderFramesRow();
  renderFrameTimeline();
  syncFrameDurationInput();
  flash('Timeline simplified');
});

/* ---------- Per-frame output region ---------- */

const frameMarginInput = document.getElementById('frame-margin');
const btnSetRegion = document.getElementById('btn-set-region');
const btnClearRegion = document.getElementById('btn-clear-region');
const regionStatus = document.getElementById('region-status');

function syncRegionControls() {
  const frame = activeFrame();
  frameMarginInput.value = Math.round(frame.margin ?? 60);
  frameMarginInput.disabled = !!frame.region; // margin only applies to auto-fit
  updateRegionStatus();
}

function updateRegionStatus() {
  const frame = activeFrame();
  regionStatus.textContent = frame.region ? 'custom region' : 'auto-fit';
  btnClearRegion.disabled = !frame.region;
}

frameMarginInput.addEventListener('change', () => {
  const v = Math.max(0, Number(frameMarginInput.value) || 0);
  if (v !== activeFrame().margin) pushHistory();
  activeFrame().margin = v;
  frameMarginInput.value = v;
  draw();
});

function enterRegionMode() {
  state.settingRegion = true;
  selectShape(null);
  closeAllMenus();
  btnSetRegion.classList.add('active');
  btnSetRegion.textContent = 'Drawing… (Esc)';
  canvas.style.cursor = 'crosshair';
  flash('Drag a rectangle on the canvas to set the region (Esc to cancel)');
}

function exitRegionMode() {
  state.settingRegion = false;
  btnSetRegion.classList.remove('active');
  btnSetRegion.textContent = 'Set region';
  canvas.style.cursor = '';
}

btnSetRegion.addEventListener('click', () => {
  if (state.settingRegion) exitRegionMode();
  else enterRegionMode();
});

btnClearRegion.addEventListener('click', () => {
  if (!activeFrame().region) return;
  pushHistory();
  activeFrame().region = null;
  syncRegionControls();
  draw();
});

// Draw the in-progress region rectangle while dragging it out.
function drawPendingRegion(region) {
  const p = renderer.worldToScreen(region.x, region.y);
  const w = region.w * renderer.camera.scale;
  const h = region.h * renderer.camera.scale;
  const ctx = renderer.ctx;
  ctx.save();
  ctx.strokeStyle = '#5b8cff';
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 2;
  ctx.strokeRect(p.x, p.y, w, h);
  ctx.restore();
}

/* ---------- Timeline scrubber ---------- */
/* ---------- Frame timeline (ruler + clip tracks + playhead) ---------- */
// Shows the CURRENT frame's local timeline [0..duration]. Clips are packed
// onto shared lanes (greedy) so overlapping clips get separate rows.

const ftRuler = document.getElementById('ft-ruler');
const ftTracks = document.getElementById('ft-tracks');
const ftPlayhead = document.getElementById('ft-playhead');

// Greedy lane assignment: each clip goes on the first lane with no overlap.
function layoutClipLanes(clips) {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const laneEnds = []; // end ms of last clip on each lane
  const laneOf = new Map();
  for (const c of sorted) {
    let lane = laneEnds.findIndex((end) => c.start >= end);
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(0); }
    laneEnds[lane] = c.end;
    laneOf.set(c.id, lane);
  }
  return { laneOf, laneCount: Math.max(1, laneEnds.length) };
}

function renderFrameTimeline() {
  const frame = activeFrame();
  const dur = frame.duration || DEFAULT_FRAME_MS;
  const clips = frame.clips || [];
  // Ruler ticks every ~ sensible step.
  ftRuler.innerHTML = '';
  const step = dur <= 1200 ? 100 : dur <= 4000 ? 500 : 1000;
  for (let ms = 0; ms <= dur + 1; ms += step) {
    const tick = document.createElement('div');
    tick.className = 'ft-tick';
    tick.style.left = (ms / dur * 100) + '%';
    tick.textContent = ms + 'ms';
    ftRuler.appendChild(tick);
  }
  // Tracks.
  ftTracks.innerHTML = '';
  const { laneOf, laneCount } = layoutClipLanes(clips);
  ftTracks.style.setProperty('--lanes', laneCount);
  for (let i = 0; i < laneCount; i++) {
    const lane = document.createElement('div');
    lane.className = 'ft-lane';
    ftTracks.appendChild(lane);
  }
  for (const clip of clips) {
    const lane = ftTracks.children[laneOf.get(clip.id)];
    const el = document.createElement('div');
    el.className = 'ft-clip clip-' + clip.type + (clip.id === state.clipSelId ? ' selected' : '');
    el.style.left = (clip.start / dur * 100) + '%';
    el.style.width = Math.max(2, (clip.end - clip.start) / dur * 100) + '%';
    el.textContent = clip.type + (clip.type === 'flow' ? ' \u2192' : '');
    el.title = `${clip.type} on ${clip.shapeId} [${clip.start}-${clip.end}ms]`;
    el.addEventListener('pointerdown', (ev) => startClipDrag(ev, clip, 'move', el));
    // Edge handles for trimming.
    const l = document.createElement('div'); l.className = 'ft-clip-edge left';
    l.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); startClipDrag(ev, clip, 'trim-l', el); });
    const r = document.createElement('div'); r.className = 'ft-clip-edge right';
    r.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); startClipDrag(ev, clip, 'trim-r', el); });
    el.appendChild(l); el.appendChild(r);
    lane.appendChild(el);
  }
  setPlayheadFraction(state.playheadT || 0);
}

function setPlayheadFraction(f) {
  state.playheadT = f;
  ftPlayhead.style.left = (f * 100) + '%';
}

// Drag a clip to move or trim it within the frame. Resizes the live clip
// element in place (no timeline rebuild mid-drag, which would destroy the
// captured edge handle and drop the drag) and commits on release.
function startClipDrag(ev, clip, mode, el) {
  ev.preventDefault();
  if (state.playing) return;
  selectClip(clip.id);
  const startX = ev.clientX;
  const orig = { start: clip.start, end: clip.end };
  ev.currentTarget.setPointerCapture?.(ev.pointerId);
  pushHistory();
  const snap = (ms) => Math.round(ms / 25) * 25;

  // Position the live element for the current clip times against the current
  // frame duration, without rebuilding the whole track.
  const paint = (dur) => {
    if (!el) return;
    el.style.left = (clip.start / dur * 100) + '%';
    el.style.width = Math.max(0.5, (clip.end - clip.start) / dur * 100) + '%';
    el.title = `${clip.type} on ${clip.shapeId} [${clip.start}-${clip.end}ms]`;
  };

  const onMove = (e) => {
    const frame = activeFrame();
    const rect = ftTracks.getBoundingClientRect();
    const dur = frame.duration || DEFAULT_FRAME_MS;
    const cursorMs = ((e.clientX - rect.left) / rect.width) * dur;
    const originMs = ((startX - rect.left) / rect.width) * dur;
    const dMs = snap(cursorMs - originMs);
    if (mode === 'move') {
      const span = orig.end - orig.start;
      clip.start = Math.max(0, Math.min(dur - span, orig.start + dMs));
      clip.end = clip.start + span;
    } else if (mode === 'trim-l') {
      // Shorten/extend from the left; keep at least 50ms.
      clip.start = Math.max(0, Math.min(clip.end - 50, orig.start + dMs));
    } else if (mode === 'trim-r') {
      // Shorten/extend from the right; dragging past the frame end extends the
      // frame duration (leaving slack that Simplify can trim later).
      const want = Math.max(clip.start + 50, snap(cursorMs));
      if (want > frame.duration) {
        frame.duration = want;
        syncFrameDurationInput();
        renderFramesRow();
      }
      clip.end = Math.min(frame.duration, want);
    }
    paint(frame.duration || dur);
    renderAtTime(frameStartMs(state.frameIndex) + (state.playheadT || 0) * (frame.duration || dur));
    updateClipEditor();
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    renderFrameTimeline(); // final layout pass (re-lanes, redraws all clips)
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function frameStartMs(index) {
  // Account for any transition segments inserted before this frame.
  return frameOffsets(state.board.frames, transitionDefaults())[index] || 0;
}

// The default inter-frame transition from preferences, used wherever a frame's
// transition is left on 'default'.
function transitionDefaults() {
  return { type: getPref('transitionType'), duration: getPref('transitionMs') };
}

// Render the scene at a GLOBAL time.
function renderAtTime(timeMs) {
  renderScene(renderer, state.board.frames, timeMs, transitionDefaults());
}

// Scrub by clicking/dragging on the ruler or tracks (current frame only).
function scrubFrameAt(clientX) {
  const rect = ftTracks.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const dur = activeFrame().duration || DEFAULT_FRAME_MS;
  setPlayheadFraction(f);
  renderAtTime(frameStartMs(state.frameIndex) + f * dur);
}

for (const scrubEl of [ftRuler, ftTracks]) {
  scrubEl.addEventListener('pointerdown', (e) => {
    if (state.playing) return;
    if (e.target.closest('.ft-clip')) return; // clip drag handles it
    state.scrubbing = true;
    state.savedCamera = { ...renderer.camera };
    scrubEl.setPointerCapture(e.pointerId);
    scrubFrameAt(e.clientX);
  });
  scrubEl.addEventListener('pointermove', (e) => { if (state.scrubbing) scrubFrameAt(e.clientX); });
  const end = () => {
    if (!state.scrubbing) return;
    state.scrubbing = false;
    if (state.savedCamera) renderer.camera = state.savedCamera;
    setPlayheadFraction(0);
    draw();
  };
  scrubEl.addEventListener('pointerup', end);
  scrubEl.addEventListener('pointercancel', end);
}

/* ---------- Playback ---------- */

const btnPlay = document.getElementById('btn-play');
const btnPlayFrame = document.getElementById('btn-play-frame');
btnPlay.addEventListener('click', () => {
  if (state.playing) { stopPlayback(); return; }
  startPlayback('all');
});
btnPlayFrame.addEventListener('click', () => {
  if (state.playing) { stopPlayback(); return; }
  startPlayback('frame');
});

let playStart = 0;
let playRange = { from: 0, to: 0, mode: 'all' };

function startPlayback(mode) {
  const frames = state.board.frames;
  if (mode === 'frame') {
    playRange = { from: frameStartMs(state.frameIndex),
      to: frameStartMs(state.frameIndex) + (activeFrame().duration || DEFAULT_FRAME_MS), mode };
  } else {
    playRange = { from: 0, to: timelineTotal(frames, transitionDefaults()), mode };
  }
  state.playing = true;
  state.savedCamera = { ...renderer.camera };
  selectShape(null);
  setIcon(btnPlay, mode === 'all' ? 'stop' : 'play');
  setIcon(btnPlayFrame, mode === 'frame' ? 'stop' : 'playFrame');
  playStart = performance.now();
  requestAnimationFrame(playTick);
}

function stopPlayback() {
  state.playing = false;
  setIcon(btnPlay, 'play');
  setIcon(btnPlayFrame, 'playFrame');
  setPlayheadFraction(0);
  if (state.savedCamera) renderer.camera = state.savedCamera;
  renderFramesRow();
  renderFrameTimeline();
  draw();
}

function playTick(now) {
  if (!state.playing) return;
  const t = playRange.from + (now - playStart);
  if (t >= playRange.to) { renderAtTime(playRange.to - 1); stopPlayback(); return; }
  renderAtTime(t);
  // Keep frames-row highlight + local playhead in sync.
  const r = resolveTime(state.board.frames, t, transitionDefaults());
  const frameIndex = r.frameIndex;
  if (frameIndex !== state.frameIndex) {
    state.frameIndex = frameIndex;
    renderFramesRow();
    renderFrameTimeline();
    syncFrameDurationInput();
  }
  // During a transition the local playhead sits at the boundary.
  setPlayheadFraction(r.kind === 'transition' ? (r.toIndex === frameIndex ? 0 : 1) : r.localT);
  requestAnimationFrame(playTick);
}

/* ---------- Dropdown menus (split buttons) ---------- */

function closeAllMenus() {
  document.querySelectorAll('.menu').forEach((m) => m.classList.add('hidden'));
}

function toggleMenu(menu) {
  const wasOpen = !menu.classList.contains('hidden');
  closeAllMenus();
  if (!wasOpen) {
    menu.classList.remove('hidden');
    positionMenu(menu);
  }
}

// Pick which way a dropdown opens based on where its button sits in the
// viewport, so the menu never renders offscreen. Defaults (set in CSS) open
// upward and left-aligned; we flip to right-aligned and/or downward only when
// the default would overflow the window edge.
function positionMenu(menu) {
  // Reset any prior flip so measurement reflects the default placement.
  menu.classList.remove('align-right', 'drop-down');
  const margin = 8; // keep this far from the viewport edge
  const anchor = menu.closest('.split-btn') || menu.parentElement;
  const aRect = anchor.getBoundingClientRect();
  const mRect = menu.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;

  // Horizontal: default is left-aligned to the anchor. If the menu would run
  // past the right edge, right-align it to the anchor instead.
  if (aRect.left + mRect.width + margin > vw) {
    menu.classList.add('align-right');
  }

  // Vertical: default opens upward. If there isn't room above but there is
  // below, open downward.
  const spaceAbove = aRect.top;
  const spaceBelow = vh - aRect.bottom;
  if (mRect.height + margin > spaceAbove && spaceBelow > spaceAbove) {
    menu.classList.add('drop-down');
  }
}

// Click outside any split button closes open menus.
document.addEventListener('click', (e) => {
  if (!e.target.closest('.split-btn')) closeAllMenus();
});

// Re-evaluate the open direction of any visible menu when the window resizes.
window.addEventListener('resize', () => {
  document.querySelectorAll('.menu:not(.hidden)').forEach(positionMenu);
});

// Camera drawer and export dropdown toggles.
const cameraMenu = document.getElementById('camera-dropdown');
document.getElementById('btn-camera').addEventListener('click', (e) => {
  e.stopPropagation();
  syncRegionControls();
  toggleMenu(cameraMenu);
});
const exportMenu = document.getElementById('export-dropdown');
document.getElementById('btn-export').addEventListener('click', (e) => {
  e.stopPropagation();
  toggleMenu(exportMenu);
});

/* ---------- Toolbar + top bar wiring ---------- */

document.querySelectorAll('.tool').forEach((el) => {
  el.addEventListener('click', () => setTool(el.dataset.tool));
});
setTool('select');

// Populate button icons from the icon dictionary (avoids raw escape glyphs
// rendering as text on first paint).
function initIcons() {
  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = icon(el.dataset.icon);
  });
  setIcon(btnPlay, 'play');
  setIcon(btnPlayFrame, 'playFrame');
  document.getElementById('btn-settings').innerHTML = icon('gear');
  document.getElementById('btn-camera').innerHTML = icon('camera');
  document.getElementById('btn-export').innerHTML = icon('download');
  document.getElementById('btn-add-frame-menu').innerHTML = icon('caret');
}

document.getElementById('btn-save').addEventListener('click', () => {
  saveNow('Saved');
});

/* ---------- Autosave ---------- */
// Debounced autosave: board mutations (via pushHistory) and undo/redo mark
// the board dirty and schedule a save a short while after edits settle.
// Flushed on page hide/unload so nothing is lost. Controlled by the
// 'autosave' preference.

let autosaveTimer = null;
let dirty = false;
const AUTOSAVE_DELAY = 2000; // save 2s after the last change

function saveNow(label) {
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  store.saveBoard(state.board);
  dirty = false;
  flash(label || 'Saved');
}

function scheduleAutosave() {
  dirty = true;
  if (!getPref('autosave')) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    if (!dirty) return;
    store.saveBoard(state.board);
    dirty = false;
    flash('Autosaved');
  }, AUTOSAVE_DELAY);
}

// Persist immediately if there are pending changes (tab hidden / closing).
function flushAutosave() {
  if (dirty) { store.saveBoard(state.board); dirty = false; }
}
window.addEventListener('visibilitychange', () => { if (document.hidden) flushAutosave(); });
window.addEventListener('pagehide', flushAutosave);
window.addEventListener('beforeunload', flushAutosave);

function flash(msg) {
  const el = document.getElementById('save-status');
  el.textContent = msg;
  clearTimeout(flash._t);
  flash._t = setTimeout(() => { el.textContent = ''; }, 1400);
}

/* ---------- Project rename (double-click the name) ---------- */

const projectNameEl = document.getElementById('project-name');
projectNameEl.addEventListener('dblclick', () => {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'project-rename';
  input.value = state.board.name;
  projectNameEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save) {
      const v = input.value.trim();
      if (v) {
        state.board.name = v;
        store.saveBoard(state.board); // persist the rename and index entry
      }
    }
    projectNameEl.textContent = state.board.name;
    input.replaceWith(projectNameEl);
  };
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  });
});

/* ---------- Projects modal ---------- */

const modal = document.getElementById('projects-modal');
document.getElementById('btn-projects').addEventListener('click', openProjects);
modal.querySelectorAll('[data-close]').forEach((el) =>
  el.addEventListener('click', () => modal.classList.add('hidden')));

function openProjects() {
  renderProjectList();
  modal.classList.remove('hidden');
  // Pull in boards from other devices, then refresh the list.
  syncWithServer().then((r) => { if (r && r.ok) renderProjectList(); });
}

function renderProjectList() {
  const ul = document.getElementById('project-list');
  ul.innerHTML = '';
  const boards = store.listBoards();
  if (!boards.length) {
    ul.innerHTML = '<li><span class="proj-meta">No saved boards yet</span></li>';
    return;
  }
  for (const b of boards) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'proj-name';
    name.textContent = b.name;
    name.addEventListener('click', () => {
      const board = store.loadBoard(b.id);
      if (board) { loadBoardIntoState(board); modal.classList.add('hidden'); }
    });
    const meta = document.createElement('span');
    meta.className = 'proj-meta';
    meta.textContent = new Date(b.updated).toLocaleDateString();
    const del = document.createElement('button');
    del.className = 'btn btn-sm';
    del.textContent = 'Delete';
    del.addEventListener('click', () => {
      store.deleteBoard(b.id);
      renderProjectList();
    });
    li.append(name, meta, del);
    ul.appendChild(li);
  }
}

document.getElementById('btn-create-project').addEventListener('click', () => {
  const input = document.getElementById('new-project-name');
  const name = input.value.trim() || 'Untitled board';
  const board = createBoard(name);
  store.saveBoard(board);
  loadBoardIntoState(board);
  input.value = '';
  modal.classList.add('hidden');
});

/* ---------- Board JSON export / import ---------- */
// Boards are plain JSON (see model.js). Export downloads the current board as
// a .json file; Import reads one back (normalizeBoard fills in anything a
// hand-edited file is missing).

document.getElementById('btn-export-json').addEventListener('click', () => {
  // Flush any pending autosave so the export matches what's on screen.
  store.saveBoard(state.board);
  const json = JSON.stringify(state.board, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const name = (state.board.name || 'animpad').replace(/[^a-z0-9_-]+/gi, '_');
  downloadBlob(blob, name + '.json');
  flash('Exported JSON');
});

const importFileInput = document.getElementById('import-json-file');
document.getElementById('btn-import-json').addEventListener('click', () => importFileInput.click());
importFileInput.addEventListener('change', () => {
  const file = importFileInput.files && importFileInput.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const board = JSON.parse(reader.result);
      // Give imports a fresh id so they don't overwrite an existing board.
      board.id = uid();
      const normalized = normalizeBoard(board);
      store.saveBoard(normalized);
      loadBoardIntoState(normalized);
      resetHistory();
      modal.classList.add('hidden');
      flash('Imported board');
    } catch (err) {
      alert('Could not import: ' + err.message);
    }
  };
  reader.readAsText(file);
  importFileInput.value = ''; // allow re-importing the same file
});

/* ---------- Properties panel (arrow flow config) ---------- */

const propsPanel = document.getElementById('properties');
const propEmpty = propsPanel.querySelector('.prop-empty');
const propArrow = document.getElementById('prop-arrow');
const propShape = document.getElementById('prop-shape');
const propText = document.getElementById('prop-text');
const propArrange = document.getElementById('prop-arrange');
const propAnim = document.getElementById('prop-anim');
const propEffects = document.getElementById('prop-effects');
const shapeTextMode = document.getElementById('shape-textmode');

// Fill / stroke / flow color pickers (swatches + custom). Handlers push undo
// once per interaction: onInput snapshots the first live change, onChange is
// the committed swatch/picker selection.
const shapeFill = createColorPicker(document.getElementById('shape-fill'), {
  value: '#cfe3ff', allowNone: true, colors: getPref('palette'),
  onInput: (c) => applyShapeColor('fill', c, /* live */ true),
  onChange: (c) => applyShapeColor('fill', c, false),
});
const shapeStroke = createColorPicker(document.getElementById('shape-stroke'), {
  value: '#333333', colors: getPref('palette'),
  onInput: (c) => applyShapeColor('stroke', c, true),
  onChange: (c) => applyShapeColor('stroke', c, false),
});
const el = {
  curve: document.getElementById('arrow-curve'),
  curveVal: document.getElementById('arrow-curve-val'),
  animEnabled: document.getElementById('anim-enabled'),
  animFields: document.getElementById('anim-fields'),
  animCurve: document.getElementById('anim-curve'),
  animSetEnd: document.getElementById('anim-set-end'),
  animClearEnd: document.getElementById('anim-clear-end'),
  animStatus: document.getElementById('anim-status'),
  addFlow: document.getElementById('add-flow'),
  addFade: document.getElementById('add-fade'),
  clipEditor: document.getElementById('clip-editor'),
  clipTitle: document.getElementById('clip-title'),
  clipFlow: document.getElementById('clip-flow-fields'),
  clipFade: document.getElementById('clip-fade-fields'),
  clipKind: document.getElementById('clip-kind'),
  clipText: document.getElementById('clip-text'),
  clipTextRow: document.getElementById('clip-text-row'),
  clipSize: document.getElementById('clip-size'),
  clipSizeVal: document.getElementById('clip-size-val'),
  clipLoop: document.getElementById('clip-loop'),
  clipFadeFrom: document.getElementById('clip-fade-from'),
  clipFadeFromVal: document.getElementById('clip-fade-from-val'),
  clipFadeTo: document.getElementById('clip-fade-to'),
  clipFadeToVal: document.getElementById('clip-fade-to-val'),
  clipDelete: document.getElementById('clip-delete'),
};

function selectedShape() {
  if (!state.selectedId) return null;
  return activeFrame().shapes.find((s) => s.id === state.selectedId) || null;
}

function selectedClip() {
  if (!state.clipSelId) return null;
  return (activeFrame().clips || []).find((c) => c.id === state.clipSelId) || null;
}

function selectClip(id) {
  state.clipSelId = id;
  const clip = selectedClip();
  if (clip) selectShapeNoClipClear(clip.shapeId);
  renderFrameTimeline();
  updatePropertiesPanel();
  draw();
}

// Select a shape without clearing the current clip selection.
function selectShapeNoClipClear(id) {
  state.selectedId = id;
  state.selectedIds.clear();
}

function updatePropertiesPanel() {
  const shape = selectedShape();
  if (!shape) {
    propsPanel.classList.add('hidden');
    return;
  }
  propsPanel.classList.remove('hidden');
  const isArrow = shape.type === 'arrow';
  const hasColors = shape.type === 'note' || shape.type === 'rect' || shape.type === 'ellipse';
  // Any text-bearing shape (box shapes + plain text) can use markdown.
  const hasText = hasColors || shape.type === 'text';

  propArrow.classList.toggle('hidden', !isArrow);
  propShape.classList.toggle('hidden', !hasColors);
  propText.classList.toggle('hidden', !hasText);
  propAnim.classList.remove('hidden');     // all shapes can tween
  propEffects.classList.remove('hidden');  // all shapes can take effects
  propArrange.classList.remove('hidden');  // all shapes can be reordered
  propEmpty.classList.add('hidden');

  if (hasColors) {
    shapeFill.setValue(shape.fill === 'transparent' ? 'transparent'
      : normalizeColor(shape.fill, '#cccccc'));
    shapeStroke.setValue(normalizeColor(shape.stroke, '#333333'));
  }
  if (hasText) {
    shapeTextMode.value = shape.textMode || 'plain';
  }
  if (isArrow) {
    el.curve.value = shape.curve || 0;
    el.curveVal.textContent = Math.round(shape.curve || 0);
  }

  // Animate (tween) section.
  const anim = shape.anim || { enabled: false, curve: 'easeInOut', end: {} };
  el.animEnabled.checked = !!anim.enabled;
  el.animCurve.value = anim.curve || 'easeInOut';
  el.animFields.classList.toggle('disabled', !anim.enabled);
  const endKeys = Object.keys(anim.end || {});
  el.animStatus.textContent = endKeys.length
    ? 'End state set (' + endKeys.join(', ') + ')'
    : 'No end state yet — move/resize the shape, then “Set end = current”.';

  // Effects: flow only for arrows.
  el.addFlow.style.display = isArrow ? '' : 'none';
  updateClipEditor();
}

/* ---------- Per-shape tween (anim) ---------- */

el.animEnabled.addEventListener('change', () => {
  const s = selectedShape(); if (!s) return;
  pushHistory();
  s.anim.enabled = el.animEnabled.checked;
  updatePropertiesPanel();
  draw();
});
el.animCurve.addEventListener('change', () => {
  const s = selectedShape(); if (!s) return;
  pushHistory();
  s.anim.curve = el.animCurve.value;
});
el.animSetEnd.addEventListener('click', () => {
  const s = selectedShape(); if (!s) return;
  pushHistory();
  // Record current animatable fields as the end state.
  s.anim.end = {};
  for (const k of ANIMATABLE) if (typeof s[k] === 'number') s.anim.end[k] = s[k];
  s.anim.enabled = true;
  updatePropertiesPanel();
  flash('End state captured');
});
el.animClearEnd.addEventListener('click', () => {
  const s = selectedShape(); if (!s) return;
  pushHistory();
  s.anim.end = {};
  updatePropertiesPanel();
  draw();
});

/* ---------- Effects (clips) ---------- */

el.addFlow.addEventListener('click', () => addClip('flow'));
el.addFade.addEventListener('click', () => addClip('fade'));

function addClip(type) {
  const s = selectedShape(); if (!s) return;
  if (type === 'flow' && s.type !== 'arrow') { flash('Flow is for arrows'); return; }
  pushHistory();
  const dur = activeFrame().duration || DEFAULT_FRAME_MS;
  const clip = createClip(type, s.id, 0, dur);
  activeFrame().clips.push(clip);
  state.clipSelId = clip.id;
  renderFrameTimeline();
  updatePropertiesPanel();
  draw();
}

function updateClipEditor() {
  const clip = selectedClip();
  if (!clip) { el.clipEditor.classList.add('hidden'); return; }
  el.clipEditor.classList.remove('hidden');
  el.clipTitle.textContent = clip.type + ' clip';
  el.clipFlow.classList.toggle('hidden', clip.type !== 'flow');
  el.clipFade.classList.toggle('hidden', clip.type !== 'fade');
  if (clip.type === 'flow') {
    el.clipKind.value = clip.params.kind;
    el.clipText.value = clip.params.text || '';
    clipColorPicker.setValue(clip.params.color);
    el.clipSize.value = clip.params.size;
    el.clipSizeVal.textContent = clip.params.size;
    el.clipLoop.checked = !!clip.params.loop;
    el.clipTextRow.style.display = clip.params.kind === 'text' ? '' : 'none';
  } else if (clip.type === 'fade') {
    el.clipFadeFrom.value = clip.params.from;
    el.clipFadeFromVal.textContent = (+clip.params.from).toFixed(2);
    el.clipFadeTo.value = clip.params.to;
    el.clipFadeToVal.textContent = (+clip.params.to).toFixed(2);
  }
}

// Bind a clip-param control: snapshot once per interaction, live-apply.
function bindClipControl(control, apply) {
  let snapped = false;
  control.addEventListener('change', () => { snapped = false; });
  control.addEventListener('input', () => {
    const clip = selectedClip(); if (!clip) return;
    if (!snapped) { pushHistory(); snapped = true; }
    apply(clip);
    updateClipEditor();
    previewClip(clip);
  });
}
bindClipControl(el.clipKind, (c) => { c.params.kind = el.clipKind.value; });
bindClipControl(el.clipText, (c) => { c.params.text = el.clipText.value; });
bindClipControl(el.clipSize, (c) => { c.params.size = Number(el.clipSize.value); });
bindClipControl(el.clipLoop, (c) => { c.params.loop = el.clipLoop.checked; });
bindClipControl(el.clipFadeFrom, (c) => { c.params.from = Number(el.clipFadeFrom.value); });
bindClipControl(el.clipFadeTo, (c) => { c.params.to = Number(el.clipFadeTo.value); });

// Flow clip color picker (swatches + custom), snapshot once per interaction.
let clipColorSnapped = false;
const clipColorPicker = createColorPicker(document.getElementById('clip-color'), {
  value: '#e5484d', colors: getPref('palette'),
  onInput: (c) => {
    const clip = selectedClip(); if (!clip) return;
    if (!clipColorSnapped) { pushHistory(); clipColorSnapped = true; }
    clip.params.color = c;
    previewClip(clip);
  },
  onChange: (c) => {
    const clip = selectedClip(); if (!clip) return;
    if (!clipColorSnapped) pushHistory();
    clipColorSnapped = false;
    clip.params.color = c;
    previewClip(clip);
  },
});

el.clipDelete.addEventListener('click', () => {
  const clip = selectedClip(); if (!clip) return;
  pushHistory();
  const f = activeFrame();
  f.clips = f.clips.filter((c) => c.id !== clip.id);
  state.clipSelId = null;
  renderFrameTimeline();
  updatePropertiesPanel();
  draw();
});

// Preview a clip at the middle of its window on the static canvas.
function previewClip(clip) {
  draw();
  const mid = (clip.start + clip.end) / 2;
  const shape = activeFrame().shapes.find((s) => s.id === clip.shapeId);
  if (clip.type === 'flow' && shape && shape.type === 'arrow') {
    drawFlowMarker(renderer.ctx, shape, 0.5,
      (wx, wy) => renderer.worldToScreen(wx, wy), renderer.camera.scale, clip.params);
  }
}

// Curve is a property of the arrow itself (its base/start shape).
let curveSnapped = false;
el.curve.addEventListener('change', () => { curveSnapped = false; });
el.curve.addEventListener('input', () => {
  const shape = selectedShape();
  if (!shape || shape.type !== 'arrow') return;
  if (!curveSnapped) { pushHistory(); curveSnapped = true; }
  shape.curve = Number(el.curve.value);
  el.curveVal.textContent = Math.round(shape.curve);
  draw();
});

/* ---------- Arrange (layer order) ---------- */
// Shapes draw in array order, so array index == z-order. These move the
// selected shape within frame.shapes.
function reorderSelected(action) {
  const shape = selectedShape();
  if (!shape) return;
  const arr = activeFrame().shapes;
  const i = arr.indexOf(shape);
  if (i < 0) return;
  let j = i;
  if (action === 'front') j = arr.length - 1;
  else if (action === 'back') j = 0;
  else if (action === 'forward') j = Math.min(arr.length - 1, i + 1);
  else if (action === 'backward') j = Math.max(0, i - 1);
  if (j === i) return; // already at the edge
  pushHistory();
  arr.splice(i, 1);
  arr.splice(j, 0, shape);
  draw();
  renderFrameTimeline();
}

document.getElementById('arr-front').addEventListener('click', () => reorderSelected('front'));
document.getElementById('arr-forward').addEventListener('click', () => reorderSelected('forward'));
document.getElementById('arr-backward').addEventListener('click', () => reorderSelected('backward'));
document.getElementById('arr-back').addEventListener('click', () => reorderSelected('back'));

/* ---------- Shape color controls (note/rect/ellipse) ---------- */
// Normalize a stored color to a #rrggbb value the color input accepts.
function normalizeColor(c, fallback) {
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback;
}

// Apply a shape color from a picker. `live` (onInput, dragging the OS picker)
// snapshots undo once at the first change; onChange (committed) snapshots if a
// live drag didn't already. Fill supports 'transparent' (the None swatch).
let shapeColorSnapped = false;
function applyShapeColor(prop, color, live) {
  const shape = selectedShape();
  if (!shape) return;
  if (live) {
    if (!shapeColorSnapped) { pushHistory(); shapeColorSnapped = true; }
  } else {
    if (!shapeColorSnapped) pushHistory();
    shapeColorSnapped = false;
  }
  shape[prop] = color;
  draw();
  renderFrameTimeline();
}

shapeTextMode.addEventListener('change', () => {
  const shape = selectedShape();
  if (!shape) return;
  pushHistory();
  shape.textMode = shapeTextMode.value;
  draw();
  renderFrameTimeline();
});

/* ---------- Settings / preferences pane ---------- */

const settingsModal = document.getElementById('settings-modal');

function initSettingsUI() {
  // Version + build stamp. Start with the compile-time constants, then refine
  // with the live server build id if the endpoint is reachable.
  document.getElementById('about-version').textContent = VERSION;
  document.getElementById('about-build').textContent = BUILD;
  fetch('/version.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((info) => {
      if (!info) return;
      if (info.version) document.getElementById('about-version').textContent = info.version;
      if (info.build) document.getElementById('about-build').textContent = info.build;
    })
    .catch(() => { /* offline / no endpoint: keep the static stamp */ });

  document.getElementById('btn-settings').addEventListener('click', openSettings);
  settingsModal.querySelectorAll('[data-close]').forEach((el) =>
    el.addEventListener('click', () => settingsModal.classList.add('hidden')));

  const themeSel = document.getElementById('pref-canvas-theme');
  const exportThemeSel = document.getElementById('pref-export-theme');
  const autosaveChk = document.getElementById('pref-autosave');
  const snapChk = document.getElementById('pref-snapping');
  const newFrameSel = document.getElementById('pref-new-frame');
  const regionChk = document.getElementById('pref-region-overlay');
  const transTypeSel = document.getElementById('pref-transition-type');
  const transMsInput = document.getElementById('pref-transition-ms');

  themeSel.addEventListener('change', () => setPref('canvasTheme', themeSel.value));
  exportThemeSel.addEventListener('change', () => setPref('exportTheme', exportThemeSel.value));
  autosaveChk.addEventListener('change', () => {
    setPref('autosave', autosaveChk.checked);
    if (autosaveChk.checked) scheduleAutosave(); // catch up on pending edits
  });
  snapChk.addEventListener('change', () => setPref('snapping', snapChk.checked));
  newFrameSel.addEventListener('change', () => setPref('newFrameMode', newFrameSel.value));
  regionChk.addEventListener('change', () => setPref('showRegionOverlay', regionChk.checked));
  transTypeSel.addEventListener('change', () => setPref('transitionType', transTypeSel.value));
  transMsInput.addEventListener('change', () => {
    setPref('transitionMs', Math.max(0, Number(transMsInput.value) || 0));
  });

  document.getElementById('pref-palette-reset').addEventListener('click', () => {
    setPref('palette', [...DEFAULT_PALETTE]);
    renderPaletteEditor();
  });

  // React to preference changes (also covers programmatic changes).
  onPrefChange((key) => {
    if (key === 'canvasTheme') { applyCanvasTheme(); draw(); }
    if (key === 'showRegionOverlay') draw();
    if (key === 'palette') {
      const colors = getPref('palette');
      shapeFill.setColors(colors);
      shapeStroke.setColors(colors);
      clipColorPicker.setColors(colors);
    }
  });
}

// Build the editable palette (one color input per swatch) in Settings.
function renderPaletteEditor() {
  const host = document.getElementById('pref-palette');
  host.innerHTML = '';
  const colors = getPref('palette');
  colors.forEach((color, i) => {
    const input = document.createElement('input');
    input.type = 'color';
    input.value = /^#[0-9a-f]{6}$/i.test(color) ? color : '#888888';
    input.title = 'Palette color ' + (i + 1);
    input.addEventListener('input', () => {
      const next = getPref('palette').slice();
      next[i] = input.value;
      setPref('palette', next);
    });
    host.appendChild(input);
  });
}

function openSettings() {
  const p = getPrefs();
  document.getElementById('pref-canvas-theme').value = p.canvasTheme;
  document.getElementById('pref-export-theme').value = p.exportTheme;
  document.getElementById('pref-autosave').checked = p.autosave;
  document.getElementById('pref-snapping').checked = p.snapping;
  document.getElementById('pref-new-frame').value = p.newFrameMode;
  document.getElementById('pref-region-overlay').checked = p.showRegionOverlay;
  document.getElementById('pref-transition-type').value = p.transitionType;
  document.getElementById('pref-transition-ms').value = p.transitionMs;
  renderPaletteEditor();
  settingsModal.classList.remove('hidden');
}

/* ---------- GIF export ---------- */

const exportOverlay = document.getElementById('export-overlay');
const exportBar = document.getElementById('export-bar');
const exportStatus = document.getElementById('export-status');

document.getElementById('btn-export-gif').addEventListener('click', async () => {
  closeAllMenus();
  if (state.playing) stopPlayback();
  exportOverlay.classList.remove('hidden');
  exportBar.style.width = '0%';
  exportStatus.textContent = 'Preparing…';
  try {
    // Size the GIF to the first frame's region aspect so the opening frame
    // fills the output without letterboxing. Cap the longest side at 1000px.
    const r0 = frameRegion(state.board.frames[0]);
    const maxSide = 1000;
    const aspect = r0.w / r0.h;
    let w, h;
    if (aspect >= 1) { w = maxSide; h = Math.round(maxSide / aspect); }
    else { h = maxSide; w = Math.round(maxSide * aspect); }
    const blob = await exportGif(state.board, {
      width: w,
      height: h,
      fps: 20,
      theme: getPref('exportTheme'),
      transition: transitionDefaults(),
      onProgress: ({ phase, value }) => {
        // Rendering is the first half, encoding the second half of the bar.
        const pct = phase === 'render' ? value * 50 : 50 + value * 50;
        exportBar.style.width = pct.toFixed(0) + '%';
        exportStatus.textContent = phase === 'render' ? 'Rendering frames…' : 'Encoding GIF…';
      },
    });
    const name = (state.board.name || 'animpad').replace(/[^a-z0-9_-]+/gi, '_');
    downloadBlob(blob, name + '.gif');
    exportStatus.textContent = 'Done — download started.';
    setTimeout(() => exportOverlay.classList.add('hidden'), 800);
  } catch (err) {
    exportStatus.textContent = 'Export failed: ' + err.message;
    setTimeout(() => exportOverlay.classList.add('hidden'), 2500);
  }
});

// MP4/WebM video export (records the timeline in real time).
document.getElementById('btn-export-mp4').addEventListener('click', async () => {
  closeAllMenus();
  if (state.playing) stopPlayback();
  if (!videoSupported()) { flash('Video export not supported here'); return; }
  exportOverlay.classList.remove('hidden');
  exportBar.style.width = '0%';
  exportStatus.textContent = 'Recording…';
  try {
    const r0 = frameRegion(state.board.frames[0]);
    const maxSide = 1000;
    const aspect = r0.w / r0.h;
    let w, h;
    if (aspect >= 1) { w = maxSide; h = Math.round(maxSide / aspect); }
    else { h = maxSide; w = Math.round(maxSide * aspect); }
    const { blob, ext } = await exportVideo(state.board, {
      width: w, height: h, fps: 30,
      theme: getPref('exportTheme'),
      transition: transitionDefaults(),
      onProgress: ({ value }) => {
        exportBar.style.width = (value * 100).toFixed(0) + '%';
        exportStatus.textContent = 'Recording… ' + Math.round(value * 100) + '%';
      },
    });
    const name = (state.board.name || 'animpad').replace(/[^a-z0-9_-]+/gi, '_');
    downloadBlob(blob, name + '.' + ext);
    exportStatus.textContent = 'Done — ' + ext.toUpperCase() + ' download started.';
    setTimeout(() => exportOverlay.classList.add('hidden'), 1000);
  } catch (err) {
    exportStatus.textContent = 'Export failed: ' + err.message;
    setTimeout(() => exportOverlay.classList.add('hidden'), 2500);
  }
});

/* ---------- Resize ---------- */

window.addEventListener('resize', () => { renderer.resize(); draw(); });

/* ---------- Go ---------- */
init();
