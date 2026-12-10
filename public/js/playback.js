// Timeline math + scene composition shared by live playback, the scrubber,
// and GIF export. Per-frame durations drive the global timeline.
import { flowProgress, drawFlowMarker } from './flow.js';
import { DEFAULT_FRAME_MS } from './model.js';
import { frameRegion, lerpRegion, cameraForRegion } from './camera.js';
import { syncArrowBindings } from './renderer.js';

function easeInOut(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
function lerp(a, b, t) { return a + (b - a) * t; }

// Total animation length in ms. Each frame's duration is the time spent
// transitioning FROM that frame TO the next. The last frame's duration is
// still used as a hold tail so single-segment loops read cleanly.
export function timelineTotal(frames) {
  if (frames.length <= 1) return frames[0]?.duration || DEFAULT_FRAME_MS;
  let total = 0;
  for (let i = 0; i < frames.length - 1; i++) {
    total += frames[i].duration || DEFAULT_FRAME_MS;
  }
  return total;
}

// Cumulative start time (ms) of each segment boundary, length = frames.length.
export function segmentOffsets(frames) {
  const offs = [0];
  for (let i = 0; i < frames.length - 1; i++) {
    offs.push(offs[i] + (frames[i].duration || DEFAULT_FRAME_MS));
  }
  return offs;
}

// Resolve a global time (ms) to { segIndex, localT (0..1) }.
export function resolveTime(frames, timeMs) {
  if (frames.length <= 1) return { segIndex: 0, localT: 0 };
  const offs = segmentOffsets(frames);
  const total = offs[offs.length - 1];
  const t = Math.max(0, Math.min(total, timeMs));
  let seg = 0;
  while (seg < frames.length - 2 && t >= offs[seg + 1]) seg++;
  const segDur = frames[seg].duration || DEFAULT_FRAME_MS;
  const localT = segDur > 0 ? (t - offs[seg]) / segDur : 0;
  return { segIndex: seg, localT: Math.max(0, Math.min(1, localT)) };
}

// Build the list of drawable shapes (interpolated) for a segment at localT,
// each tagged with an alpha. Flow markers are returned separately so callers
// can draw them above shapes.
export function composeScene(frames, segIndex, localT) {
  const frameA = frames[segIndex];
  const frameB = frames[Math.min(frames.length - 1, segIndex + 1)];
  // Resolve bound arrow endpoints so tweening uses up-to-date positions.
  syncArrowBindings(frameA.shapes);
  if (frameB !== frameA) syncArrowBindings(frameB.shapes);
  const t = easeInOut(localT);
  const shapes = [];
  const flows = [];

  if (frameB === frameA) {
    for (const s of frameA.shapes) {
      shapes.push({ shape: s, alpha: 1 });
      if (s.type === 'arrow') collectFlow(flows, s, localT);
    }
    return { shapes, flows };
  }

  const bById = new Map(frameB.shapes.map((s) => [s.id, s]));
  const aIds = new Set(frameA.shapes.map((s) => s.id));

  for (const a of frameA.shapes) {
    const b = bById.get(a.id);
    if (b) {
      const interp = {
        ...a,
        x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t),
        w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t),
        x2: lerp(a.x2, b.x2, t), y2: lerp(a.y2, b.y2, t),
      };
      shapes.push({ shape: interp, alpha: 1 });
      if (interp.type === 'arrow') collectFlow(flows, interp, localT);
    } else {
      shapes.push({ shape: a, alpha: 1 - t });
    }
  }
  for (const b of frameB.shapes) {
    if (!aIds.has(b.id)) shapes.push({ shape: b, alpha: t });
  }
  return { shapes, flows };
}

function collectFlow(flows, arrow, localT) {
  const prog = flowProgress(arrow.flow, localT);
  if (prog != null) flows.push({ arrow, progress: prog });
}

// The tweened output region at a global time, plus a camera fit to a viewport.
export function cameraAtTime(frames, timeMs, viewW, viewH) {
  const { segIndex, localT } = resolveTime(frames, timeMs);
  const frameA = frames[segIndex];
  const frameB = frames[Math.min(frames.length - 1, segIndex + 1)];
  const regA = frameRegion(frameA);
  const regB = frameRegion(frameB);
  const region = frameB === frameA ? regA : lerpRegion(regA, regB, easeInOut(localT));
  return cameraForRegion(region, viewW, viewH);
}

// Render a composed scene with a Renderer instance (its camera/canvas).
// The camera is derived from the tweened frame regions so playback, scrub,
// and export all frame their output the same way.
export function renderScene(renderer, frames, timeMs) {
  const { segIndex, localT } = resolveTime(frames, timeMs);
  const { shapes, flows } = composeScene(frames, segIndex, localT);
  renderer.camera = cameraAtTime(frames, timeMs, renderer.viewWidth, renderer.viewHeight);
  renderer.clear();
  renderer.drawGrid();
  for (const { shape, alpha } of shapes) renderer.drawShape(shape, { alpha });
  const scale = renderer.camera.scale;
  const toScreen = (wx, wy) => renderer.worldToScreen(wx, wy);
  for (const { arrow, progress } of flows) {
    drawFlowMarker(renderer.ctx, arrow, progress, toScreen, scale);
  }
}
