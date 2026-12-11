// Inter-frame transitions. A transition plays PURELY between the end of one
// frame and the start of the next: during it, no frame's internal animation
// runs. The source frame is shown frozen at its END state, the destination at
// its START state, and only the transition parameter animates.
//
// Each frame carries `transition = { type, duration }` describing how to
// transition INTO it from the previous frame. type 'default' defers to the
// app/preference default; 'none' means an instant cut (no segment).
//
// This module is the single place to add new transition types: add an entry
// to RENDERERS and include its name in model.TRANSITIONS.
import { DEFAULT_TRANSITION_MS } from './model.js';
import { frameRegion, lerpRegion, cameraForRegion } from './camera.js';
import { composeFrame } from './playback.js';
import { drawFlowMarker } from './flow.js';

// Resolve a frame's effective transition against the given defaults.
// defaults = { type, duration } (from preferences). Returns { type, duration }.
export function effectiveTransition(frame, defaults = {}) {
  const t = frame && frame.transition ? frame.transition : { type: 'default', duration: null };
  const type = (!t.type || t.type === 'default') ? (defaults.type || 'none') : t.type;
  let duration = t.duration != null ? t.duration
    : (defaults.duration != null ? defaults.duration : DEFAULT_TRANSITION_MS);
  if (type === 'none') duration = 0;
  return { type, duration: Math.max(0, duration) };
}

// Draw a composed frame (its shapes + flow markers) with a given camera and a
// global alpha multiplier. Shared by the transition renderers.
function drawFrameFrozen(renderer, frame, localMs, camera, alpha) {
  renderer.camera = camera;
  const { shapes, flows } = composeFrame(frame, localMs);
  for (const { shape, alpha: a } of shapes) {
    renderer.drawShape(shape, { alpha: (a == null ? 1 : a) * alpha });
  }
  const scale = renderer.camera.scale;
  const toScreen = (wx, wy) => renderer.worldToScreen(wx, wy);
  for (const { arrow, progress, params } of flows) {
    renderer.ctx.save();
    renderer.ctx.globalAlpha = alpha;
    drawFlowMarker(renderer.ctx, arrow, progress, toScreen, scale, params);
    renderer.ctx.restore();
  }
}

// Renderers map a transition type to a draw function. Each receives:
//   renderer, from (source frame), to (dest frame), t (0..1 eased linearly)
// The source is frozen at its END (localMs = from.duration), the destination
// at its START (localMs = 0).
const RENDERERS = {
  // Cross-dissolve of camera + content: region tweens, source fades out while
  // destination fades in.
  tween(renderer, from, to, t) {
    const rA = frameRegion(from);
    const rB = frameRegion(to);
    const region = lerpRegion(rA, rB, t);
    const cam = cameraForRegion(region, renderer.viewWidth, renderer.viewHeight);
    renderer.clear();
    renderer.drawGrid();
    drawFrameFrozen(renderer, from, from.duration || 0, cam, 1 - t);
    drawFrameFrozen(renderer, to, 0, cam, t);
  },

  // Fade the source out to the background in the first half, then fade the
  // destination in during the second half (no content overlap).
  fade(renderer, from, to, t) {
    renderer.clear();
    renderer.drawGrid();
    if (t < 0.5) {
      const a = 1 - t / 0.5;
      const cam = cameraForRegion(frameRegion(from), renderer.viewWidth, renderer.viewHeight);
      drawFrameFrozen(renderer, from, from.duration || 0, cam, a);
    } else {
      const a = (t - 0.5) / 0.5;
      const cam = cameraForRegion(frameRegion(to), renderer.viewWidth, renderer.viewHeight);
      drawFrameFrozen(renderer, to, 0, cam, a);
    }
  },
};

export function hasTransitionRenderer(type) {
  return Object.prototype.hasOwnProperty.call(RENDERERS, type);
}

// Render a transition between two frames at progress t (0..1).
export function renderTransition(renderer, type, from, to, t) {
  const fn = RENDERERS[type];
  const tc = Math.max(0, Math.min(1, t));
  if (fn) { fn(renderer, from, to, tc); return; }
  // Unknown type -> behave like an instant cut to the destination's start.
  const cam = cameraForRegion(frameRegion(to), renderer.viewWidth, renderer.viewHeight);
  renderer.clear();
  renderer.drawGrid();
  drawFrameFrozen(renderer, to, 0, cam, 1);
}
