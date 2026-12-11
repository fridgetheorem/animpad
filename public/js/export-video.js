// Video export via MediaRecorder on a canvas stream. Browsers reliably
// produce WebM; some (Safari) produce MP4. We pick the best supported MIME
// and label the download accordingly. This records in real time.
import { Renderer } from './renderer.js';
import { timelineTotal, renderScene } from './playback.js';

// Preferred MIME types, best-effort MP4 first then WebM.
const CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

export function videoSupported() {
  return typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';
}

function pickMime() {
  for (const m of CANDIDATES) {
    if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

// Record the full timeline to a video Blob.
// opts: { width, height, fps, onProgress } -> Promise<{ blob, ext }>
export async function exportVideo(board, opts = {}) {
  if (!videoSupported()) throw new Error('Video capture not supported in this browser');
  const width = opts.width || 800;
  const height = opts.height || 500;
  const fps = opts.fps || 30;
  const onProgress = opts.onProgress || (() => {});

  const off = document.createElement('canvas');
  off.style.width = width + 'px';
  off.style.height = height + 'px';
  const renderer = new OffscreenRenderer(off, width, height);
  // Export theme: 'view' follows the user's canvas prefs; else force it.
  if (opts.theme && opts.theme !== 'view') renderer.setThemeOverride(opts.theme);

  const frames = board.frames;
  const td = opts.transition || {};
  const totalMs = timelineTotal(frames, td);

  const mime = pickMime();
  const stream = off.captureStream(fps);
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

  const started = performance.now();
  rec.start();

  // Drive the animation in real time; MediaRecorder samples the canvas.
  await new Promise((resolve) => {
    function tick(now) {
      const t = now - started;
      if (t >= totalMs) { renderScene(renderer, frames, totalMs - 1, td); resolve(); return; }
      renderScene(renderer, frames, t, td);
      onProgress({ phase: 'record', value: t / totalMs });
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });

  return new Promise((resolve) => {
    rec.onstop = () => {
      const type = mime || 'video/webm';
      const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm';
      resolve({ blob: new Blob(chunks, { type }), ext });
    };
    rec.stop();
  });
}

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
