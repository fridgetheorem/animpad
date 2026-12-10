// Timeline math + scene composition. Frames play in sequence; each frame is
// independent and plays its own local timeline [0..duration]. No cross-frame
// tweening. Within a frame:
//   - each shape tweens its base state -> shape.anim.end using its curve
//   - effect clips (flow, fade, ...) apply over their [start,end] ms windows
import { drawFlowMarker } from './flow.js';
import { DEFAULT_FRAME_MS, ANIMATABLE, applyCurve } from './model.js';
import { frameRegion, cameraForRegion } from './camera.js';
import { syncArrowBindings } from './renderer.js';

const frameDur = (f) => f.duration || DEFAULT_FRAME_MS;

// Total length = sum of every frame's duration (each plays fully, in order).
export function timelineTotal(frames) {
  return frames.reduce((a, f) => a + frameDur(f), 0) || DEFAULT_FRAME_MS;
}

// Start time (ms) of each frame, length = frames.length + 1 (last = total).
export function frameOffsets(frames) {
  const offs = [0];
  for (const f of frames) offs.push(offs[offs.length - 1] + frameDur(f));
  return offs;
}

// Resolve a global time (ms) to { frameIndex, localMs, localT }.
export function resolveTime(frames, timeMs) {
  const offs = frameOffsets(frames);
  const total = offs[offs.length - 1];
  const t = Math.max(0, Math.min(total, timeMs));
  let i = 0;
  while (i < frames.length - 1 && t >= offs[i + 1]) i++;
  const localMs = t - offs[i];
  const dur = frameDur(frames[i]);
  return { frameIndex: i, localMs, localT: dur > 0 ? Math.min(1, localMs / dur) : 0 };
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

// Camera for a frame (region fit to viewport). Per-frame, no cross tween.
export function cameraAtTime(frames, timeMs, viewW, viewH) {
  const { frameIndex } = resolveTime(frames, timeMs);
  return cameraForRegion(frameRegion(frames[frameIndex]), viewW, viewH);
}

// Render the scene at a global time with a Renderer instance.
export function renderScene(renderer, frames, timeMs) {
  const { frameIndex, localMs } = resolveTime(frames, timeMs);
  const frame = frames[frameIndex];
  const { shapes, flows } = composeFrame(frame, localMs);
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
