// Flow markers that travel along an arrow during playback.
// A frame's local time is a fraction 0..1 of that frame's duration.
// flow.start / flow.duration are also fractions of the frame duration.
import { arrowPointAt } from './renderer.js';

// progress: 0..1 along the arrow for the given frame-local time, or null if
// the marker is not visible yet / already finished (and not looping).
export function flowProgress(flow, frameLocalT) {
  if (!flow || !flow.enabled) return null;
  const start = clamp01(flow.start);
  const dur = Math.max(0.001, flow.duration);
  let rel = (frameLocalT - start) / dur;
  if (flow.loop) {
    if (frameLocalT < start) return null;
    rel = rel % 1;
    if (rel < 0) rel += 1;
    return rel;
  }
  if (rel < 0 || rel > 1) return null;
  return rel;
}

// Draw the flow marker for an arrow shape at the given progress.
// toScreen maps world->screen {x,y}; scale is camera scale.
export function drawFlowMarker(ctx, arrow, progress, toScreen, scale) {
  if (progress == null) return;
  const t = ease(progress);
  const w = arrowPointAt(arrow, t);
  const p = toScreen(w.x, w.y);
  const flow = arrow.flow;
  const size = (flow.size || 10) * scale;

  ctx.save();
  if (flow.kind === 'text') {
    ctx.fillStyle = flow.color;
    ctx.font = `${Math.max(8, size)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(flow.text || '•', p.x, p.y);
  } else if (flow.kind === 'pulse') {
    // Expanding ring + solid core.
    const ringPhase = (progress * 3) % 1;
    ctx.globalAlpha = 1 - ringPhase;
    ctx.strokeStyle = flow.color;
    ctx.lineWidth = Math.max(1, 2 * scale);
    ctx.beginPath();
    ctx.arc(p.x, p.y, size * (0.6 + ringPhase * 1.4), 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = flow.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, size * 0.6, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // dot
    ctx.fillStyle = flow.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function clamp01(v) { return Math.min(1, Math.max(0, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function ease(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
