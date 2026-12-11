// Timeline math + scene composition. Frames play in sequence; each frame is
// independent and plays its own local timeline [0..duration]. No cross-frame
// tweening. Within a frame:
//   - each shape tweens its base state -> shape.anim.end using its curve
//   - effect clips (flow, fade, ...) apply over their [start,end] ms windows
import { drawFlowMarker } from './flow.js';
import { DEFAULT_FRAME_MS, ANIMATABLE, applyCurve } from './model.js';
import { frameRegion, cameraForRegion } from './camera.js';
import { syncArrowBindings } from './renderer.js';
import { effectiveTransition, renderTransition } from './transitions.js';

const frameDur = (f) => f.duration || DEFAULT_FRAME_MS;

// Build the playback timeline as an ordered list of segments. Each frame is a
// 'frame' segment; between consecutive frames an optional 'transition' segment
// is inserted when its effective duration > 0. `defaults` = { type, duration }
// from preferences (how a frame's transition:'default' resolves).
//   segment = { kind:'frame', frameIndex, start, end }
//           | { kind:'transition', fromIndex, toIndex, type, start, end }
export function buildSegments(frames, defaults = {}) {
  const segs = [];
  let t = 0;
  for (let i = 0; i < frames.length; i++) {
    if (i > 0) {
      const tr = effectiveTransition(frames[i], defaults);
      if (tr.duration > 0 && tr.type !== 'none') {
        segs.push({ kind: 'transition', fromIndex: i - 1, toIndex: i, type: tr.type,
          start: t, end: t + tr.duration });
        t += tr.duration;
      }
    }
    const d = frameDur(frames[i]);
    segs.push({ kind: 'frame', frameIndex: i, start: t, end: t + d });
    t += d;
  }
  return segs;
}

// Total length = sum of every frame's duration plus every active transition.
export function timelineTotal(frames, defaults = {}) {
  const segs = buildSegments(frames, defaults);
  return segs.length ? segs[segs.length - 1].end : DEFAULT_FRAME_MS;
}

// Start time (ms) of each frame segment, length = frames.length + 1 (last =
// total). Used by the editor's per-frame playhead mapping.
export function frameOffsets(frames, defaults = {}) {
  const segs = buildSegments(frames, defaults);
  const offs = [];
  for (const s of segs) if (s.kind === 'frame') offs.push(s.start);
  offs.push(timelineTotal(frames, defaults));
  return offs;
}

// Resolve a global time (ms) to a segment descriptor.
// For a frame segment: { kind:'frame', frameIndex, localMs, localT }.
// For a transition:    { kind:'transition', fromIndex, toIndex, type, t }.
export function resolveTime(frames, timeMs, defaults = {}) {
  const segs = buildSegments(frames, defaults);
  const total = segs.length ? segs[segs.length - 1].end : 0;
  const time = Math.max(0, Math.min(total, timeMs));
  let seg = segs[0];
  for (const s of segs) { if (time >= s.start && time < s.end) { seg = s; break; } seg = s; }
  if (seg.kind === 'transition') {
    const span = seg.end - seg.start || 1;
    return { kind: 'transition', fromIndex: seg.fromIndex, toIndex: seg.toIndex,
      type: seg.type, t: (time - seg.start) / span,
      // Expose the destination frame so the editor can keep its highlight sane.
      frameIndex: seg.toIndex };
  }
  const dur = frameDur(frames[seg.frameIndex]);
  const localMs = time - seg.start;
  return { kind: 'frame', frameIndex: seg.frameIndex, localMs,
    localT: dur > 0 ? Math.min(1, localMs / dur) : 0 };
}

// Compute a shape's state at frame-local progress t (0..1): base -> anim.end.
export function shapeAtT(shape, t) {
  if (!shape.anim || !shape.anim.enabled) return shape;
  const end = shape.anim.end || {};
  const keys = Object.keys(end).filter((k) => ANIMATABLE.includes(k));
  if (!keys.length) return shape;
  const e = applyCurve(shape.anim.curve, t);
  const out = { ...shape };
  for (const k of keys) {
    if (typeof shape[k] === 'number' && typeof end[k] === 'number') {
      out[k] = shape[k] + (end[k] - shape[k]) * e;
    }
  }
  return out;
}

// Progress 0..1 of a clip at frame-local ms, or null if outside its window.
function clipProgress(clip, localMs) {
  if (localMs < clip.start || localMs > clip.end) return null;
  const span = clip.end - clip.start;
  return span > 0 ? (localMs - clip.start) / span : 1;
}

// Build the drawable scene for a frame at local time. Returns:
//   shapes: [{ shape, alpha }]   flows: [{ arrow, progress, params }]
export function composeFrame(frame, localMs) {
  const dur = frameDur(frame);
  const t = dur > 0 ? Math.min(1, localMs / dur) : 0;

  syncArrowBindings(frame.shapes);

  // Tween each shape to its end state, keyed by id for clip lookup.
  const tweened = new Map();
  const shapes = [];
  for (const s of frame.shapes) {
    const st = shapeAtT(s, t);
    tweened.set(s.id, st);
    shapes.push({ shape: st, alpha: 1 });
  }

  // Apply clips. 'fade' changes alpha; 'flow' emits a marker.
  const flows = [];
  for (const clip of frame.clips || []) {
    const prog = clipProgress(clip, localMs);
    if (prog == null) continue;
    const entry = shapes.find((e) => e.shape.id === clip.shapeId);
    if (!entry) continue;
    if (clip.type === 'fade') {
      const { from = 0, to = 1 } = clip.params;
      entry.alpha = from + (to - from) * prog;
    } else if (clip.type === 'flow' && entry.shape.type === 'arrow') {
      flows.push({ arrow: entry.shape, progress: clip.params.loop ? (prog * 1) : prog, params: clip.params });
    }
  }
  return { shapes, flows };
}

// Camera for a global time. During a transition the camera is handled by the
// transition renderer; here we return the destination frame's camera as a
// reasonable fallback for callers that need a single camera.
export function cameraAtTime(frames, timeMs, viewW, viewH, defaults = {}) {
  const r = resolveTime(frames, timeMs, defaults);
  const idx = r.kind === 'transition' ? r.toIndex : r.frameIndex;
  return cameraForRegion(frameRegion(frames[idx]), viewW, viewH);
}

// Render the scene at a global time with a Renderer instance. Handles both
// frame segments (compose + draw) and transition segments (delegated).
export function renderScene(renderer, frames, timeMs, defaults = {}) {
  const r = resolveTime(frames, timeMs, defaults);
  if (r.kind === 'transition') {
    renderTransition(renderer, r.type, frames[r.fromIndex], frames[r.toIndex], r.t);
    return;
  }
  const frame = frames[r.frameIndex];
  const { shapes, flows } = composeFrame(frame, r.localMs);
  renderer.camera = cameraForRegion(frameRegion(frame), renderer.viewWidth, renderer.viewHeight);
  renderer.clear();
  renderer.drawGrid();
  for (const { shape, alpha } of shapes) renderer.drawShape(shape, { alpha });
  const scale = renderer.camera.scale;
  const toScreen = (wx, wy) => renderer.worldToScreen(wx, wy);
  for (const { arrow, progress, params } of flows) {
    drawFlowMarker(renderer.ctx, arrow, progress, toScreen, scale, params);
  }
}
