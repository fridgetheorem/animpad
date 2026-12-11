// Canvas renderer with an infinite-canvas camera (pan + zoom).
// Camera maps world coordinates to screen: screen = (world - offset) * scale.
import { parseMarkdown, blockScale } from './markdown.js';
import { canvasTheme, CANVAS_THEMES } from './settings.js';

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.camera = { x: 0, y: 0, scale: 1 }; // x,y = world point at top-left of screen
    this.dpr = window.devicePixelRatio || 1;
    this.themeOverride = null; // force a theme (e.g. during export); null = follow prefs
    this.resize();
  }

  // Force a specific canvas theme by name ('light'|'dark'), or null to follow
  // the user's canvas-theme preference.
  setThemeOverride(name) {
    this.themeOverride = name && CANVAS_THEMES[name] ? name : null;
  }

  theme() {
    return this.themeOverride ? CANVAS_THEMES[this.themeOverride] : canvasTheme();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
    this.viewWidth = rect.width;
    this.viewHeight = rect.height;
  }

  // Coordinate transforms
  worldToScreen(wx, wy) {
    return {
      x: (wx - this.camera.x) * this.camera.scale,
      y: (wy - this.camera.y) * this.camera.scale,
    };
  }
  screenToWorld(sx, sy) {
    return {
      x: sx / this.camera.scale + this.camera.x,
      y: sy / this.camera.scale + this.camera.y,
    };
  }

  // Zoom around a screen anchor point so content under cursor stays put.
  zoomAt(screenX, screenY, factor) {
    const before = this.screenToWorld(screenX, screenY);
    const next = Math.min(5, Math.max(0.1, this.camera.scale * factor));
    this.camera.scale = next;
    const after = this.screenToWorld(screenX, screenY);
    this.camera.x += before.x - after.x;
    this.camera.y += before.y - after.y;
  }

  panBy(dxScreen, dyScreen) {
    this.camera.x -= dxScreen / this.camera.scale;
    this.camera.y -= dyScreen / this.camera.scale;
  }

  clear() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.theme().bg;
    ctx.fillRect(0, 0, this.viewWidth, this.viewHeight);
  }

  drawGrid() {
    const ctx = this.ctx;
    const { scale } = this.camera;
    const spacing = 40 * scale;
    if (spacing < 6) return; // too dense, skip
    const originX = -this.camera.x * scale;
    const originY = -this.camera.y * scale;
    let startX = originX % spacing;
    let startY = originY % spacing;
    ctx.strokeStyle = this.theme().grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x < this.viewWidth; x += spacing) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, this.viewHeight);
    }
    for (let y = startY; y < this.viewHeight; y += spacing) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(this.viewWidth, Math.round(y) + 0.5);
    }
    ctx.stroke();
  }

  drawShape(s, opts = {}) {
    const ctx = this.ctx;
    const p = this.worldToScreen(s.x, s.y);
    const scale = this.camera.scale;
    const w = s.w * scale;
    const h = s.h * scale;

    ctx.save();
    if (opts.alpha != null) ctx.globalAlpha = opts.alpha;

    if (s.type === 'arrow') {
      this.drawArrow(s);
      ctx.restore();
      return;
    }

    if (s.type === 'image') {
      const img = getImage(s.src);
      if (img && img.complete && img.naturalWidth) {
        ctx.drawImage(img, p.x, p.y, w, h);
      } else {
        // Placeholder box while the image decodes.
        ctx.fillStyle = '#e8e8e4';
        ctx.fillRect(p.x, p.y, w, h);
        ctx.strokeStyle = '#bbb';
        ctx.lineWidth = 1;
        ctx.strokeRect(p.x, p.y, w, h);
      }
      ctx.restore();
      return;
    }

    ctx.fillStyle = s.fill;
    ctx.strokeStyle = s.stroke;
    ctx.lineWidth = Math.max(1, 2 * scale);

    if (s.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(p.x + w / 2, p.y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
      if (s.fill !== 'transparent') ctx.fill();
      ctx.stroke();
    } else if (s.type === 'text') {
      // text has no box fill
    } else {
      // note + rect
      roundRect(ctx, p.x, p.y, w, h, 8 * scale);
      if (s.fill !== 'transparent') ctx.fill();
      ctx.stroke();
    }

    // Text content: plain (wrapped) or markdown (styled runs). Text color
    // contrasts with whatever sits behind it: the shape's own fill when it has
    // one, otherwise the canvas background.
    if (s.text) {
      ctx.textBaseline = 'top';
      const bg = (s.fill && s.fill !== 'transparent') ? s.fill : this.theme().bg;
      const { text: textColor, head: headColor } = contrastText(bg);
      // Circular/elliptical shapes read best when text is centered within the
      // box rather than anchored at the top-left corner.
      const centered = s.type === 'ellipse';
      if (s.textMode === 'markdown') {
        const x = p.x + 8 * scale, y = p.y + 8 * scale;
        const maxW = w - 16 * scale;
        drawMarkdown(ctx, s.text, x, y, maxW, scale, textColor, headColor, centered
          ? { cx: p.x + w / 2, cy: p.y + h / 2, maxH: h - 16 * scale } : null);
      } else {
        ctx.fillStyle = textColor;
        ctx.font = `${14 * scale}px system-ui, sans-serif`;
        const maxW = w - 16 * scale;
        if (centered) {
          ctx.textAlign = 'center';
          const lines = wrapLines(ctx, s.text, maxW);
          const lh = 18 * scale;
          let yy = p.y + h / 2 - (lines.length - 1) * lh / 2;
          ctx.textBaseline = 'middle';
          for (const line of lines) { ctx.fillText(line, p.x + w / 2, yy); yy += lh; }
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
        } else {
          wrapText(ctx, s.text, p.x + 8 * scale, p.y + 8 * scale, maxW, 18 * scale);
        }
      }
    }

    ctx.restore();
  }

  drawArrow(s) {
    const ctx = this.ctx;
    const a = this.worldToScreen(s.x, s.y);
    const b = this.worldToScreen(s.x2, s.y2);
    ctx.strokeStyle = s.stroke;
    ctx.fillStyle = s.stroke;
    ctx.lineWidth = Math.max(1, 2 * this.camera.scale);

    // Draw straight or quadratic-curved shaft.
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    if (s.curve) {
      const cp = arrowControlPoint(s);
      const c = this.worldToScreen(cp.x, cp.y);
      ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
    } else {
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // Arrowhead aligned to the tangent near the tip.
    const near = arrowPointAt(s, 0.97);
    const nearS = this.worldToScreen(near.x, near.y);
    const angle = Math.atan2(b.y - nearS.y, b.x - nearS.x);
    const head = 10 * this.camera.scale + 4;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - head * Math.cos(angle - Math.PI / 7), b.y - head * Math.sin(angle - Math.PI / 7));
    ctx.lineTo(b.x - head * Math.cos(angle + Math.PI / 7), b.y - head * Math.sin(angle + Math.PI / 7));
    ctx.closePath();
    ctx.fill();
  }

  // Selection chrome. Arrows get endpoint + curve handles; other shapes get
  // a dashed box with corner resize handles.
  drawSelection(s) {
    const ctx = this.ctx;
    if (s.type === 'arrow') {
      this.drawHandles(arrowHandles(s).map((h) => this.worldToScreen(h.x, h.y)),
        arrowHandles(s).map((h) => h.kind));
      return;
    }
    const b = shapeBounds(s);
    const p = this.worldToScreen(b.x, b.y);
    const w = b.w * this.camera.scale;
    const h = b.h * this.camera.scale;
    ctx.save();
    ctx.strokeStyle = '#5b8cff';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(p.x - 3, p.y - 3, w + 6, h + 6);
    ctx.restore();
    const corners = boxHandles(s).map((hp) => this.worldToScreen(hp.x, hp.y));
    this.drawHandles(corners, boxHandles(s).map((hp) => hp.kind));
  }

  // Draw small square/round handles at the given screen points.
  drawHandles(points, kinds = []) {
    const ctx = this.ctx;
    ctx.save();
    points.forEach((p, i) => {
      const kind = kinds[i] || 'square';
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#5b8cff';
      ctx.lineWidth = 1.5;
      if (kind === 'curve') {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffe9a8';
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(p.x - 4, p.y - 4, 8, 8);
        ctx.strokeRect(p.x - 4, p.y - 4, 8, 8);
      }
    });
    ctx.restore();
  }
}

export function shapeBounds(s) {
  if (s.type === 'arrow') {
    const c = arrowControlPoint(s);
    const xs = [s.x, s.x2, c.x];
    const ys = [s.y, s.y2, c.y];
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  return { x: s.x, y: s.y, w: s.w, h: s.h };
}

// Bezier control point for a (possibly curved) arrow, in world coords.
// `curve` is a signed perpendicular offset from the chord midpoint.
export function arrowControlPoint(s) {
  const mx = (s.x + s.x2) / 2;
  const my = (s.y + s.y2) / 2;
  const dx = s.x2 - s.x, dy = s.y2 - s.y;
  const len = Math.hypot(dx, dy) || 1;
  // Perpendicular unit vector.
  const px = -dy / len, py = dx / len;
  const k = s.curve || 0;
  return { x: mx + px * k, y: my + py * k };
}

// Point on the arrow at parameter t (0..1). Straight line when curve is 0,
// quadratic bezier otherwise. Uses the actual control point so the flow
// marker and the drawn curve agree exactly.
export function arrowPointAt(s, t) {
  if (!s.curve) {
    return { x: s.x + (s.x2 - s.x) * t, y: s.y + (s.y2 - s.y) * t };
  }
  const c = arrowControlPoint(s);
  const mt = 1 - t;
  return {
    x: mt * mt * s.x + 2 * mt * t * c.x + t * t * s.x2,
    y: mt * mt * s.y + 2 * mt * t * c.y + t * t * s.y2,
  };
}

// Handle positions in world coords. Each has { x, y, kind }.
// Arrow: tail (start), tip (end), curve (control-point midpoint handle).
export function arrowHandles(s) {
  const mid = arrowPointAt(s, 0.5);
  return [
    { x: s.x, y: s.y, kind: 'tail' },
    { x: s.x2, y: s.y2, kind: 'tip' },
    { x: mid.x, y: mid.y, kind: 'curve' },
  ];
}

// Box shapes: four corners for resizing.
export function boxHandles(s) {
  return [
    { x: s.x, y: s.y, kind: 'nw' },
    { x: s.x + s.w, y: s.y, kind: 'ne' },
    { x: s.x + s.w, y: s.y + s.h, kind: 'se' },
    { x: s.x, y: s.y + s.h, kind: 'sw' },
  ];
}

// Anchor points on a box-like shape that arrows can snap/bind to:
// center + four edge midpoints. Keyed by 'c','n','e','s','w'.
export function shapeAnchors(s) {
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
  return {
    c: { x: cx, y: cy },
    n: { x: cx, y: s.y },
    s: { x: cx, y: s.y + s.h },
    w: { x: s.x, y: cy },
    e: { x: s.x + s.w, y: cy },
  };
}

// Image cache keyed by src (data URL). Decoding is async; when an image
// finishes loading it calls the registered onImageLoad so the app repaints.
const imageCache = new Map();
let onImageLoad = null;
export function setImageLoadCallback(fn) { onImageLoad = fn; }

function getImage(src) {
  if (!src) return null;
  let img = imageCache.get(src);
  if (!img) {
    img = new Image();
    img.onload = () => { if (onImageLoad) onImageLoad(); };
    img.src = src;
    imageCache.set(src, img);
  }
  return img;
}

// Update every bound arrow's endpoints from its target anchors, in place.
// Call before rendering/hit-testing a frame so bindings stay in sync.
export function syncArrowBindings(shapes) {
  const byId = new Map(shapes.map((s) => [s.id, s]));
  for (const s of shapes) {
    if (s.type !== 'arrow') continue;
    if (s.startBind) {
      const t = byId.get(s.startBind.shapeId);
      if (t) { const a = shapeAnchors(t)[s.startBind.anchor]; s.x = a.x; s.y = a.y; }
      else s.startBind = null; // target gone
    }
    if (s.endBind) {
      const t = byId.get(s.endBind.shapeId);
      if (t) { const a = shapeAnchors(t)[s.endBind.anchor]; s.x2 = a.x; s.y2 = a.y; }
      else s.endBind = null;
    }
  }
}

// Pick readable text colors for a given background color. Uses relative
// luminance (WCAG) to decide dark-on-light vs light-on-dark. Returns the body
// `text` color and a slightly stronger `head` color for markdown headings.
export function contrastText(bg) {
  const rgb = parseColor(bg);
  const lum = rgb ? relLuminance(rgb) : 1;
  // Threshold ~0.5 reads well for the mid-tone fills this app uses.
  return lum > 0.5
    ? { text: '#222222', head: '#111111' }
    : { text: '#f4f4f6', head: '#ffffff' };
}

// Parse #rgb/#rrggbb and rgb()/rgba() into {r,g,b} (0..255). Returns null for
// 'transparent' or anything unrecognized.
function parseColor(c) {
  if (!c || c === 'transparent') return null;
  const s = String(c).trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) {
    const h = m[1];
    return { r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16), b: parseInt(h[2] + h[2], 16) };
  }
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const h = m[1];
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const parts = m[1].split(',').map((v) => parseFloat(v));
    if (parts.length >= 3) return { r: parts[0], g: parts[1], b: parts[2] };
  }
  return null;
}

// WCAG relative luminance, 0 (black) .. 1 (white).
function relLuminance({ r, g, b }) {
  const lin = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  for (const line of wrapLines(ctx, text, maxWidth)) {
    ctx.fillText(line, x, y);
    y += lineHeight;
  }
}

// Break text into display lines that each fit within maxWidth.
function wrapLines(ctx, text, maxWidth) {
  const out = [];
  for (const paragraph of String(text).split('\n')) {
    const words = paragraph.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out;
}

// Draw markdown as styled, wrapped runs. Supports headings, bullets, and
// inline bold/italic/code. Approximate but consistent with the editor.
// textColor/headColor theme the body and heading text. When `center` is
// given ({ cx, cy, maxH }) the block is centered in the box.
function drawMarkdown(ctx, src, x, y, maxWidth, scale, textColor = '#222', headColor = '#111', center = null) {
  const base = 14 * scale;
  const blocks = parseMarkdown(src);
  // Light body text implies a dark background: use a lighter code accent so
  // inline code stays legible either way.
  const codeColor = headColor === '#ffffff' ? '#ff8fb0' : '#b1004b';

  // Lay a block's runs into positioned words, wrapping within maxWidth.
  // Returns { lines: [{ words:[{text,font,color,width}], width }], lineH, indent }.
  function layoutBlock(block) {
    const bs = blockScale(block.kind);
    const size = base * bs;
    const lineH = size * 1.3;
    const indent = block.kind === 'li' ? 14 * scale : 0;
    const lines = [{ words: [], width: 0 }];
    for (const run of block.runs) {
      const weight = run.bold ? '600 ' : '';
      const style = run.italic ? 'italic ' : '';
      const font = `${style}${weight}${size}px ${run.code ? 'monospace' : 'system-ui, sans-serif'}`;
      const color = run.code ? codeColor : (block.kind[0] === 'h' ? headColor : textColor);
      ctx.font = font;
      for (const word of run.text.split(/(\s+)/)) {
        if (word === '') continue;
        const wWidth = ctx.measureText(word).width;
        const cur = lines[lines.length - 1];
        if (cur.width + wWidth > maxWidth && cur.width > 0) {
          lines.push({ words: [], width: 0 });
        }
        const line = lines[lines.length - 1];
        line.words.push({ text: word, font, color, width: wWidth });
        line.width += wWidth;
      }
    }
    return { lines, lineH, indent, kind: block.kind, size };
  }

  const laid = blocks.map(layoutBlock);
  const totalH = laid.reduce((a, b) => a + b.lines.length * b.lineH, 0);
  let cy = center ? center.cy - totalH / 2 : y;
  // When centered text is taller than the box, anchor it to the top so the
  // opening lines stay visible instead of spilling above the shape.
  if (center && center.maxH != null && totalH > center.maxH) {
    cy = center.cy - center.maxH / 2;
  }

  for (const b of laid) {
    for (let li = 0; li < b.lines.length; li++) {
      const line = b.lines[li];
      let cx;
      if (center) cx = center.cx - line.width / 2;
      else cx = x + b.indent;
      // Bullet marker on the first line of a list item.
      if (b.kind === 'li' && li === 0 && !center) {
        ctx.fillStyle = textColor;
        ctx.font = `${b.size}px system-ui, sans-serif`;
        ctx.fillText('\u2022', x, cy);
      }
      for (const word of line.words) {
        ctx.font = word.font;
        ctx.fillStyle = word.color;
        ctx.fillText(word.text, cx, cy);
        cx += word.width;
      }
      cy += b.lineH;
    }
  }
}
