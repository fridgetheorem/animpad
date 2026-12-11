// GIF export: samples the timeline and encodes frames with gif.js.
import { Renderer } from './renderer.js';
import { timelineTotal, renderScene } from './playback.js';

let gifLibPromise = null;

// gif.js attaches a global `GIF`. Load it once on demand.
function loadGifLib() {
  if (window.GIF) return Promise.resolve();
  if (gifLibPromise) return gifLibPromise;
  gifLibPromise = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = '/vendor/gif.js';
    el.onload = () => resolve();
    el.onerror = () => reject(new Error('Failed to load gif.js'));
    document.head.appendChild(el);
  });
  return gifLibPromise;
}

// Export the board's timeline to an animated GIF.
// opts: { width, height, fps, onProgress } -> Promise<Blob>
export async function exportGif(board, opts = {}) {
  await loadGifLib();

  const width = opts.width || 800;
  const height = opts.height || 500;
  const fps = opts.fps || 20;
  const onProgress = opts.onProgress || (() => {});

  // Offscreen canvas + renderer. Size it in CSS pixels; force dpr=1 so the
  // backing store matches the GIF dimensions exactly. Each frame's camera is
  // derived from its output region inside renderScene.
  const off = document.createElement('canvas');
  off.style.width = width + 'px';
  off.style.height = height + 'px';
  const renderer = new OffscreenRenderer(off, width, height);
  // Export theme: 'view' follows the user's canvas prefs; else force it.
  if (opts.theme && opts.theme !== 'view') renderer.setThemeOverride(opts.theme);
  const bg = renderer.theme().bg;

  const frames = board.frames;
  const td = opts.transition || {};
  const totalMs = timelineTotal(frames, td);
  const frameCount = Math.max(1, Math.round((totalMs / 1000) * fps));
  const delayMs = Math.round(1000 / fps);

  const gif = new window.GIF({
    workers: 2,
    quality: 10,
    width,
    height,
    workerScript: '/vendor/gif.worker.js',
    background: bg,
  });

  for (let i = 0; i < frameCount; i++) {
    const timeMs = (i / frameCount) * totalMs;
    renderScene(renderer, frames, timeMs, td);
    gif.addFrame(renderer.ctx, { copy: true, delay: delayMs });
    onProgress({ phase: 'render', value: (i + 1) / frameCount });
  }

  return new Promise((resolve, reject) => {
    gif.on('progress', (p) => onProgress({ phase: 'encode', value: p }));
    gif.on('finished', (blob) => resolve(blob));
    gif.on('abort', () => reject(new Error('GIF encoding aborted')));
    gif.render();
  });
}

// A Renderer variant with a fixed-size backing store and dpr locked to 1.
class OffscreenRenderer extends Renderer {
  constructor(canvas, width, height) {
    super(canvas);
    this.fixedW = width;
    this.fixedH = height;
    this.resize();
  }
  resize() {
    this.dpr = 1;
    this.canvas.width = this.fixedW || 800;
    this.canvas.height = this.fixedH || 500;
    this.viewWidth = this.fixedW || 800;
    this.viewHeight = this.fixedH || 500;
  }
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
