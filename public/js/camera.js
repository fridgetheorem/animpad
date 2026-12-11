// Camera regions: each frame defines (or auto-fits) a world-space output
// region. During playback the region tweens between frames; the region is
// then fit into the viewport (letterbox, preserving aspect) to yield the
// camera {x, y, scale} the renderer uses.
import { shapeBounds } from './renderer.js';
import { DEFAULT_MARGIN } from './model.js';

// A sensible fallback region when a frame has no content and no explicit region.
const FALLBACK = { x: -400, y: -250, w: 800, h: 500 };

// The effective output region for a frame: explicit region if set, else the
// bounding box of its shapes expanded by the frame's margin.
export function frameRegion(frame) {
  if (frame.region) return { ...frame.region };
  const margin = typeof frame.margin === 'number' ? frame.margin : DEFAULT_MARGIN;
  const b = contentBounds(frame.shapes);
  if (!b) return { ...FALLBACK };
  return {
    x: b.x - margin,
    y: b.y - margin,
    w: b.w + margin * 2,
    h: b.h + margin * 2,
  };
}

function contentBounds(shapes) {
  if (!shapes.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    const b = shapeBounds(s);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  // Guard against a zero-size region (e.g. a single point/line).
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  return { x: minX, y: minY, w, h };
}

function lerp(a, b, t) { return a + (b - a) * t; }

// Interpolate two regions. We tween center + size so a pan+zoom reads smoothly.
export function lerpRegion(a, b, t) {
  const acx = a.x + a.w / 2, acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
  const cx = lerp(acx, bcx, t), cy = lerp(acy, bcy, t);
  const w = lerp(a.w, b.w, t), h = lerp(a.h, b.h, t);
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

// Fit a world region into a viewport (viewW x viewH, in CSS px), preserving
// aspect ratio (letterbox). Returns a camera {x, y, scale} where
// screen = (world - {x,y}) * scale, matching Renderer's transform.
// Handle positions (world coords) for an explicit region rectangle: four
// corners plus four edge midpoints for resizing. Each has { x, y, kind }.
export function regionHandles(region) {
  const { x, y, w, h } = region;
  const mx = x + w / 2, my = y + h / 2;
  return [
    { x, y, kind: 'nw' },
    { x: mx, y, kind: 'n' },
    { x: x + w, y, kind: 'ne' },
    { x: x + w, y: my, kind: 'e' },
    { x: x + w, y: y + h, kind: 'se' },
    { x: mx, y: y + h, kind: 's' },
    { x, y: y + h, kind: 'sw' },
    { x, y: my, kind: 'w' },
  ];
}

// Resize a region by dragging the given handle to a world point. Returns a
// new normalized region (positive w/h, minimum size enforced).
export function resizeRegionByHandle(region, kind, wx, wy) {
  let { x, y, w, h } = region;
  let x0 = x, y0 = y, x1 = x + w, y1 = y + h;
  if (kind.includes('w')) x0 = wx;
  if (kind.includes('e')) x1 = wx;
  if (kind.includes('n')) y0 = wy;
  if (kind.includes('s')) y1 = wy;
  const nx = Math.min(x0, x1), ny = Math.min(y0, y1);
  return {
    x: nx,
    y: ny,
    w: Math.max(10, Math.abs(x1 - x0)),
    h: Math.max(10, Math.abs(y1 - y0)),
  };
}

export function cameraForRegion(region, viewW, viewH) {
  const scale = Math.min(viewW / region.w, viewH / region.h);
  // Center the region within the viewport.
  const rcx = region.x + region.w / 2;
  const rcy = region.y + region.h / 2;
  // World point that should map to the viewport center:
  //   viewCenter = (worldCenter - cam) * scale  =>  cam = worldCenter - viewCenter/scale
  return {
    scale,
    x: rcx - (viewW / 2) / scale,
    y: rcy - (viewH / 2) / scale,
  };
}
