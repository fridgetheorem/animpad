// User preferences, persisted to localStorage. Preferences are app-wide
// (not per-board) and drive optional/visual features. Future optional
// features can be added to DEFAULTS and surfaced in the settings pane.
import { DEFAULT_PALETTE } from './color-picker.js';

const KEY = 'animpad:prefs';

export const DEFAULTS = {
  canvasTheme: 'light',   // 'light' | 'dark' canvas background
  exportTheme: 'view',    // 'view' | 'light' | 'dark' theme for GIF/MP4 export
  autosave: true,         // debounced autosave of the current board
  snapping: true,         // align/size snapping while dragging shapes
  newFrameMode: 'duplicate', // 'duplicate' | 'empty' default for + Frame
  showRegionOverlay: true,   // draw the output-region rectangle on the canvas
  palette: [...DEFAULT_PALETTE], // editable color swatches in the pickers
  transitionType: 'none',    // default inter-frame transition: none|fade|tween
  transitionMs: 400,         // default transition duration (ms)
};

let prefs = load();
const listeners = new Set();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULTS };
  }
}

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

export function getPrefs() { return { ...prefs }; }

export function getPref(key) { return prefs[key]; }

export function setPref(key, value) {
  if (prefs[key] === value) return;
  prefs[key] = value;
  persist();
  for (const fn of listeners) fn(key, value, prefs);
}

// Subscribe to preference changes. Returns an unsubscribe function.
export function onPrefChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Canvas color scheme derived from the canvas theme preference.
export const CANVAS_THEMES = {
  light: { bg: '#f6f6f4', grid: '#e2e2dc', text: '#222', textDim: '#111' },
  dark: { bg: '#1b1b20', grid: '#2c2c34', text: '#e6e6ea', textDim: '#ffffff' },
};

export function canvasTheme() {
  return CANVAS_THEMES[prefs.canvasTheme] || CANVAS_THEMES.light;
}
