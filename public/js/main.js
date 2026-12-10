// animpad main app: tools, input, selection, frames, playback, projects.
import { Renderer, shapeBounds, arrowHandles, boxHandles, arrowControlPoint, arrowPointAt,
  shapeAnchors, syncArrowBindings, setImageLoadCallback } from './renderer.js';
import { createBoard, createFrame, createShape, normalizeBoard, DEFAULT_FRAME_MS } from './model.js';
import { timelineTotal, resolveTime, renderScene } from './playback.js';
import { frameRegion } from './camera.js';
import { drawFlowMarker } from './flow.js';
import { exportGif, downloadBlob } from './export-gif.js';
import { markdownToHtml, htmlToMarkdown } from './markdown.js';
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
  // interaction
  drag: null,          // { mode, ... } active pointer interaction
  playing: false,
  scrubbing: false,
  settingRegion: false,
  savedCamera: null,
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
  renderFramesStrip();
  renderScrubber();
  syncFrameDurationInput();
  updatePropertiesPanel();
  draw();
}

function init() {
  const lastId = store.lastBoardId();
  const existing = lastId ? store.loadBoard(lastId) : null;
  loadBoardIntoState(existing || createBoard('Untitled board'));
  resetHistory();
  // Repaint when a pasted/loaded image finishes decoding.
  setImageLoadCallback(() => { if (!state.playing && !state.scrubbing) draw(); });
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
}

function applySnapshot(snap) {
  state.board = snap.board;
  state.frameIndex = Math.min(snap.frameIndex, state.board.frames.length - 1);
  state.selectedId = snap.selectedId;
  state.selectedIds.clear();
  renderFramesStrip();
  renderScrubber();
  syncFrameDurationInput();
  updatePropertiesPanel();
  draw();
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
function drawRegionOverlay(frame) {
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
}

// Centralized selection setter so the properties panel stays in sync.
function selectShape(id) {
  state.selectedId = id;
  state.selectedIds.clear();
  updatePropertiesPanel();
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
  canvas.style.cursor = hitTest(wx, wy) ? 'move' : 'default';
}

/* ---------- Tools ---------- */

function setTool(tool) {
  if (tool === 'delete') { deleteSelection(); return; }
  state.tool = tool;
  // Leaving the marquee tool clears any multi-selection.
  if (tool !== 'marquee' && state.selectedIds.size) {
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
  renderFrameThumb(state.frameIndex);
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
  if (state.tool === 'marquee') {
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
    renderFrameThumb(state.frameIndex);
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
  if (wasCreate) setTool('select');
  // Restore a hover-appropriate cursor after the drag.
  const pos = getPos(e);
  const up = renderer.screenToWorld(pos.sx, pos.sy);
  updateHoverCursor(up.x, up.y);
  draw();
  renderFrameThumb(state.frameIndex);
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
  if (shape.textMode === 'markdown') return openMarkdownEditor(shape);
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
  ta.className = 'text-editor';
  ta.value = shape.text || '';
  placeEditorEl(ta, shape);
  overlay.appendChild(ta);
  ta.focus();
  ta.select();
  const commit = () => {
    if (ta.value !== (shape.text || '')) { pushHistory(); shape.text = ta.value; }
    ta.remove();
    draw();
    renderFrameThumb(state.frameIndex);
  };
  ta.addEventListener('blur', commit);
  ta.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ta.value = shape.text || ''; ta.blur(); }
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) ta.blur();
  });
}

// WYSIWYG editor: contentEditable showing rendered markdown. Ctrl+B / Ctrl+I
// toggle formatting via execCommand; on commit we convert HTML -> markdown.
function openMarkdownEditor(shape) {
  const ed = document.createElement('div');
  ed.className = 'text-editor md-editor';
  ed.contentEditable = 'true';
  ed.innerHTML = markdownToHtml(shape.text || '');
  placeEditorEl(ed, shape);
  overlay.appendChild(ed);
  ed.focus();
  document.getSelection().selectAllChildren(ed);
  let cancelled = false;
  const commit = () => {
    const md = cancelled ? (shape.text || '') : htmlToMarkdown(ed);
    if (md !== (shape.text || '')) { pushHistory(); shape.text = md; }
    ed.remove();
    draw();
    renderFrameThumb(state.frameIndex);
  };
  ed.addEventListener('blur', commit);
  ed.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { cancelled = true; ed.blur(); return; }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'b') {
      ev.preventDefault(); document.execCommand('bold'); return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'i') {
      ev.preventDefault(); document.execCommand('italic'); return;
    }
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) ed.blur();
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
  }

  if (e.key === 'Escape' && state.settingRegion) { exitRegionMode(); draw(); return; }
  const map = { v: 'select', m: 'marquee', n: 'note', r: 'rect', o: 'ellipse', t: 'text', a: 'arrow' };
  if (map[e.key.toLowerCase()]) setTool(map[e.key.toLowerCase()]);
  if (e.key === 'Delete' || e.key === 'Backspace') deleteSelection();
});

/* ---------- Paste images ---------- */
// Ctrl+V an image from the clipboard -> create an image shape sized to the
// image's natural dimensions, centered in the current view. Treated as a
// rectangle (movable, resizable, a snap target for arrows).

window.addEventListener('paste', (e) => {
  if (document.querySelector('.text-editor')) return;
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  for (const item of items) {
    if (item.type && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) { e.preventDefault(); addImageFromFile(file); }
      return;
    }
  }
});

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
      renderFrameThumb(state.frameIndex);
    };
    probe.src = src;
  };
  reader.readAsDataURL(file);
}

/* ---------- Frames / timeline ---------- */

function renderFramesStrip() {
  const strip = document.getElementById('frames-strip');
  strip.innerHTML = '';
  state.board.frames.forEach((frame, i) => {
    const div = document.createElement('div');
    div.className = 'frame-thumb' + (i === state.frameIndex ? ' active' : '');
    const label = document.createElement('div');
    label.className = 'frame-label';
    label.textContent = frame.name;
    label.title = 'Double-click to rename';
    const c = document.createElement('canvas');
    c.width = 220; c.height = 128;
    // Delete button (shown per frame; blocked when only one frame remains).
    const del = document.createElement('button');
    del.className = 'frame-del';
    del.textContent = '×';
    del.title = 'Delete frame';
    del.addEventListener('click', (ev) => {
      ev.stopPropagation();
      deleteFrame(i);
    });
    div.appendChild(c);
    div.appendChild(label);
    div.appendChild(del);
    div.addEventListener('click', () => {
      state.frameIndex = i;
      selectShape(null);
      renderFramesStrip();
      syncFrameDurationInput();
      draw();
    });
    // Double-click the label to rename the frame inline.
    label.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
      startFrameRename(frame, label);
    });
    strip.appendChild(div);
    drawThumbInto(c, frame);
  });
}

// Delete a frame with confirmation. Refuses to remove the last frame.
function deleteFrame(index) {
  const frames = state.board.frames;
  if (frames.length <= 1) {
    alert('A board needs at least one frame.');
    return;
  }
  const name = frames[index].name;
  if (!confirm(`Delete "${name}"? This cannot be undone except with Ctrl+Z.`)) return;
  pushHistory();
  frames.splice(index, 1);
  state.frameIndex = Math.min(state.frameIndex, frames.length - 1);
  selectShape(null);
  renderFramesStrip();
  renderScrubber();
  syncFrameDurationInput();
  draw();
}

function renderFrameThumb(index) {
  const thumbs = document.querySelectorAll('#frames-strip .frame-thumb canvas');
  if (thumbs[index]) drawThumbInto(thumbs[index], state.board.frames[index]);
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
    renderFramesStrip();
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
  ctx.fillStyle = '#f6f6f4';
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

document.getElementById('btn-add-frame').addEventListener('click', () => {
  // New frame copies current frame's shapes as a starting point for animation.
  pushHistory();
  const current = activeFrame();
  const frame = createFrame('Frame ' + (state.board.frames.length + 1));
  // Deep-clone shapes so nested props (flow, bindings) are per-frame, not
  // shared by reference. Keep ids so tweening/bindings match across frames.
  frame.shapes = current.shapes.map((s) => structuredClone(s));
  frame.duration = current.duration || DEFAULT_FRAME_MS;
  state.board.frames.push(frame);
  state.frameIndex = state.board.frames.length - 1;
  selectShape(null);
  renderFramesStrip();
  renderScrubber();
  syncFrameDurationInput();
  draw();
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
  renderScrubber();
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
  btnSetRegion.classList.add('active');
  btnSetRegion.textContent = 'Drawing… (Esc)';
  canvas.style.cursor = 'crosshair';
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

const scrubber = document.getElementById('scrubber');
const scrubTrack = document.getElementById('scrubber-track');
const playhead = document.getElementById('playhead');

// Build proportional segments sized by each frame's duration.
function renderScrubber() {
  const frames = state.board.frames;
  scrubTrack.innerHTML = '';
  // Display total includes every frame's duration (the last frame shows as a
  // hold block) so each frame has a visible, resizable segment. This is a
  // display measure; playback timing still uses timelineTotal().
  const displayTotal = frames.reduce((a, f) => a + (f.duration || DEFAULT_FRAME_MS), 0) || 1;
  frames.forEach((frame, i) => {
    const seg = document.createElement('div');
    seg.className = 'seg';
    const dur = frame.duration || DEFAULT_FRAME_MS;
    seg.style.width = (dur / displayTotal * 100) + '%';
    seg.textContent = frame.name + ' \u00b7 ' + dur + 'ms';
    seg.title = frame.name + ': ' + dur + 'ms (drag the right edge to resize)';
    // Resize handle on every segment's right edge except the last.
    if (i < frames.length - 1) {
      const handle = document.createElement('div');
      handle.className = 'seg-handle';
      handle.title = 'Drag to change this frame\u2019s length';
      handle.addEventListener('pointerdown', (ev) => startDurationDrag(ev, i));
      seg.appendChild(handle);
    }
    scrubTrack.appendChild(seg);
  });
  setPlayheadFraction(0);
}

// Drag a boundary handle to set frame[index]'s duration from the pointer's
// position within the track, keeping the other frames' durations fixed.
function startDurationDrag(ev, index) {
  ev.preventDefault();
  ev.stopPropagation();
  const handle = ev.currentTarget;
  handle.setPointerCapture(ev.pointerId);
  const frames = state.board.frames;
  pushHistory();
  // Fixed left edge (ms) of this segment = sum of earlier frames' durations.
  let beforeMs = 0;
  for (let i = 0; i < index; i++) beforeMs += frames[i].duration || DEFAULT_FRAME_MS;
  // Hold the ms-per-pixel scale constant during the drag using the display
  // total at drag start, so the segment tracks the cursor smoothly.
  const startTotal = frames.reduce((a, f) => a + (f.duration || DEFAULT_FRAME_MS), 0) || 1;
  const rect = scrubTrack.getBoundingClientRect();
  const msPerPx = startTotal / rect.width;
  const move = (e) => {
    const cursorMs = (e.clientX - rect.left) * msPerPx;
    const v = Math.max(50, Math.round((cursorMs - beforeMs) / 50) * 50);
    frames[index].duration = v;
    renderScrubber();
    if (index === state.frameIndex) syncFrameDurationInput();
  };
  const up = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
}

function setPlayheadFraction(f) {
  playhead.style.left = (f * 100) + '%';
}

// Render the interpolated scene at a global time, without changing the model.
function renderAtTime(timeMs) {
  renderScene(renderer, state.board.frames, timeMs);
}

function scrubToClientX(clientX) {
  const rect = scrubber.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const total = timelineTotal(state.board.frames);
  const timeMs = f * total;
  setPlayheadFraction(f);
  renderAtTime(timeMs);
  // Track the segment under the playhead without rebuilding the strip DOM
  // mid-drag (that would thrash layout and can interrupt pointer capture).
  const { segIndex } = resolveTime(state.board.frames, timeMs);
  state.frameIndex = segIndex;
}

scrubber.addEventListener('pointerdown', (e) => {
  if (state.playing) return;
  e.preventDefault();
  state.scrubbing = true;
  state.savedCamera = { ...renderer.camera };
  selectShape(null);
  scrubber.setPointerCapture(e.pointerId);
  scrubToClientX(e.clientX);
});
scrubber.addEventListener('pointermove', (e) => {
  if (state.scrubbing) scrubToClientX(e.clientX);
});
function endScrub() {
  if (!state.scrubbing) return;
  state.scrubbing = false;
  // Restore the editor's manual pan/zoom and refresh UI to the landed frame.
  if (state.savedCamera) renderer.camera = state.savedCamera;
  renderFramesStrip();
  syncFrameDurationInput();
  draw();
}
scrubber.addEventListener('pointerup', endScrub);
scrubber.addEventListener('pointercancel', endScrub);

/* ---------- Playback ---------- */
// Uses shared playback.js so live playback, scrubbing, and GIF export agree.

const btnPlay = document.getElementById('btn-play');
btnPlay.addEventListener('click', () => {
  if (state.playing) { stopPlayback(); return; }
  if (state.board.frames.length < 2) return;
  startPlayback();
});

let playStart = 0;

function startPlayback() {
  state.playing = true;
  state.savedCamera = { ...renderer.camera };
  selectShape(null);
  btnPlay.textContent = '■ Stop';
  playStart = performance.now();
  requestAnimationFrame(playTick);
}

function stopPlayback() {
  state.playing = false;
  btnPlay.textContent = '▶ Play';
  setPlayheadFraction(0);
  // Restore the editor's manual pan/zoom.
  if (state.savedCamera) renderer.camera = state.savedCamera;
  draw();
}

function playTick(now) {
  if (!state.playing) return;
  const frames = state.board.frames;
  const total = timelineTotal(frames);
  let t = now - playStart;
  if (t >= total) { renderAtTime(total); stopPlayback(); return; }
  renderAtTime(t);
  setPlayheadFraction(total > 0 ? t / total : 0);
  requestAnimationFrame(playTick);
}

/* ---------- Toolbar + top bar wiring ---------- */

document.querySelectorAll('.tool').forEach((el) => {
  el.addEventListener('click', () => setTool(el.dataset.tool));
});
setTool('select');

document.getElementById('btn-save').addEventListener('click', () => {
  store.saveBoard(state.board);
  flash('Saved');
});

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

/* ---------- Properties panel (arrow flow config) ---------- */

const propsPanel = document.getElementById('properties');
const propEmpty = propsPanel.querySelector('.prop-empty');
const propFlow = document.getElementById('prop-flow');
const propShape = document.getElementById('prop-shape');
const flowFields = document.getElementById('flow-fields');
const shapeFill = document.getElementById('shape-fill');
const shapeFillNone = document.getElementById('shape-fill-none');
const shapeStroke = document.getElementById('shape-stroke');
const shapeTextMode = document.getElementById('shape-textmode');
const el = {
  curve: document.getElementById('arrow-curve'),
  curveVal: document.getElementById('arrow-curve-val'),
  enabled: document.getElementById('flow-enabled'),
  kind: document.getElementById('flow-kind'),
  text: document.getElementById('flow-text'),
  textRow: document.getElementById('flow-text-row'),
  color: document.getElementById('flow-color'),
  size: document.getElementById('flow-size'),
  sizeVal: document.getElementById('flow-size-val'),
  start: document.getElementById('flow-start'),
  startVal: document.getElementById('flow-start-val'),
  duration: document.getElementById('flow-duration'),
  durationVal: document.getElementById('flow-duration-val'),
  loop: document.getElementById('flow-loop'),
};

function selectedShape() {
  if (!state.selectedId) return null;
  return activeFrame().shapes.find((s) => s.id === state.selectedId) || null;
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

  propFlow.classList.toggle('hidden', !isArrow);
  propShape.classList.toggle('hidden', !hasColors);
  // "Select a shape" only when we have no specific editor to show.
  propEmpty.classList.toggle('hidden', isArrow || hasColors);

  if (hasColors) {
    shapeFill.value = normalizeColor(shape.fill, '#cccccc');
    shapeStroke.value = normalizeColor(shape.stroke, '#333333');
    shapeTextMode.value = shape.textMode || 'plain';
  }
  if (!isArrow) return;

  const f = shape.flow;
  el.curve.value = shape.curve || 0;
  el.curveVal.textContent = Math.round(shape.curve || 0);
  el.enabled.checked = !!f.enabled;
  el.kind.value = f.kind;
  el.text.value = f.text || '';
  el.color.value = f.color;
  el.size.value = f.size;
  el.sizeVal.textContent = f.size;
  el.start.value = f.start;
  el.startVal.textContent = f.start.toFixed(2);
  el.duration.value = f.duration;
  el.durationVal.textContent = f.duration.toFixed(2);
  el.loop.checked = !!f.loop;
  el.textRow.style.display = f.kind === 'text' ? '' : 'none';
  flowFields.classList.toggle('disabled', !f.enabled);
}

// Preview the flow marker on the static editor view at its mid-travel point.
function previewFlow() {
  draw();
  const shape = selectedShape();
  if (shape && shape.type === 'arrow' && shape.flow.enabled) {
    drawFlowMarker(renderer.ctx, shape, 0.5,
      (wx, wy) => renderer.worldToScreen(wx, wy), renderer.camera.scale);
  }
}

function bindFlowControl(control, apply, redraw = true) {
  // One undo entry per edit: snapshot before the first `input` of an
  // interaction (flag resets on `change`, which fires at interaction end).
  let snapped = false;
  control.addEventListener('change', () => { snapped = false; });
  control.addEventListener('input', () => {
    const shape = selectedShape();
    if (!shape || shape.type !== 'arrow') return;
    if (!snapped) { pushHistory(); snapped = true; }
    apply(shape.flow);
    updatePropertiesPanel();
    if (redraw) previewFlow();
  });
}

bindFlowControl(el.enabled, (f) => { f.enabled = el.enabled.checked; });
bindFlowControl(el.kind, (f) => { f.kind = el.kind.value; });
bindFlowControl(el.text, (f) => { f.text = el.text.value; });
bindFlowControl(el.color, (f) => { f.color = el.color.value; });
bindFlowControl(el.size, (f) => { f.size = Number(el.size.value); });
bindFlowControl(el.start, (f) => { f.start = Number(el.start.value); });
bindFlowControl(el.duration, (f) => { f.duration = Number(el.duration.value); });
bindFlowControl(el.loop, (f) => { f.loop = el.loop.checked; });

// Curve is a property of the arrow itself, not its flow.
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

/* ---------- Shape color controls (note/rect/ellipse) ---------- */

// Normalize a stored color to a #rrggbb value the color input accepts.
function normalizeColor(c, fallback) {
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback;
}

let fillSnapped = false, strokeSnapped = false;
shapeFill.addEventListener('change', () => { fillSnapped = false; });
shapeFill.addEventListener('input', () => {
  const shape = selectedShape();
  if (!shape) return;
  if (!fillSnapped) { pushHistory(); fillSnapped = true; }
  shape.fill = shapeFill.value;
  draw();
  renderFrameThumb(state.frameIndex);
});
shapeStroke.addEventListener('change', () => { strokeSnapped = false; });
shapeStroke.addEventListener('input', () => {
  const shape = selectedShape();
  if (!shape) return;
  if (!strokeSnapped) { pushHistory(); strokeSnapped = true; }
  shape.stroke = shapeStroke.value;
  draw();
  renderFrameThumb(state.frameIndex);
});
shapeFillNone.addEventListener('click', () => {
  const shape = selectedShape();
  if (!shape) return;
  pushHistory();
  shape.fill = 'transparent';
  draw();
  renderFrameThumb(state.frameIndex);
});

shapeTextMode.addEventListener('change', () => {
  const shape = selectedShape();
  if (!shape) return;
  pushHistory();
  shape.textMode = shapeTextMode.value;
  draw();
  renderFrameThumb(state.frameIndex);
});

/* ---------- GIF export ---------- */

const exportOverlay = document.getElementById('export-overlay');
const exportBar = document.getElementById('export-bar');
const exportStatus = document.getElementById('export-status');

document.getElementById('btn-export-gif').addEventListener('click', async () => {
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

/* ---------- Resize ---------- */

window.addEventListener('resize', () => { renderer.resize(); draw(); });

/* ---------- Go ---------- */
init();
