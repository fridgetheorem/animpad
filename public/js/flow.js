// Flow markers that travel along an arrow. The clip timeline decides when a
// marker is visible; this module just draws it at a given progress (0..1).
import { arrowPointAt } from './renderer.js';

// Draw the flow marker for an arrow at progress 0..1 along its path.
// params = clip params { kind, text, color, size, loop }.
// toScreen maps world->screen {x,y}; scale is camera scale.
export function drawFlowMarker(ctx, arrow, progress, toScreen, scale, params) {
  if (progress == null) return;
  const f = params || {};
  const t = ease(progress);
  const w = arrowPointAt(arrow, t);
  const p = toScreen(w.x, w.y);
  const color = f.color || '#e5484d';
  const size = (f.size || 10) * scale;

  ctx.save();
  if (f.kind === 'text') {
    ctx.fillStyle = color;
    ctx.font = `${Math.max(8, size)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(f.text || '\u2022', p.x, p.y);
  } else if (f.kind === 'pulse') {
    const ringPhase = (progress * 3) % 1;
    ctx.globalAlpha = 1 - ringPhase;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, 2 * scale);
    ctx.beginPath();
    ctx.arc(p.x, p.y, size * (0.6 + ringPhase * 1.4), 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, size * 0.6, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function ease(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
